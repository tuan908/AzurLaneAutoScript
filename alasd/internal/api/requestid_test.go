package api

import (
	"bytes"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"
)

// captureLog collects log output for the rest of the test.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	prevOut, prevFlags := log.Writer(), log.Flags()
	log.SetOutput(&buf)
	log.SetFlags(0)
	t.Cleanup(func() { log.SetOutput(prevOut); log.SetFlags(prevFlags) })
	return &buf
}

func requestIDServer() http.Handler {
	a := &API{Password: "pw"}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+Prefix+"/ok", a.guard(func(w http.ResponseWriter, r *http.Request) (int, any, error) {
		return 200, map[string]any{"id": RequestID(r.Context())}, nil
	}))
	mux.HandleFunc("GET "+Prefix+"/missing", a.guard(func(w http.ResponseWriter, r *http.Request) (int, any, error) {
		return 0, nil, errBody(404, "unknown_instance", "No instance named 'x'")
	}))
	mux.HandleFunc("POST "+Prefix+"/boom", a.guard(func(w http.ResponseWriter, r *http.Request) (int, any, error) {
		return 0, nil, errors.New("disk full")
	}))
	mux.HandleFunc("POST "+Prefix+"/start", a.guard(func(w http.ResponseWriter, r *http.Request) (int, any, error) {
		return 200, map[string]any{}, nil
	}))
	mux.HandleFunc("GET "+Prefix+"/stream", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		if err := http.NewResponseController(w).Flush(); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	})
	mux.HandleFunc("GET /dashboard/missing", http.NotFound)
	return withRequestID(mux)
}

func call(t *testing.T, h http.Handler, method, path, id string, auth bool) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), method, path, nil)
	if id != "" {
		req.Header.Set(RequestIDHeader, id)
	}
	if auth {
		req.Header.Set("Authorization", "Bearer pw")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestRequestIDIsKeptOrMadeUp(t *testing.T) {
	captureLog(t)
	h := requestIDServer()

	rec := call(t, h, "GET", Prefix+"/ok", "dash-1a2b", true)
	if got := rec.Header().Get(RequestIDHeader); got != "dash-1a2b" {
		t.Fatalf("echoed %q", got)
	}
	if !strings.Contains(rec.Body.String(), `"dash-1a2b"`) {
		t.Fatalf("handler saw another ID: %s", rec.Body)
	}
	for _, sent := range []string{"", "has space", "x\ny", strings.Repeat("a", 65)} {
		got := call(t, h, "GET", Prefix+"/ok", sent, true).Header().Get(RequestIDHeader)
		if !regexp.MustCompile(`^[0-9a-f]{16}$`).MatchString(got) {
			t.Errorf("sent %q, got %q, want a fresh ID", sent, got)
		}
	}
}

func TestAccessLogShowsFailuresAndWritesOnly(t *testing.T) {
	out := captureLog(t)
	h := requestIDServer()

	call(t, h, "GET", Prefix+"/ok?after=3", "quiet", true)
	call(t, h, "GET", Prefix+"/stream", "stream", true)
	call(t, h, "GET", "/dashboard/missing", "files", true)
	call(t, h, "GET", Prefix+"/missing", "r-404", true)
	call(t, h, "POST", Prefix+"/boom", "r-500", true)
	call(t, h, "POST", Prefix+"/start", "r-write", true)
	call(t, h, "GET", Prefix+"/ok", "r-401", false)

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	pattern := regexp.MustCompile(`^\[http\] (\S+) (\S+ \S+) → (\d+) in \S+(?:: (.*))?$`)
	var got []string
	for _, line := range lines {
		m := pattern.FindStringSubmatch(line)
		if m == nil {
			t.Fatalf("unexpected log line %q", line)
		}
		got = append(got, strings.Join(m[1:], " | "))
	}
	want := []string{
		"r-404 | GET /api/v1/missing | 404 | unknown_instance: No instance named 'x'",
		"r-500 | POST /api/v1/boom | 500 | disk full",
		"r-write | POST /api/v1/start | 200 | ",
		"r-401 | GET /api/v1/ok | 401 | unauthorized: Send Authorization: Bearer <password>",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("log:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestStreamsStillFlush(t *testing.T) {
	captureLog(t)
	if rec := call(t, requestIDServer(), "GET", Prefix+"/stream", "", true); rec.Code != 200 || !rec.Flushed {
		t.Fatalf("status %d, flushed %t", rec.Code, rec.Flushed)
	}
}

func TestSlowReadsAreLogged(t *testing.T) {
	get := httptest.NewRequestWithContext(t.Context(), http.MethodGet, Prefix+"/instances", nil)
	events := httptest.NewRequestWithContext(t.Context(), http.MethodGet, Prefix+"/events", nil)
	cases := []struct {
		req     *http.Request
		elapsed time.Duration
		want    bool
	}{
		{get, time.Millisecond, false},
		{get, slowRequest, true},
		{events, time.Hour, false},
	}
	for _, c := range cases {
		if got := shouldLog(c.req, 200, c.elapsed); got != c.want {
			t.Errorf("%s after %s: logged %t", c.req.URL.Path, c.elapsed, got)
		}
	}
}
