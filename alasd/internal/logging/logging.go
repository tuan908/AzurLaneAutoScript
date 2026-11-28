// Package logging sets up the structured log of alasd (log/slog) and carries the request ID
// of an API call in its context, so every log call made with that context names it.
//
// Packages log with the slog functions; main installs the handler from New as the default.
// Messages are constant ("worker exited"), details are attributes (instance=alas), so lines
// can be searched and, with JSON, read by a machine.
package logging

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strings"
)

// Format of the log lines.
type Format string

// The formats: logfmt-like text for a terminal, one JSON object per line for a collector.
const (
	FormatText Format = "text"
	FormatJSON Format = "json"
)

// RequestIDKey is the attribute that names the API call a line belongs to.
const RequestIDKey = "request_id"

type requestIDKey struct{}

// WithRequestID returns ctx carrying the ID of the API call it serves.
func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDKey{}, id)
}

// RequestID of the API call ctx serves, "" outside one.
func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

// ParseLevel reads debug, info, warn or error.
func ParseLevel(s string) (slog.Level, error) {
	var level slog.Level
	if err := level.UnmarshalText([]byte(s)); err != nil {
		return 0, fmt.Errorf("log level %q: use debug, info, warn or error", s)
	}
	return level, nil
}

// New logger writing format to w, from level up.
func New(w io.Writer, format Format, level slog.Leveler) (*slog.Logger, error) {
	opts := &slog.HandlerOptions{Level: level}
	var h slog.Handler
	switch Format(strings.ToLower(string(format))) {
	case FormatText:
		h = slog.NewTextHandler(w, opts)
	case FormatJSON:
		h = slog.NewJSONHandler(w, opts)
	default:
		return nil, fmt.Errorf("log format %q: use text or json", format)
	}
	return slog.New(contextHandler{h}), nil
}

// contextHandler adds the request ID of the context to every record.
type contextHandler struct{ slog.Handler }

func (h contextHandler) Handle(ctx context.Context, r slog.Record) error {
	if id := RequestID(ctx); id != "" {
		r.AddAttrs(slog.String(RequestIDKey, id))
	}
	return h.Handler.Handle(ctx, r)
}

func (h contextHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return contextHandler{h.Handler.WithAttrs(attrs)}
}

func (h contextHandler) WithGroup(name string) slog.Handler {
	return contextHandler{h.Handler.WithGroup(name)}
}

// LineWriter logs every line written to it as one record: for the stderr of child
// processes. Partial lines wait for their end; Flush logs the rest.
type LineWriter struct {
	Logger  *slog.Logger // slog.Default() when nil
	Level   slog.Level
	Message string // the constant message; the text goes in the "line" attribute
	pending []byte
}

func (w *LineWriter) Write(p []byte) (int, error) {
	w.pending = append(w.pending, p...)
	for {
		i := strings.IndexByte(string(w.pending), '\n')
		if i < 0 {
			break
		}
		w.emit(string(w.pending[:i]))
		w.pending = w.pending[i+1:]
	}
	return len(p), nil
}

// Flush logs a last line that had no newline.
func (w *LineWriter) Flush() {
	if len(w.pending) > 0 {
		w.emit(string(w.pending))
		w.pending = nil
	}
}

func (w *LineWriter) emit(line string) {
	line = strings.TrimRight(line, "\r")
	if strings.TrimSpace(line) == "" {
		return
	}
	logger := w.Logger
	if logger == nil {
		logger = slog.Default()
	}
	// The output belongs to no request; Message is the writer's constant
	logger.Log(context.Background(), w.Level, w.Message, "line", line) //nolint:sloglint // Message is constant per writer
}
