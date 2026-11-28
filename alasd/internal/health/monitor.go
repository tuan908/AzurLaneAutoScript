// Package health checks the instances and recovers them within bounds (module/control/health.py).
//
// Signals per instance:
//   - crashed        the worker exited on its own with an error
//   - human_takeover the worker stopped on RequestHumanTakeover: it needs a person, never restarted
//   - waiting_retry  the game could not log in (maintenance, update): woken every WakeInterval
//   - stalled        a task runs but the worker logged nothing for stallMinutes
//   - idle           the worker waits for its next task (healthy)
//   - ok / stopped   healthy
//
// Restarts back off and stop after maxRestartsPerHour; the instance is then marked gaveUp until
// someone starts it again. Deliberate stops, natural finishes and updates are never failures.
package health

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"alasd/internal/timeutil"
	"alasd/internal/worker"
)

// Bounds of the recovery.
const (
	// HistoryLength is how many recovery events are kept.
	HistoryLength = 200
	// HealthyReset is how long a restarted worker stays healthy before its backoff starts afresh.
	HealthyReset = 10 * time.Minute
	// WakeInterval is when a worker that could not log in is started again, for WakeFor at most.
	WakeInterval = time.Hour
	WakeFor      = 24 * time.Hour
	// WakeReset is how long a woken worker runs before its login counts as done.
	WakeReset            = 30 * time.Minute
	defaultCheckInterval = 5 * time.Second
)

// State of an instance's health (InstanceHealth.state in openapi.json).
type State string

// The health states; the package comment says what each one means.
const (
	StateOK            State = "ok"
	StateIdle          State = "idle"
	StateStopped       State = "stopped"
	StateStalled       State = "stalled"
	StateCrashed       State = "crashed"
	StateHumanTakeover State = "human_takeover"
	StateWaitingRetry  State = "waiting_retry"
	StateUnmanaged     State = "unmanaged"
)

// AllStates in the order of the contract; contract_test.go compares them with openapi.json.
var AllStates = []State{StateOK, StateIdle, StateStopped, StateStalled, StateCrashed,
	StateHumanTakeover, StateWaitingRetry, StateUnmanaged}

// healthy: running as it should, nothing to recover.
func (s State) healthy() bool { return s == StateOK || s == StateIdle }

// CheckStatus of a server or instance check (HealthCheck.status in openapi.json).
type CheckStatus string

// The check statuses, from good to bad.
const (
	CheckOK   CheckStatus = "ok"
	CheckWarn CheckStatus = "warn"
	CheckFail CheckStatus = "fail"
)

// AllCheckStatuses in the order of the contract.
var AllCheckStatuses = []CheckStatus{CheckOK, CheckWarn, CheckFail}

// Reason a recovery acts: what was wrong with the worker.
type Reason string

// The reasons a recovery acts on.
const (
	ReasonCrashed      Reason = "crashed"
	ReasonStalled      Reason = "stalled"
	ReasonWaitingRetry Reason = "waiting_retry"
)

// Action of the recovery history.
type Action string

// The actions of the recovery history.
const (
	ActionScheduled     Action = "scheduled"
	ActionGaveUp        Action = "gave_up"
	ActionRestarted     Action = "restarted"
	ActionRestartFailed Action = "restart_failed"
)

var humanTakeoverMarkers = []string{"Request human takeover", "RequestHumanTakeover"}

// Recovery view of an instance (InstanceRecovery).
type Recovery struct {
	Policy           InstancePolicy `json:"policy"`
	RestartsLastHour int            `json:"restartsLastHour"`
	NextAttemptAt    *string        `json:"nextAttemptAt"`
	PendingReason    *Reason        `json:"pendingReason"`
	GaveUp           bool           `json:"gaveUp"`
}

// InstanceHealth (InstanceHealth in openapi.json).
type InstanceHealth struct {
	State    State    `json:"state"`
	Detail   string   `json:"detail"`
	Recovery Recovery `json:"recovery"`
}

// Event of the recovery history.
type Event struct {
	Time       string `json:"time"`
	InstanceID string `json:"instanceId"`
	Action     Action `json:"action"`
	Reason     Reason `json:"reason"`
	Detail     string `json:"detail"`
}

// Check of the server or one instance (HealthCheck).
type Check struct {
	Name   string      `json:"name"`
	Status CheckStatus `json:"status"`
	Detail string      `json:"detail"`
}

// Checks with the worst status of them (HealthChecks).
type Checks struct {
	Status CheckStatus `json:"status"`
	Checks []Check     `json:"checks"`
}

type recovery struct {
	restarts      []time.Time
	consecutive   int
	nextAttemptAt *time.Time
	pendingReason Reason
	gaveUpAt      *time.Time
	lastRestartAt *time.Time
	waitingSince  *time.Time
	wakeAt        *time.Time
}

// Service is what the monitor needs from the instances.
type Service interface {
	Statuses() []worker.Status
	Logs(id string, after int64, limit int) (worker.LogChunk, error)
	// Recover restarts (restart) or starts the worker if its status is still expected
	Recover(expected worker.Status, restart bool) (*worker.Status, error)
}

// Monitor checks the instances every Interval and recovers them within the policy.
// Build it with NewMonitor; Run is the background loop.
type Monitor struct {
	Service  Service
	Policy   *PolicyStore
	Interval time.Duration
	Clock    func() time.Time

	mu         sync.Mutex
	history    []Event
	recovery   map[string]*recovery
	health     map[string]InstanceHealth
	lastTickAt *time.Time
	lastError  string
	restarts   int // successful automatic restarts, for the metrics
}

// NewMonitor of the instances of service, under the policy of the store.
func NewMonitor(service Service, policy *PolicyStore) *Monitor {
	return &Monitor{Service: service, Policy: policy, Interval: defaultCheckInterval, Clock: time.Now,
		recovery: map[string]*recovery{}, health: map[string]InstanceHealth{}}
}

// Run checks every Interval until ctx ends. Cancel ctx before stopping the workers: a
// recovery never starts after that, so a shutdown is never "recovered".
func (m *Monitor) Run(ctx context.Context) {
	ticker := time.NewTicker(m.Interval)
	defer ticker.Stop()
	for {
		m.safeTick(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// safeTick runs one Tick; a panic is reported as a failed check instead of ending the loop.
func (m *Monitor) safeTick(ctx context.Context) {
	defer func() {
		if r := recover(); r != nil {
			m.mu.Lock()
			m.lastError = fmt.Sprint(r)
			m.mu.Unlock()
			slog.ErrorContext(ctx, "health check failed", "panic", r)
		}
	}()
	m.Tick(ctx)
	m.mu.Lock()
	m.lastError = ""
	m.mu.Unlock()
}

func (m *Monitor) record(ctx context.Context, id string, action Action, reason Reason, detail string) {
	e := Event{Time: timeutil.ISO(m.Clock()), InstanceID: id, Action: action, Reason: reason, Detail: detail}
	m.mu.Lock()
	m.history = append(m.history, e)
	if len(m.history) > HistoryLength {
		m.history = m.history[len(m.history)-HistoryLength:]
	}
	m.mu.Unlock()
	level := slog.LevelInfo
	if action == ActionGaveUp || action == ActionRestartFailed {
		level = slog.LevelWarn
	}
	slog.Log(ctx, level, "recovery", "instance", id, "action", action, "reason", reason, "detail", detail)
}

type classified struct {
	state  State
	detail string
}

func intIs(p *int, v int) bool { return p != nil && *p == v }

func (m *Monitor) classify(s worker.Status, policy InstancePolicy, now time.Time) classified {
	if s.Unmanaged {
		detail := ""
		if s.LastError != nil {
			detail = *s.LastError
		}
		return classified{StateUnmanaged, detail}
	}
	switch s.State {
	case worker.StateStarting, worker.StateStopping:
		return classified{StateOK, string(s.State)}
	case worker.StateFailed:
		if intIs(s.ExitCode, worker.RetryLaterExitCode) {
			return classified{StateWaitingRetry, "The game could not log in (maintenance or an update)"}
		}
		if intIs(s.ExitCode, worker.HumanTakeoverExitCode) {
			return classified{StateHumanTakeover, "Alas requested human takeover, see the log"}
		}
		if s.LogDraining {
			return classified{StateOK, "Reading the worker's final log messages"}
		}
		// Only this run's last lines: an earlier run may have asked for a human
		if chunk, err := m.Service.Logs(s.ID, s.RunLogStartSeq, 30); err == nil {
			for _, line := range chunk.Lines {
				for _, marker := range humanTakeoverMarkers {
					if strings.Contains(line.Text, marker) {
						return classified{StateHumanTakeover, "Alas requested human takeover, see the log"}
					}
				}
			}
		}
		detail := "Worker exited with an error"
		if s.LastError != nil {
			detail = *s.LastError
		}
		return classified{StateCrashed, detail}
	case worker.StateStopped:
		return classified{StateStopped, ""}
	}
	last := timeutil.Parse(s.LastActivityAt)
	if last == nil {
		last = timeutil.Parse(s.StartedAt)
	}
	if s.CurrentTask != nil && policy.StallMinutes > 0 && last != nil &&
		now.Sub(*last) > time.Duration(policy.StallMinutes)*time.Minute {
		return classified{StateStalled, fmt.Sprintf("Task %s logged nothing for %d min", *s.CurrentTask,
			int(now.Sub(*last).Minutes()))}
	}
	if s.CurrentTask == nil {
		return classified{StateIdle, "Waiting for the next task"}
	}
	return classified{StateOK, "Running " + *s.CurrentTask}
}

// Tick checks every instance once and recovers what the policy allows. Once ctx has ended
// it still checks, but starts no recovery.
func (m *Monitor) Tick(ctx context.Context) {
	now := m.Clock()
	policy := m.Policy.Get()
	backoff := policy.BackoffSeconds
	if len(backoff) == 0 {
		backoff = []int{30}
	}
	for _, s := range m.Service.Statuses() {
		id := s.ID
		ip := m.Policy.Instance(id)
		h := m.classify(s, ip, now)

		m.mu.Lock()
		rec, ok := m.recovery[id]
		if !ok {
			rec = &recovery{}
			m.recovery[id] = rec
		}
		kept := rec.restarts[:0]
		for _, t := range rec.restarts {
			if now.Sub(t) < time.Hour {
				kept = append(kept, t)
			}
		}
		rec.restarts = kept

		// Someone started it again after we gave up, or it ran healthy long enough
		started := timeutil.Parse(s.StartedAt)
		if rec.gaveUpAt != nil && s.State == worker.StateRunning && started != nil && started.After(*rec.gaveUpAt) {
			rec.gaveUpAt = nil
			rec.consecutive = 0
		}
		healthy := h.state.healthy()
		if healthy && rec.lastRestartAt != nil && now.Sub(*rec.lastRestartAt) > HealthyReset {
			rec.consecutive = 0
			rec.lastRestartAt = nil
		}
		// A woken worker fails its login within minutes; only a longer healthy run ends the wait
		if healthy && rec.waitingSince != nil && started != nil && now.Sub(*started) > WakeReset {
			rec.waitingSince = nil
		}
		wake := false
		var notes []note
		if h.state == StateWaitingRetry && ip.AutoRestart && rec.gaveUpAt == nil {
			wake, notes = m.planWakeLocked(s, rec, now)
		} else {
			rec.wakeAt = nil
		}
		var wants Reason
		if h.state == StateCrashed && ip.AutoRestart {
			wants = ReasonCrashed
		} else if h.state == StateStalled && ip.RestartOnStall {
			wants = ReasonStalled
		}
		if wants == "" {
			rec.nextAttemptAt = nil
			rec.pendingReason = ""
		}
		gaveUp := rec.gaveUpAt != nil
		m.mu.Unlock()
		for _, n := range notes {
			m.record(ctx, id, n.action, n.reason, n.detail)
		}

		if wake && ctx.Err() == nil {
			if restarted := m.wake(ctx, s, rec); restarted != nil {
				h = m.classify(*restarted, ip, now)
			}
		}
		if wants != "" && !gaveUp {
			if restarted := m.maybeRestart(ctx, s, wants, h, rec, now, policy.MaxRestartsPerHour, backoff); restarted != nil {
				h = m.classify(*restarted, ip, now)
			}
		}
		m.mu.Lock()
		m.health[id] = InstanceHealth{State: h.state, Detail: h.detail, Recovery: recoveryView(rec, ip)}
		m.mu.Unlock()
	}
	m.mu.Lock()
	m.lastTickAt = &now
	m.mu.Unlock()
}

func (m *Monitor) maybeRestart(ctx context.Context, s worker.Status, reason Reason, h classified, rec *recovery, now time.Time,
	maxRestarts int, backoff []int) *worker.Status {
	id := s.ID
	m.mu.Lock()
	giveUp := len(rec.restarts) >= maxRestarts
	due := false
	scheduled := ""
	if giveUp {
		rec.gaveUpAt = &now
		rec.nextAttemptAt = nil
	} else {
		if rec.nextAttemptAt == nil || rec.pendingReason != reason {
			delay := backoff[min(rec.consecutive, len(backoff)-1)]
			at := now.Add(time.Duration(delay) * time.Second)
			rec.nextAttemptAt = &at
			rec.pendingReason = reason
			scheduled = fmt.Sprintf("restart in %ds (%s)", delay, h.detail)
		}
		due = !rec.nextAttemptAt.After(now)
	}
	m.mu.Unlock()
	if scheduled != "" {
		m.record(ctx, id, ActionScheduled, reason, scheduled)
	}
	if giveUp {
		m.record(ctx, id, ActionGaveUp, reason, fmt.Sprintf("%d restarts within an hour, start it manually", maxRestarts))
		return nil
	}
	if !due || ctx.Err() != nil {
		return nil
	}
	result, err := m.Service.Recover(s, reason == ReasonStalled)
	if err == nil && result == nil {
		return nil
	}
	ok := err == nil && result.State.Active() && !result.Unmanaged
	errText := ""
	if err != nil {
		errText = err.Error()
	} else if !ok && result.LastError != nil {
		errText = *result.LastError
	}
	m.mu.Lock()
	if ok {
		m.restarts++
	}
	rec.restarts = append(rec.restarts, now)
	rec.consecutive++
	rec.lastRestartAt = &now
	rec.nextAttemptAt = nil
	rec.pendingReason = ""
	attempts := len(rec.restarts)
	m.mu.Unlock()
	action, detail := ActionRestarted, fmt.Sprintf("attempt %d/%d", attempts, maxRestarts)
	if !ok {
		action, detail = ActionRestartFailed, detail+": "+errText
	}
	m.record(ctx, id, action, reason, detail)
	return result
}

// note is a history entry to record once mu is released.
type note struct {
	action Action
	reason Reason
	detail string
}

// planWakeLocked: if the worker that could not log in should be started now, and the history
// entries to record once mu is released. Needs mu.
func (m *Monitor) planWakeLocked(s worker.Status, rec *recovery, now time.Time) (bool, []note) {
	var notes []note
	stopped := now
	if t := timeutil.Parse(s.StoppedAt); t != nil {
		stopped = *t
	}
	if rec.waitingSince == nil {
		rec.waitingSince = &stopped
	}
	if rec.wakeAt == nil {
		if now.Sub(*rec.waitingSince) > WakeFor {
			rec.gaveUpAt = &now
			notes = append(notes, note{ActionGaveUp, ReasonWaitingRetry,
				fmt.Sprintf("the game could not log in for %d hours, start it manually", int(WakeFor.Hours()))})
			return false, notes
		}
		at := stopped.Add(WakeInterval)
		rec.wakeAt = &at
		notes = append(notes, note{ActionScheduled, ReasonWaitingRetry, "check again at " + timeutil.ISO(at)})
	}
	return !rec.wakeAt.After(now), notes
}

func (m *Monitor) wake(ctx context.Context, s worker.Status, rec *recovery) *worker.Status {
	result, err := m.Service.Recover(s, false)
	errText := ""
	if err != nil {
		errText = err.Error()
	} else if result != nil && result.LastError != nil {
		errText = *result.LastError
	}
	m.mu.Lock()
	rec.wakeAt = nil
	m.mu.Unlock()
	ok := result != nil && result.State.Active()
	detail := "checking if the game can log in"
	action := ActionRestarted
	if !ok {
		action, detail = ActionRestartFailed, detail+": "+errText
	}
	m.record(ctx, s.ID, action, ReasonWaitingRetry, detail)
	return result
}

func recoveryView(rec *recovery, ip InstancePolicy) Recovery {
	v := Recovery{Policy: ip, RestartsLastHour: len(rec.restarts), GaveUp: rec.gaveUpAt != nil}
	if rec.wakeAt != nil {
		v.NextAttemptAt = timeutil.ISOPtr(rec.wakeAt)
		reason := ReasonWaitingRetry
		v.PendingReason = &reason
	} else {
		v.NextAttemptAt = timeutil.ISOPtr(rec.nextAttemptAt)
		if rec.pendingReason != "" {
			reason := rec.pendingReason
			v.PendingReason = &reason
		}
	}
	return v
}

// Restarts counts the automatic restarts that brought a worker back.
func (m *Monitor) Restarts() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.restarts
}

// InstanceHealth of an instance (a copy), nil before its first check.
func (m *Monitor) InstanceHealth(id string) *InstanceHealth {
	m.mu.Lock()
	defer m.mu.Unlock()
	h, ok := m.health[id]
	if !ok {
		return nil
	}
	return &h
}

// Checks of the server and of every instance.
func (m *Monitor) Checks() Checks {
	now := m.Clock()
	checks := []Check{
		{Name: "server", Status: CheckOK, Detail: fmt.Sprintf("pid %d", os.Getpid())},
	}
	m.mu.Lock()
	monitor := Check{Name: "healthMonitor", Status: CheckOK}
	switch {
	case m.lastError != "":
		monitor.Status, monitor.Detail = CheckFail, m.lastError
	case m.lastTickAt == nil:
		monitor.Status, monitor.Detail = CheckWarn, "not checked yet"
	default:
		age := now.Sub(*m.lastTickAt)
		if age > m.Interval*3+5*time.Second {
			monitor.Status = CheckWarn
		}
		monitor.Detail = fmt.Sprintf("last check %ds ago", int(age.Seconds()))
	}
	checks = append(checks, monitor)
	ids := make([]string, 0, len(m.health))
	for id := range m.health {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		h := m.health[id]
		status := CheckOK
		switch {
		case h.State == StateCrashed || h.State == StateHumanTakeover || h.Recovery.GaveUp:
			status = CheckFail
		case h.State == StateStalled || h.State == StateUnmanaged || h.State == StateWaitingRetry:
			status = CheckWarn
		}
		detail := string(h.State)
		if h.Detail != "" {
			detail += ": " + h.Detail
		}
		checks = append(checks, Check{Name: "instance:" + id, Status: status, Detail: detail})
	}
	m.mu.Unlock()
	overall := CheckOK
	for _, c := range checks {
		if c.Status == CheckFail {
			overall = CheckFail
			break
		}
		if c.Status == CheckWarn {
			overall = CheckWarn
		}
	}
	return Checks{Status: overall, Checks: checks}
}

// Snapshot of the recovery: the policy and its history (RecoverySnapshot).
type Snapshot struct {
	Policy  Policy  `json:"policy"`
	History []Event `json:"history"` // newest first
}

// Snapshot of the policy and the recovery history.
func (m *Monitor) Snapshot() Snapshot {
	policy := m.Policy.Get()
	m.mu.Lock()
	defer m.mu.Unlock()
	history := make([]Event, len(m.history))
	for i, e := range m.history {
		history[len(m.history)-1-i] = e
	}
	return Snapshot{Policy: policy, History: history}
}
