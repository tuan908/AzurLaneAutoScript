// Package sidecar talks to `python -m module.control.sidecar`, which owns the Alas config logic
// (schema, revision-checked edits, the scheduler queue). One request at a time, JSON lines.
// The process is started on first use and again after it died.
package sidecar

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"sync"
	"time"

	"alasd/internal/logging"
	"alasd/internal/proc"
)

// Error returned by a sidecar method, the Python exception.
type Error struct {
	Type     string            `json:"type"`
	Message  string            `json:"message"`
	Revision string            `json:"revision,omitempty"`
	Errors   map[string]string `json:"errors,omitempty"`
}

func (e *Error) Error() string { return e.Type + ": " + e.Message }

// InstanceParams of the methods that only name an instance (read, tasks).
type InstanceParams struct {
	Instance string `json:"instance"`
}

// request is one line to the sidecar; its answer carries the same ID.
type request struct {
	ID     int64  `json:"id"`
	Method string `json:"method"`
	Params any    `json:"params"`
}

// ErrUnavailable means the sidecar could not be started or answered nothing.
var ErrUnavailable = errors.New("config helper is not available")

// Client of one sidecar process, started on the first Call. Safe for concurrent use; calls
// run one at a time.
type Client struct {
	Root    string
	Command []string // e.g. [python, -m, module.control.sidecar]
	// Timeout of one call: without an answer by then the sidecar counts as hung and is
	// restarted. Defaults to 60s.
	Timeout time.Duration

	// turn is held by the call in progress: a channel, so waiting for it can be cancelled
	turn     chan struct{}
	turnOnce sync.Once
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	lines    chan []byte
	quit     chan struct{} // closed when lines is abandoned: the reader stops sending
	nextID   int64
}

func (c *Client) ensure() error {
	if c.cmd != nil {
		return nil
	}
	// Not CommandContext: the first Call starts the process, which then serves every later
	// call, so it must not die with that call's context
	cmd := exec.Command(c.Command[0], c.Command[1:]...) //nolint:noctx // outlives the call that starts it; Close and reset stop it
	cmd.Dir = c.Root
	cmd.Env = append(os.Environ(), "PYTHONIOENCODING=utf-8", "PYTHONUNBUFFERED=1")
	// The sidecar keeps its own log file; this is its console and prints, kept for --log-level debug
	stderr := &logging.LineWriter{Level: slog.LevelDebug, Message: "sidecar output"}
	cmd.Stderr = stderr
	proc.Detach(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	lines, quit := make(chan []byte, 1), make(chan struct{})
	go func() {
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 1024*1024), 64*1024*1024)
		for sc.Scan() {
			// After a reset nobody reads lines: discard the rest, so the loop still reaches
			// EOF and Wait reaps the process.
			select {
			case lines <- append([]byte(nil), sc.Bytes()...):
			case <-quit:
			}
		}
		if err := sc.Err(); err != nil {
			slog.Error("cannot read the sidecar output", "error", err)
		}
		close(lines)
		_ = cmd.Wait() // also waits for stderr to be copied
		stderr.Flush()
	}()
	c.cmd, c.stdin, c.lines, c.quit = cmd, stdin, lines, quit
	return nil
}

func (c *Client) reset() {
	if c.cmd != nil {
		close(c.quit)
		_ = c.stdin.Close()
		_ = c.cmd.Process.Kill()
	}
	c.cmd, c.stdin, c.lines, c.quit = nil, nil, nil, nil
}

// acquire waits for the turn to talk to the sidecar, or for ctx to end.
func (c *Client) acquire(ctx context.Context) error {
	c.turnOnce.Do(func() { c.turn = make(chan struct{}, 1) })
	select {
	case c.turn <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Client) release() { <-c.turn }

// Call a method with params (a struct or nil, sent as JSON); the result is decoded into out
// (may be nil).
//
// When ctx ends first, Call returns ctx's error but leaves the sidecar alone: the request
// may already be running, and stopping Python halfway through a config write is worse than
// letting it finish. Its late answer is skipped by the next call. A request still waiting
// for its turn when ctx ends is never sent.
func (c *Client) Call(ctx context.Context, method string, params, out any) error {
	if err := c.acquire(ctx); err != nil {
		return err
	}
	defer c.release()
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := c.ensure(); err != nil { //nolint:contextcheck // the process and its stderr outlive this call, so its log is not part of it
		return err
	}
	c.nextID++
	id := c.nextID
	req, err := json.Marshal(request{ID: id, Method: method, Params: params})
	if err != nil {
		return err
	}
	if _, err := c.stdin.Write(append(req, '\n')); err != nil {
		c.reset()
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	timeout := c.Timeout
	if timeout == 0 {
		timeout = 60 * time.Second
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case line, ok := <-c.lines:
			if !ok {
				c.reset()
				return fmt.Errorf("%w: it exited", ErrUnavailable)
			}
			var resp struct {
				ID     int64           `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  *Error          `json:"error"`
			}
			if err := json.Unmarshal(line, &resp); err != nil || resp.ID != id {
				continue
			}
			if resp.Error != nil {
				return resp.Error
			}
			if out != nil {
				return json.Unmarshal(resp.Result, out)
			}
			return nil
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			c.reset()
			return fmt.Errorf("%w: no answer to %s in %s", ErrUnavailable, method, timeout)
		}
	}
}

// Close stops the sidecar, after the call in progress.
func (c *Client) Close() {
	_ = c.acquire(context.Background())
	defer c.release()
	if c.cmd != nil {
		close(c.quit)
		_ = c.stdin.Close()
		done := make(chan struct{})
		go func() {
			for range c.lines {
			}
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			_ = c.cmd.Process.Kill()
		}
	}
	c.cmd, c.stdin, c.lines, c.quit = nil, nil, nil, nil
}
