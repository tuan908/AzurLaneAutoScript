package api

import (
	"encoding/json"
	"os"
	"slices"
	"testing"

	"alasd/internal/health"
	"alasd/internal/worker"
)

// The typed states of the Go code are exactly the enums of the contract, in the same order.
func TestStatesMatchContract(t *testing.T) {
	data, err := os.ReadFile("../../../dashboard/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Components struct {
			Schemas map[string]struct {
				Properties map[string]struct {
					Enum []string `json:"enum"`
				} `json:"properties"`
			} `json:"schemas"`
		} `json:"components"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatal(err)
	}
	enum := func(schema, property string) []string {
		return doc.Components.Schemas[schema].Properties[property].Enum
	}
	cases := []struct {
		name     string
		contract []string
		goValues []string
	}{
		{"InstanceStatus.state", enum("InstanceStatus", "state"), asStrings(worker.AllStates)},
		{"InstanceHealth.state", enum("InstanceHealth", "state"), asStrings(health.AllStates)},
		{"HealthCheck.status", enum("HealthCheck", "status"), asStrings(health.AllCheckStatuses)},
		{"HealthChecks.status", enum("HealthChecks", "status"), asStrings(health.AllCheckStatuses)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if len(c.contract) == 0 {
				t.Fatal("no enum in openapi.json")
			}
			if !slices.Equal(c.contract, c.goValues) {
				t.Errorf("openapi.json %q, Go %q", c.contract, c.goValues)
			}
		})
	}
}

func asStrings[S ~string](values []S) []string {
	out := make([]string, len(values))
	for i, v := range values {
		out[i] = string(v)
	}
	return out
}
