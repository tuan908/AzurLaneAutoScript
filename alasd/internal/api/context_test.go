package api

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// localRequest comes from loopback, which the API serves without a password.
func localRequest(ctx context.Context, method, path string) *http.Request {
	req := httptest.NewRequestWithContext(ctx, method, path, nil)
	req.RemoteAddr = "127.0.0.1:50000"
	req.Host = "127.0.0.1"
	return req
}

// Server shutdown ends the open event streams, and a stream opened after it ends at once.
func TestCloseStreamsEndsEventStreams(t *testing.T) {
	e := newEnv(t, "")
	resp, err := get(t, e.server.URL+"/api/v1/events") //nolint:bodyclose // closed by the defer below; the reading goroutine misleads the linter
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		sc := bufio.NewScanner(resp.Body)
		for sc.Scan() {
		}
	}()
	time.Sleep(100 * time.Millisecond)
	select {
	case <-ended:
		t.Fatal("stream ended before shutdown")
	default:
	}

	e.api.CloseStreams()
	select {
	case <-ended:
	case <-time.After(2 * time.Second):
		t.Fatal("stream still open after CloseStreams")
	}

	late := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		e.api.Handler().ServeHTTP(late, localRequest(t.Context(), http.MethodGet, Prefix+"/events"))
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("a stream opened after CloseStreams stays open")
	}
	if late.Code != http.StatusOK || !strings.HasPrefix(late.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("late stream: %d %s", late.Code, late.Body)
	}
}

// A request whose client left never reaches the sidecar, and is logged as 499.
func TestCancelledRequestIsNotSentToTheSidecar(t *testing.T) {
	out := captureLog(t)
	e := newEnv(t, "")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	req := localRequest(ctx, http.MethodGet, Prefix+"/instances/alas/config")
	req.Header.Set(RequestIDHeader, "gone")
	rec := httptest.NewRecorder()
	e.api.Handler().ServeHTTP(rec, req)

	if rec.Code != 499 || !strings.Contains(rec.Body.String(), "client_closed_request") {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	if got := accessRecords(t, out); len(got) != 1 ||
		got[0] != "gone DEBUG GET /api/v1/instances/alas/config 499 context canceled" {
		t.Fatalf("log %q", got)
	}
	// The sidecar was never started for it: the next request starts it and gets an answer
	if code, _ := e.do(t, http.MethodGet, "/api/v1/instances/alas/config", ""); code != http.StatusOK {
		t.Fatalf("next request %d", code)
	}
}
