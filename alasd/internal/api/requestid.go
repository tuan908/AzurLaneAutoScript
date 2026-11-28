package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"alasd/internal/logging"
)

// RequestIDHeader names a call in both logs: the dashboard sends one per call (the same on
// retries), alasd makes one up when it is missing, and every response carries it back.
const RequestIDHeader = "X-Request-Id"

// slowRequest is when a successful read is logged at info level instead of debug.
const slowRequest = 2 * time.Second

// A client's ID is used only if it is short and plain, so it cannot forge log lines.
var validRequestID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,64}$`)

type requestInfo struct {
	err error // the handler's error, for the access log
}

type requestInfoKey struct{}

// RequestID of the call being served, or "" outside one. Log calls made with the context
// get it as the request_id attribute.
func RequestID(ctx context.Context) string { return logging.RequestID(ctx) }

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

// accessLevel of an API call: failures stand out, writes and slow reads are worth reading,
// and the polling reads that succeed only show at debug level. The event stream is long
// by design.
func accessLevel(r *http.Request, status int, elapsed time.Duration) slog.Level {
	switch {
	case status == statusClientClosed:
		// Routine: the dashboard cancels a query when its view unmounts
		return slog.LevelDebug
	case status >= 500:
		return slog.LevelError
	case status >= 400:
		return slog.LevelWarn
	case r.Method != http.MethodGet && r.Method != http.MethodHead:
		return slog.LevelInfo
	case elapsed >= slowRequest && r.URL.Path != Prefix+"/events":
		return slog.LevelInfo
	}
	return slog.LevelDebug
}

// withRequestID tags every request with an ID and writes the API access log.
func withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(RequestIDHeader)
		if !validRequestID.MatchString(id) {
			id = newRequestID()
		}
		w.Header().Set(RequestIDHeader, id)
		info := &requestInfo{}
		ctx := context.WithValue(logging.WithRequestID(r.Context(), id), requestInfoKey{}, info)
		rec := &statusRecorder{ResponseWriter: w}
		start := time.Now()
		next.ServeHTTP(rec, r.WithContext(ctx))

		if !strings.HasPrefix(r.URL.Path, Prefix+"/") {
			return // dashboard files
		}
		status := rec.status
		if status == 0 {
			status = http.StatusOK
		}
		elapsed := time.Since(start)
		level := accessLevel(r, status, elapsed)
		if !slog.Default().Enabled(ctx, level) {
			return
		}
		attrs := []slog.Attr{
			slog.String("method", r.Method),
			slog.String("path", r.URL.RequestURI()),
			slog.Int("status", status),
			slog.Duration("duration", elapsed),
		}
		if info.err != nil {
			attrs = append(attrs, slog.String("error", info.err.Error()))
		}
		slog.LogAttrs(ctx, level, "http request", attrs...)
	})
}
