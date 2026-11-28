package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// RequestIDHeader names a call in both logs: the dashboard sends one per call (the same on
// retries), alasd makes one up when it is missing, and every response carries it back.
const RequestIDHeader = "X-Request-Id"

// slowRequest is when a successful read is worth a log line.
const slowRequest = 2 * time.Second

// A client's ID is used only if it is short and plain, so it cannot forge log lines.
var validRequestID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,64}$`)

type requestInfo struct {
	id  string
	err error // the handler's error, for the access log
}

type requestInfoKey struct{}

// RequestID of the call being served, or "" outside one.
func RequestID(ctx context.Context) string {
	if info, ok := ctx.Value(requestInfoKey{}).(*requestInfo); ok {
		return info.id
	}
	return ""
}

func noteError(ctx context.Context, err error) {
	if info, ok := ctx.Value(requestInfoKey{}).(*requestInfo); ok {
		info.err = err
	}
}

func newRequestID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	if r.status == 0 {
		r.status = status
	}
	r.ResponseWriter.WriteHeader(status)
}

func (r *statusRecorder) Write(p []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(p)
}

// Unwrap lets http.ResponseController reach Flush on the real writer (event streams).
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// shouldLog keeps the log to calls worth reading: failures, writes, and slow reads. Polling
// reads that succeed would drown everything else. The event stream is long by design.
func shouldLog(r *http.Request, status int, elapsed time.Duration) bool {
	if status >= 400 {
		return true
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return true
	}
	return elapsed >= slowRequest && r.URL.Path != Prefix+"/events"
}

// withRequestID tags every request with an ID and writes the API access log.
func withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(RequestIDHeader)
		if !validRequestID.MatchString(id) {
			id = newRequestID()
		}
		w.Header().Set(RequestIDHeader, id)
		info := &requestInfo{id: id}
		rec := &statusRecorder{ResponseWriter: w}
		start := time.Now()
		next.ServeHTTP(rec, r.WithContext(context.WithValue(r.Context(), requestInfoKey{}, info)))

		if !strings.HasPrefix(r.URL.Path, Prefix+"/") {
			return // dashboard files
		}
		status := rec.status
		if status == 0 {
			status = http.StatusOK
		}
		elapsed := time.Since(start)
		if !shouldLog(r, status, elapsed) {
			return
		}
		line := r.Method + " " + r.URL.RequestURI()
		if info.err != nil {
			log.Printf("[http] %s %s → %d in %s: %v", id, line, status, elapsed.Round(time.Millisecond), info.err)
		} else {
			log.Printf("[http] %s %s → %d in %s", id, line, status, elapsed.Round(time.Millisecond))
		}
	})
}
