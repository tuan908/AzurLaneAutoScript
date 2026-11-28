// Package api is the HTTP API of the control server at /api/v1 (contract: dashboard/openapi.json),
// and the built dashboard at /dashboard.
//
// Access:
//   - With a password, every request needs `Authorization: Bearer <password>`.
//   - Without one, only loopback clients with a loopback Host header (blocks DNS rebinding).
//   - Requests with an Origin of another site are refused (blocks cross-site POSTs).
package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"alasd/internal/health"
	"alasd/internal/instances"
	"alasd/internal/sidecar"
	"alasd/internal/timeutil"
	"alasd/internal/worker"
)

// Paths and limits of the API.
const (
	Prefix     = "/api/v1"
	Version    = 1
	Dashboard  = "/dashboard"
	maxBodyLen = 4 << 20
)

// API serves the control API and the dashboard. Build it with New.
type API struct {
	Root     string
	Service  *instances.Service
	Config   *sidecar.Client // nil disables config endpoints
	Monitor  *health.Monitor // nil disables recovery endpoints
	Password string

	// streams lives as long as the event streams may: CloseStreams ends it. A server
	// lifetime, not a request scope, hence kept here.
	streams          context.Context
	closeStreams     context.CancelFunc
	startedAt        time.Time
	streamID         string
	eventConnections atomic.Int64
}

// New completes a configured API: start time, stream ID.
func New(a *API) *API {
	a.startedAt = time.Now()
	a.streamID = fmt.Sprintf("%x", time.Now().UnixNano())
	a.streams, a.closeStreams = context.WithCancel(context.Background())
	return a
}

// CloseStreams ends every event stream, now and later. http.Server.Shutdown waits for open
// requests, and a stream never ends by itself: register this with RegisterOnShutdown.
func (a *API) CloseStreams() { a.closeStreams() }

// ------------------------------------------------------------ responses

// apiError is an error response: its status and body.
type apiError struct {
	status int
	body   errorBody
	field  string // the request field it is about, when a body failed to decode
}

// Error is "code: message", as the access log shows it.
func (e *apiError) Error() string { return e.body.Error.Code + ": " + e.body.Error.Message }

func errBody(status int, code, message string) *apiError {
	return &apiError{status: status, body: errorBody{Error: errorDetail{Code: code, Message: message}}}
}

func badRequest(message string) *apiError { return errBody(400, "bad_request", message) }

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(body)
}

// statusClientClosed is nginx's "client closed request": the client left before the answer.
const statusClientClosed = 499

// mapError turns service errors into API errors, like ControlApi._map_error.
func mapError(err error) *apiError {
	var ae *apiError
	if errors.As(err, &ae) {
		return ae
	}
	var unknown instances.UnknownInstance
	if errors.As(err, &unknown) {
		return errBody(404, "unknown_instance", fmt.Sprintf("No instance named '%s'", unknown.ID))
	}
	var ve health.ValidationError
	if errors.As(err, &ve) {
		return badRequest(string(ve))
	}
	var se *sidecar.Error
	if errors.As(err, &se) {
		switch se.Type {
		case "ConfigConflict":
			e := errBody(http.StatusConflict, "conflict", "The config changed since it was read; reload it")
			e.body.Revision = se.Revision
			return e
		case "ConfigInvalid":
			e := errBody(http.StatusBadRequest, "invalid", "Some values are invalid; nothing was saved")
			e.body.Fields = se.Errors
			return e
		case "ConfigUnsupported":
			return errBody(501, "unsupported", se.Message)
		case "ProfileExists":
			return errBody(409, "profile_exists", "A profile with that name already exists")
		case "ConfigLockTimeout":
			return errBody(503, "config_busy", "The config is being saved by Alas or the GUI; try again")
		case "ValueError":
			return badRequest(se.Message)
		}
		return errBody(500, "internal", se.Error())
	}
	// The client left (or the caller gave up): nobody reads the answer, but the access log
	// shows it. 499 is nginx's "client closed request".
	if errors.Is(err, context.Canceled) {
		return errBody(statusClientClosed, "client_closed_request", "The request was cancelled")
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return errBody(http.StatusGatewayTimeout, "timeout", "The request took too long")
	}
	if errors.Is(err, sidecar.ErrUnavailable) {
		return errBody(503, "config_unavailable", err.Error())
	}
	return errBody(500, "internal", err.Error())
}

// ------------------------------------------------------------ access

func isLoopback(host string) bool {
	if host == "" {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

func hostName(hostport string) string {
	u, err := url.Parse("//" + hostport)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

func portOrDefault(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	if u.Scheme == "https" {
		return "443"
	}
	return "80"
}

func sameOrigin(r *http.Request, origin string) bool {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	expected, err1 := url.Parse(scheme + "://" + r.Host)
	supplied, err2 := url.Parse(origin)
	if err1 != nil || err2 != nil {
		return false
	}
	return supplied.Scheme == expected.Scheme && strings.EqualFold(supplied.Hostname(), expected.Hostname()) &&
		portOrDefault(supplied) == portOrDefault(expected)
}

func (a *API) refuse(r *http.Request) *apiError {
	if origin := r.Header.Get("Origin"); origin != "" && !sameOrigin(r, origin) {
		return errBody(403, "cross_origin", "Cross-site requests are not allowed")
	}
	if a.Password != "" {
		scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
		if !strings.EqualFold(scheme, "bearer") || subtle.ConstantTimeCompare([]byte(token), []byte(a.Password)) != 1 {
			return errBody(401, "unauthorized", "Send Authorization: Bearer <password>")
		}
		return nil
	}
	client, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		client = r.RemoteAddr
	}
	if !isLoopback(client) || !isLoopback(hostName(r.Host)) {
		return errBody(403, "loopback_only", "Without a password the API only accepts local requests")
	}
	return nil
}

type handler func(w http.ResponseWriter, r *http.Request) (status int, body any, err error)

func (a *API) guard(h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if e := a.refuse(r); e != nil {
			noteError(r.Context(), e)
			writeJSON(w, e.status, e.body)
			return
		}
		status, body, err := h(w, r)
		if err != nil {
			noteError(r.Context(), err)
			e := mapError(err)
			writeJSON(w, e.status, e.body)
			return
		}
		if body != nil {
			writeJSON(w, status, body)
		}
	}
}

// ------------------------------------------------------------ routes

// Handler with the API, the dashboard, and a redirect from / to the dashboard. Every
// response carries an X-Request-Id; failed, writing and slow API calls are logged with it.
func (a *API) Handler() http.Handler {
	mux := http.NewServeMux()
	g := a.guard
	mux.HandleFunc("GET "+Prefix+"/openapi.json", g(a.openapi))
	mux.HandleFunc("GET "+Prefix+"/health", g(a.health))
	mux.HandleFunc("GET "+Prefix+"/health/details", g(a.healthDetails))
	mux.HandleFunc("GET "+Prefix+"/instances", g(a.listInstances))
	mux.HandleFunc("GET "+Prefix+"/instances/{id}", g(a.getInstance))
	mux.HandleFunc("POST "+Prefix+"/instances/{id}/start", g(a.start))
	mux.HandleFunc("POST "+Prefix+"/instances/{id}/stop", g(a.stop))
	mux.HandleFunc("POST "+Prefix+"/instances/{id}/restart", g(a.restart))
	mux.HandleFunc("GET "+Prefix+"/instances/{id}/logs", g(a.logs))
	mux.HandleFunc("GET "+Prefix+"/instances/{id}/tasks", g(a.tasks))
	mux.HandleFunc("GET "+Prefix+"/events", a.events)
	if a.Config != nil {
		mux.HandleFunc("POST "+Prefix+"/instances", g(a.createProfile))
		mux.HandleFunc("GET "+Prefix+"/config/schema", g(a.configSchema))
		mux.HandleFunc("GET "+Prefix+"/instances/{id}/config/schema", g(a.configSchema))
		mux.HandleFunc("GET "+Prefix+"/instances/{id}/config", g(a.configRead))
		mux.HandleFunc("PATCH "+Prefix+"/instances/{id}/config", g(a.configUpdate))
	}
	if a.Monitor != nil {
		mux.HandleFunc("GET "+Prefix+"/recovery", g(a.recovery))
		mux.HandleFunc("PATCH "+Prefix+"/recovery/policy", g(a.recoveryPolicy))
	}
	dist := filepath.Join(a.Root, "dashboard", "dist")
	if st, err := os.Stat(dist); err == nil && st.IsDir() {
		mux.HandleFunc("GET "+Dashboard, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, Dashboard+"/", http.StatusTemporaryRedirect)
		})
		mux.Handle("GET "+Dashboard+"/", http.StripPrefix(Dashboard, dashboardFiles{dir: dist}))
		mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, Dashboard+"/", http.StatusTemporaryRedirect)
		})
	}
	return withRequestID(mux)
}

// ------------------------------------------------------------ endpoints

func (a *API) openapi(w http.ResponseWriter, r *http.Request) (int, any, error) {
	data, err := os.ReadFile(filepath.Join(a.Root, "dashboard", "openapi.json"))
	if err != nil {
		return 0, nil, errBody(404, "not_found", "dashboard/openapi.json is missing")
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
	return 0, nil, nil
}

func (a *API) health(w http.ResponseWriter, r *http.Request) (int, any, error) {
	body, _ := a.healthBody()
	return http.StatusOK, body, nil
}

func (a *API) healthDetails(w http.ResponseWriter, r *http.Request) (int, any, error) {
	body, statuses := a.healthBody()
	restarts := 0
	if a.Monitor != nil {
		restarts = a.Monitor.Restarts()
	}
	m := metrics{WorkerRestarts: restarts, SSEConnections: a.eventConnections.Load()}
	for _, s := range statuses {
		m.TaskSuccesses += s.TaskSuccesses
		m.TaskFailures += s.TaskFailures
	}
	return http.StatusOK, healthDetailsResponse{healthResponse: body, Metrics: m, InstanceDetails: statuses}, nil
}

func (a *API) healthBody() (healthResponse, []instanceStatus) {
	now := time.Now()
	statuses := a.statuses()
	counts := instanceCounts{Total: len(statuses)}
	for _, s := range statuses {
		switch {
		case s.State.Active():
			counts.Running++
		case s.State == worker.StateFailed:
			counts.Failed++
		}
	}
	body := healthResponse{
		Status:        "ok",
		APIVersion:    Version,
		Time:          timeutil.ISO(now),
		ServerPID:     os.Getpid(),
		UptimeSeconds: float64(now.Sub(a.startedAt).Milliseconds()) / 1000,
		Instances:     counts,
	}
	if a.Monitor != nil {
		checks := a.Monitor.Checks()
		body.Health = &checks
	}
	return body, statuses
}

// withHealth adds the monitor's view to a worker status.
func (a *API) withHealth(s worker.Status) instanceStatus {
	out := instanceStatus{Status: s}
	if a.Monitor != nil {
		out.Health = a.Monitor.InstanceHealth(s.ID)
	}
	return out
}

// statuses of all instances, with their health.
func (a *API) statuses() []instanceStatus {
	list := a.Service.Statuses()
	out := make([]instanceStatus, len(list))
	for i, s := range list {
		out[i] = a.withHealth(s)
	}
	return out
}

func (a *API) recovery(w http.ResponseWriter, r *http.Request) (int, any, error) {
	return http.StatusOK, a.Monitor.Snapshot(), nil
}

func (a *API) recoveryPolicy(w http.ResponseWriter, r *http.Request) (int, any, error) {
	var change health.PolicyUpdate
	if err := decodeJSON(r, &change, true); err != nil {
		return 0, nil, err
	}
	policy, err := a.Monitor.Policy.Update(change)
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, policyApplied{Policy: policy}, nil
}

func (a *API) listInstances(w http.ResponseWriter, r *http.Request) (int, any, error) {
	return http.StatusOK, instancesResponse{Instances: a.statuses()}, nil
}

func (a *API) getInstance(w http.ResponseWriter, r *http.Request) (int, any, error) {
	s, err := a.Service.Get(r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, a.withHealth(s), nil
}

func (a *API) command(s worker.Status, err error, conflict bool) (int, any, error) {
	if err != nil {
		return 0, nil, err
	}
	if s.Unmanaged || conflict {
		msg := "Worker has not stopped"
		if s.LastError != nil {
			msg = *s.LastError
		}
		return 0, nil, errBody(http.StatusConflict, "worker_busy", msg)
	}
	return http.StatusOK, a.withHealth(s), nil
}

func (a *API) start(w http.ResponseWriter, r *http.Request) (int, any, error) {
	s, err := a.Service.Start(r.PathValue("id"))
	return a.command(s, err, false)
}

func (a *API) stop(w http.ResponseWriter, r *http.Request) (int, any, error) {
	s, err := a.Service.Stop(r.PathValue("id"))
	return a.command(s, err, err == nil && s.State != worker.StateStopped && s.State != worker.StateFailed)
}

func (a *API) restart(w http.ResponseWriter, r *http.Request) (int, any, error) {
	s, err := a.Service.Restart(r.PathValue("id"))
	return a.command(s, err, false)
}

func queryInt(r *http.Request, key string, def int) (int, error) {
	v := r.URL.Query().Get(key)
	if v == "" {
		return def, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return 0, badRequest(fmt.Sprintf("invalid literal for int() with base 10: '%s'", v))
	}
	return n, nil
}

func (a *API) logs(w http.ResponseWriter, r *http.Request) (int, any, error) {
	after, err := queryInt(r, "after", 0)
	if err != nil {
		return 0, nil, err
	}
	limit, err := queryInt(r, "limit", 500)
	if err != nil {
		return 0, nil, err
	}
	limit = min(max(limit, 1), 2000)
	chunk, err := a.Service.Logs(r.PathValue("id"), int64(after), limit)
	return 200, chunk, err
}

func (a *API) tasks(w http.ResponseWriter, r *http.Request) (int, any, error) {
	t, err := a.Service.Tasks(r.Context(), r.PathValue("id"))
	return 200, t, err
}

var langPattern = regexp.MustCompile(`^[a-z]{2}-[A-Z]{2}$`)

func (a *API) configSchema(w http.ResponseWriter, r *http.Request) (int, any, error) {
	id := r.PathValue("id")
	if id == "" {
		id = "alas"
	} else if err := a.Service.Require(id); err != nil {
		return 0, nil, err
	}
	lang := r.URL.Query().Get("lang")
	if lang == "" {
		lang = "en-US"
	}
	if !langPattern.MatchString(lang) {
		return 0, nil, badRequest("lang must look like en-US")
	}
	var out json.RawMessage
	err := a.Config.Call(r.Context(), "schema", schemaParams{Instance: id, Lang: lang}, &out)
	return 200, out, err
}

func (a *API) configRead(w http.ResponseWriter, r *http.Request) (int, any, error) {
	id := r.PathValue("id")
	if err := a.Service.Require(id); err != nil {
		return 0, nil, err
	}
	var out json.RawMessage
	err := a.Config.Call(r.Context(), "read", sidecar.InstanceParams{Instance: id}, &out)
	return 200, out, err
}

func (a *API) configUpdate(w http.ResponseWriter, r *http.Request) (int, any, error) {
	id := r.PathValue("id")
	if err := a.Service.Require(id); err != nil {
		return 0, nil, err
	}
	var body configUpdate
	if e := decodeJSON(r, &body, false); e != nil {
		if e.status == http.StatusBadRequest {
			e = badRequest(configUpdateUsage)
		}
		return 0, nil, e
	}
	if match := r.Header.Get("If-Match"); match != "" {
		revision := strings.Trim(match, `"`)
		body.Revision = &revision
	}
	if body.Revision == nil || body.Changes == nil {
		return 0, nil, badRequest(configUpdateUsage)
	}
	var out json.RawMessage
	err := a.Config.Call(r.Context(), "update", updateParams{Instance: id, Revision: *body.Revision, Changes: body.Changes}, &out)
	return http.StatusOK, out, err
}

const configUpdateUsage = `Body must be {"revision": "...", "changes": {"Task.Group.Arg": value}}`

func (a *API) createProfile(w http.ResponseWriter, r *http.Request) (int, any, error) {
	var body profileCreate
	if e := decodeJSON(r, &body, false); e != nil {
		if e.status == http.StatusBadRequest {
			message := "Provide a profile name"
			if e.field == "source" {
				message = "Provide a source profile name"
			}
			e = badRequest(message)
		}
		return 0, nil, e
	}
	if body.ID == nil {
		return 0, nil, badRequest("Provide a profile name")
	}
	id := *body.ID
	if body.Source != nil {
		if err := a.Service.Require(*body.Source); err != nil {
			return 0, nil, err
		}
	}
	if id != "alas" {
		for _, inst := range a.Service.List() {
			if strings.EqualFold(inst.ID, id) {
				return 0, nil, errBody(http.StatusConflict, "profile_exists", "A profile with that name already exists")
			}
		}
	}
	if err := a.Config.Call(r.Context(), "create", createParams{Instance: id, Source: body.Source}, nil); err != nil {
		return 0, nil, err
	}
	s, err := a.Service.Get(id)
	if err != nil {
		return 0, nil, err
	}
	return http.StatusCreated, a.withHealth(s), nil
}
