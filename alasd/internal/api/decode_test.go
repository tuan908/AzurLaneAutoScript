package api

import (
	"net/http"
	"strings"
	"testing"
)

func errMessage(body map[string]any) string {
	e, _ := body["error"].(map[string]any)
	m, _ := e["message"].(string)
	return m
}

// Request bodies are decoded into their types; a wrong one is a 400 that names the field.
func TestRequestBodies(t *testing.T) {
	e := newEnv(t, "")
	cases := []struct {
		name, method, path, body string
		status                   int
		message                  string
	}{
		// PolicyUpdate: types from the decoder, ranges from health.PolicyUpdate.Validate
		{"fraction", "PATCH", "/api/v1/recovery/policy", `{"maxRestartsPerHour": 1.5}`, 400, "maxRestartsPerHour must be an integer"},
		{"range", "PATCH", "/api/v1/recovery/policy", `{"maxRestartsPerHour": 61}`, 400, "maxRestartsPerHour must be an integer from 0 to 60"},
		{"nested type", "PATCH", "/api/v1/recovery/policy", `{"instances": {"alas": {"stallMinutes": true}}}`, 400, "instances.alas.stallMinutes must be an integer"},
		{"list item", "PATCH", "/api/v1/recovery/policy", `{"backoffSeconds": [30, "x"]}`, 400, "backoffSeconds.1 must be an integer"},
		{"empty list", "PATCH", "/api/v1/recovery/policy", `{"backoffSeconds": []}`, 400, "backoffSeconds must be a list of seconds"},
		{"unknown setting", "PATCH", "/api/v1/recovery/policy", `{"instances": {"alas": {"nope": 1}}}`, 400, "Unknown field nope"},
		{"not an object", "PATCH", "/api/v1/recovery/policy", `[1]`, 400, "Body must be an object"},
		{"two values", "PATCH", "/api/v1/recovery/policy", `{} {}`, 400, "Body must be one JSON value"},
		{"not JSON", "PATCH", "/api/v1/recovery/policy", `{"a":`, 400, "Body is not valid JSON"},
		{"policy ok", "PATCH", "/api/v1/recovery/policy", `{"instances": {"alas": {"autoRestart": false}}}`, 200, ""},
		// ConfigUpdate and ProfileCreate keep their usage messages, and allow extra fields
		{"no changes", "PATCH", "/api/v1/instances/alas/config", `{"revision": "r1"}`, 400, configUpdateUsage},
		{"changes not an object", "PATCH", "/api/v1/instances/alas/config", `{"revision": "r1", "changes": 1}`, 400, configUpdateUsage},
		{"config ok", "PATCH", "/api/v1/instances/alas/config", `{"revision": "r1", "changes": {}, "extra": 1}`, 200, ""},
		{"no name", "POST", "/api/v1/instances", `{"source": "alas"}`, 400, "Provide a profile name"},
		{"name not a string", "POST", "/api/v1/instances", `{"id": 5}`, 400, "Provide a profile name"},
		{"source not a string", "POST", "/api/v1/instances", `{"id": "x", "source": 5}`, 400, "Provide a source profile name"},
		{"unknown source", "POST", "/api/v1/instances", `{"id": "x", "source": "nobody"}`, 404, "No instance named 'nobody'"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			code, body := e.do(t, c.method, c.path, c.body)
			if code != c.status || errMessage(body) != c.message {
				t.Fatalf("%d %q, want %d %q", code, errMessage(body), c.status, c.message)
			}
		})
	}

	t.Run("too large", func(t *testing.T) {
		huge := `{"backoffSeconds": [` + strings.Repeat("1,", maxBodyLen/2) + `1]}`
		code, body := e.do(t, "PATCH", "/api/v1/recovery/policy", huge)
		if code != http.StatusRequestEntityTooLarge || errCode(body) != "too_large" {
			t.Fatalf("%d %v", code, body)
		}
	})
	t.Run("not JSON content", func(t *testing.T) {
		code, body := e.do(t, "PATCH", "/api/v1/recovery/policy", "{}", "Content-Type", "text/plain")
		if code != http.StatusUnsupportedMediaType || errCode(body) != "unsupported_media_type" {
			t.Fatalf("%d %v", code, body)
		}
	})
}
