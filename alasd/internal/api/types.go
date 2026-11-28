package api

import (
	"alasd/internal/health"
	"alasd/internal/worker"
)

// Bodies of the API, named as the schemas of dashboard/openapi.json (the contract test
// checks every response against them), and the parameters of the sidecar methods.

// ------------------------------------------------------------ errors

type errorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// errorBody of every error response: {"error": {"code", "message"}} and, for config
// conflicts and invalid values, the current revision or the invalid fields.
type errorBody struct {
	Error    errorDetail       `json:"error"`
	Revision string            `json:"revision,omitempty"`
	Fields   map[string]string `json:"fields,omitempty"`
}

// ------------------------------------------------------------ responses

// instanceStatus is InstanceStatus: the worker status with its health, nil before the
// monitor checked it.
type instanceStatus struct {
	worker.Status
	Health *health.InstanceHealth `json:"health"`
}

type instancesResponse struct {
	Instances []instanceStatus `json:"instances"`
}

type instanceCounts struct {
	Total   int `json:"total"`
	Running int `json:"running"`
	Failed  int `json:"failed"`
}

type healthResponse struct {
	Status        string         `json:"status"`
	APIVersion    int            `json:"apiVersion"`
	Time          string         `json:"time"`
	ServerPID     int            `json:"serverPid"`
	UptimeSeconds float64        `json:"uptimeSeconds"`
	Instances     instanceCounts `json:"instances"`
	Health        *health.Checks `json:"health,omitempty"` // without a monitor
}

type metrics struct {
	TaskSuccesses  int   `json:"taskSuccesses"`
	TaskFailures   int   `json:"taskFailures"`
	WorkerRestarts int   `json:"workerRestarts"`
	SSEConnections int64 `json:"sseConnections"`
}

// healthDetailsResponse is HealthDetails: Health and more.
type healthDetailsResponse struct {
	healthResponse
	Metrics         metrics          `json:"metrics"`
	InstanceDetails []instanceStatus `json:"instanceDetails"`
}

type policyApplied struct {
	Policy health.Policy `json:"policy"`
}

// ------------------------------------------------------------ requests

// configUpdate is ConfigUpdate; the revision may come as If-Match instead.
type configUpdate struct {
	Revision *string        `json:"revision"`
	Changes  map[string]any `json:"changes"`
}

// profileCreate is ProfileCreate: a new profile, copied from Source or the defaults.
type profileCreate struct {
	ID     *string `json:"id"`
	Source *string `json:"source"`
}

// ------------------------------------------------------------ events

type statusChanged struct {
	InstanceID string         `json:"instanceId"`
	Data       instanceStatus `json:"data"`
}

type logAppended struct {
	InstanceID string           `json:"instanceId"`
	Lines      []worker.LogLine `json:"lines"`
}

type resync struct {
	StreamID string `json:"streamId"`
}

// ------------------------------------------------------------ sidecar parameters

type schemaParams struct {
	Instance string `json:"instance"`
	Lang     string `json:"lang"`
}

type updateParams struct {
	Instance string         `json:"instance"`
	Revision string         `json:"revision"`
	Changes  map[string]any `json:"changes"`
}

type createParams struct {
	Instance string  `json:"instance"`
	Source   *string `json:"source"` // null: copy the defaults
}
