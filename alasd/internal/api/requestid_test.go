package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"alasd/internal/logging"
)

// captureLog collects the log, every level, for the rest of the test; records parses it.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	logger, err := logging.New(&buf, logging.FormatJSON, slog.LevelDebug)
	if err != nil {
		t.Fatal(err)
	}
	previous := slog.Default()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &buf
}

// records of a JSON log, one map per line.
func records(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	for line := range strings.Lines(buf.String()) {
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		out = append(out, rec)
	}
	return out
}

// accessRecords are the "http request" records, as "id level method path status error".
func accessRecords(t *testing.T, buf *bytes.Buffer) []string {
	t.Helper()
	var out []string
	for _, rec := range records(t, buf) {
		if rec["msg"] != "http request" {
			continue
		}
		if _, ok := rec["duration"].(float64); !ok {
			t.Errorf("no duration in %v", rec)
		}
		errText, _ := rec["error"].(string)
		out = append(out, fmt.Sprintf("%v %v %v %v %v %s", rec[logging.RequestIDKey], rec["level"],
			rec["method"], rec["path"], rec["status"], errText))
	}
	return out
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

// Every API call is logged with its request ID, at a level after its outcome: failures as
// warnings and errors, writes at info, succeeding reads only at debug. Dashboard files are
// not logged.
func TestAccessLog(t *testing.T) {
	out := captureLog(t)
	h := requestIDServer()

	call(t, h, "GET", Prefix+"/ok?after=3", "quiet", true)
	call(t, h, "GET", "/dashboard/missing", "files", true)
	call(t, h, "GET", Prefix+"/missing", "r-404", true)
	call(t, h, "POST", Prefix+"/boom", "r-500", true)
	call(t, h, "POST", Prefix+"/start", "r-write", true)
	call(t, h, "GET", Prefix+"/ok", "r-401", false)

	want := []string{
		"quiet DEBUG GET /api/v1/ok?after=3 200 ",
		"r-404 WARN GET /api/v1/missing 404 unknown_instance: No instance named 'x'",
		"r-500 ERROR POST /api/v1/boom 500 disk full",
		"r-write INFO POST /api/v1/start 200 ",
		"r-401 WARN GET /api/v1/ok 401 unauthorized: Send Authorization: Bearer <password>",
	}
	if got := accessRecords(t, out); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("log:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// At the default level the succeeding reads are left out.
func TestAccessLogAtInfoLevel(t *testing.T) {
	var buf bytes.Buffer
	logger, _ := logging.New(&buf, logging.FormatJSON, slog.LevelInfo)
	previous := slog.Default()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(previous) })

	h := requestIDServer()
	call(t, h, "GET", Prefix+"/ok", "quiet", true)
	call(t, h, "POST", Prefix+"/start", "loud", true)
	if got := accessRecords(t, &buf); len(got) != 1 || !strings.HasPrefix(got[0], "loud INFO") {
		t.Fatalf("log %q", got)
	}
}

func TestStreamsStillFlush(t *testing.T) {
	captureLog(t)
	if rec := call(t, requestIDServer(), "GET", Prefix+"/stream", "", true); rec.Code != 200 || !rec.Flushed {
		t.Fatalf("status %d, flushed %t", rec.Code, rec.Flushed)
	}
}

func TestSlowReadsAreLoggedAtInfo(t *testing.T) {
	get := httptest.NewRequestWithContext(t.Context(), http.MethodGet, Prefix+"/instances", nil)
	events := httptest.NewRequestWithContext(t.Context(), http.MethodGet, Prefix+"/events", nil)
	cases := []struct {
		req     *http.Request
		elapsed time.Duration
		want    slog.Level
	}{
		{get, time.Millisecond, slog.LevelDebug},
		{get, slowRequest, slog.LevelInfo},
		{events, time.Hour, slog.LevelDebug},
	}
	for _, c := range cases {
		if got := accessLevel(c.req, http.StatusOK, c.elapsed); got != c.want {
			t.Errorf("%s after %s: %s, want %s", c.req.URL.Path, c.elapsed, got, c.want)
		}
	}
}
