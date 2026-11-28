package logging

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
)

func jsonLogger(t *testing.T, level slog.Level) (*slog.Logger, *bytes.Buffer) {
	t.Helper()
	var buf bytes.Buffer
	logger, err := New(&buf, FormatJSON, level)
	if err != nil {
		t.Fatal(err)
	}
	return logger, &buf
}

func lines(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	for line := range strings.Lines(buf.String()) {
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("%q: %v", line, err)
		}
		out = append(out, rec)
	}
	return out
}

// A log call with a request's context names the request, also through With and WithGroup.
func TestRequestIDFromContext(t *testing.T) {
	logger, buf := jsonLogger(t, slog.LevelInfo)
	ctx := WithRequestID(t.Context(), "abc123")
	logger.InfoContext(ctx, "plain")
	logger.With("instance", "alas").InfoContext(ctx, "with")
	logger.WithGroup("g").InfoContext(ctx, "group", "k", 1)
	logger.Info("no request")

	recs := lines(t, buf)
	for _, rec := range recs[:2] {
		if rec[RequestIDKey] != "abc123" {
			t.Errorf("%v has no request ID", rec)
		}
	}
	if g, _ := recs[2]["g"].(map[string]any); g[RequestIDKey] != "abc123" {
		t.Errorf("group record %v", recs[2])
	}
	if _, ok := recs[3][RequestIDKey]; ok {
		t.Errorf("request ID outside a request: %v", recs[3])
	}
	if RequestID(context.Background()) != "" {
		t.Error("request ID in a background context")
	}
}

// Child process output is logged line by line, however it is written.
func TestLineWriter(t *testing.T) {
	logger, buf := jsonLogger(t, slog.LevelDebug)
	w := &LineWriter{Logger: logger, Level: slog.LevelWarn, Message: "child stderr"}
	for _, chunk := range []string{"first li", "ne\r\nsecond\n\n   \nthi", "rd"} {
		if n, err := w.Write([]byte(chunk)); n != len(chunk) || err != nil {
			t.Fatalf("write %d %v", n, err)
		}
	}
	w.Flush()
	var got []string
	for _, rec := range lines(t, buf) {
		if rec["msg"] != "child stderr" || rec["level"] != "WARN" {
			t.Errorf("record %v", rec)
		}
		got = append(got, rec["line"].(string))
	}
	if strings.Join(got, "|") != "first line|second|third" {
		t.Fatalf("lines %q", got)
	}
}

func TestOptions(t *testing.T) {
	for _, s := range []string{"debug", "INFO", "warn", "error"} {
		if _, err := ParseLevel(s); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
	if _, err := ParseLevel("loud"); err == nil {
		t.Error("accepted log level loud")
	}
	if _, err := New(&bytes.Buffer{}, "xml", slog.LevelInfo); err == nil {
		t.Error("accepted log format xml")
	}
	logger, buf := jsonLogger(t, slog.LevelWarn)
	logger.Info("hidden")
	logger.Warn("shown")
	if recs := lines(t, buf); len(recs) != 1 || recs[0]["msg"] != "shown" {
		t.Fatalf("level filter: %v", recs)
	}
}
