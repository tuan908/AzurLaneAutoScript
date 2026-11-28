package health

import (
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"gopkg.in/yaml.v3"
)

// PolicyFile relative to the ALAS root.
const PolicyFile = "config/control.yaml"

// InstancePolicy of one instance. Pointers in overrides: only the keys that were set.
type InstancePolicy struct {
	AutoRestart    bool `json:"autoRestart" yaml:"autoRestart"`
	RestartOnStall bool `json:"restartOnStall" yaml:"restartOnStall"`
	StallMinutes   int  `json:"stallMinutes" yaml:"stallMinutes"`
}

// Override of an instance policy, the keys that were set.
type Override struct {
	AutoRestart    *bool `json:"autoRestart,omitempty" yaml:"autoRestart,omitempty"`
	RestartOnStall *bool `json:"restartOnStall,omitempty" yaml:"restartOnStall,omitempty"`
	StallMinutes   *int  `json:"stallMinutes,omitempty" yaml:"stallMinutes,omitempty"`
}

// Policy of recovery, persisted in config/control.yaml.
type Policy struct {
	MaxRestartsPerHour int                 `json:"maxRestartsPerHour" yaml:"maxRestartsPerHour"`
	BackoffSeconds     []int               `json:"backoffSeconds" yaml:"backoffSeconds"`
	Instances          map[string]Override `json:"instances" yaml:"instances"`
}

// DefaultPolicy applies when config/control.yaml is missing or unreadable.
func DefaultPolicy() Policy {
	return Policy{MaxRestartsPerHour: 3, BackoffSeconds: []int{30, 120, 300}, Instances: map[string]Override{}}
}

// Policy limits. dashboard/openapi.json states them as minimum/maximum; contract_test.go compares.
const (
	MaxRestartsPerHour = 60
	MaxStallMinutes    = 1440
	MaxBackoffSeconds  = 86400
)

var defaultInstance = InstancePolicy{AutoRestart: true, RestartOnStall: false, StallMinutes: 30}

func (p Policy) clone() Policy {
	out := Policy{MaxRestartsPerHour: p.MaxRestartsPerHour, BackoffSeconds: append([]int{}, p.BackoffSeconds...),
		Instances: map[string]Override{}}
	for k, v := range p.Instances {
		out.Instances[k] = v
	}
	return out
}

// PolicyStore reads the policy from Path on first use and writes every update back.
type PolicyStore struct {
	Path   string
	mu     sync.Mutex
	policy *Policy
}

// NewPolicyStore of the ALAS folder root.
func NewPolicyStore(root string) *PolicyStore {
	return &PolicyStore{Path: filepath.Join(root, PolicyFile)}
}

func (s *PolicyStore) load() Policy {
	policy := DefaultPolicy()
	data, err := os.ReadFile(s.Path)
	if err != nil {
		return policy
	}
	var file struct {
		MaxRestartsPerHour *int                `yaml:"maxRestartsPerHour"`
		BackoffSeconds     []int               `yaml:"backoffSeconds"`
		Instances          map[string]Override `yaml:"instances"`
	}
	if err := yaml.Unmarshal(data, &file); err != nil {
		slog.Warn("cannot read the recovery policy, using the default", "path", s.Path, "error", err)
		return policy
	}
	if file.MaxRestartsPerHour != nil {
		policy.MaxRestartsPerHour = *file.MaxRestartsPerHour
	}
	if file.BackoffSeconds != nil {
		policy.BackoffSeconds = file.BackoffSeconds
	}
	if file.Instances != nil {
		policy.Instances = file.Instances
	}
	return policy
}

// Get the policy (a copy).
func (s *PolicyStore) Get() Policy {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.policy == nil {
		p := s.load()
		s.policy = &p
	}
	return s.policy.clone()
}

// Instance policy merged over the defaults.
func (s *PolicyStore) Instance(id string) InstancePolicy {
	merged := defaultInstance
	o := s.Get().Instances[id]
	if o.AutoRestart != nil {
		merged.AutoRestart = *o.AutoRestart
	}
	if o.RestartOnStall != nil {
		merged.RestartOnStall = *o.RestartOnStall
	}
	if o.StallMinutes != nil {
		merged.StallMinutes = *o.StallMinutes
	}
	return merged
}

// ValidationError is an invalid policy change; nothing was changed.
type ValidationError string

func (e ValidationError) Error() string { return string(e) }

// PolicyUpdate is a change of the policy (PolicyUpdate in openapi.json): only the fields
// that are set change, and instance entries are merged key by key.
type PolicyUpdate struct {
	MaxRestartsPerHour *int                `json:"maxRestartsPerHour"`
	BackoffSeconds     []int               `json:"backoffSeconds"` // nil: unchanged
	Instances          map[string]Override `json:"instances"`
}

// Validate checks the ranges of the contract; types are the decoder's job.
func (u PolicyUpdate) Validate() error {
	if n := u.MaxRestartsPerHour; n != nil && (*n < 0 || *n > MaxRestartsPerHour) {
		return ValidationError(fmt.Sprintf("maxRestartsPerHour must be an integer from 0 to %d", MaxRestartsPerHour))
	}
	if u.BackoffSeconds != nil {
		if len(u.BackoffSeconds) == 0 {
			return ValidationError("backoffSeconds must be a list of seconds")
		}
		for _, n := range u.BackoffSeconds {
			if n < 0 || n > MaxBackoffSeconds {
				return ValidationError(fmt.Sprintf("backoffSeconds must be a list of seconds from 0 to %d", MaxBackoffSeconds))
			}
		}
	}
	for _, id := range slices.Sorted(maps.Keys(u.Instances)) {
		if n := u.Instances[id].StallMinutes; n != nil && (*n < 0 || *n > MaxStallMinutes) {
			return ValidationError(fmt.Sprintf("instances.%s.stallMinutes must be 0 to %d", id, MaxStallMinutes))
		}
	}
	return nil
}

// Update validates and applies a change, then writes the policy; on an error nothing changed.
func (s *PolicyStore) Update(u PolicyUpdate) (Policy, error) {
	if err := u.Validate(); err != nil {
		return Policy{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var current Policy
	if s.policy != nil {
		current = *s.policy
	} else {
		current = s.load()
	}
	next := current.clone()
	if u.MaxRestartsPerHour != nil {
		next.MaxRestartsPerHour = *u.MaxRestartsPerHour
	}
	if u.BackoffSeconds != nil {
		next.BackoffSeconds = slices.Clone(u.BackoffSeconds)
	}
	for id, change := range u.Instances {
		merged := next.Instances[id]
		if change.AutoRestart != nil {
			merged.AutoRestart = change.AutoRestart
		}
		if change.RestartOnStall != nil {
			merged.RestartOnStall = change.RestartOnStall
		}
		if change.StallMinutes != nil {
			merged.StallMinutes = change.StallMinutes
		}
		next.Instances[id] = merged
	}
	if err := s.write(next); err != nil {
		return Policy{}, err
	}
	s.policy = &next
	return next.clone(), nil
}

func (s *PolicyStore) write(p Policy) error {
	data, err := yaml.Marshal(p)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o755); err != nil {
		return err
	}
	tmp := s.Path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.Path)
}
