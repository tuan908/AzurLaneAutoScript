package sidecar

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The test binary doubles as a sidecar. FAKE_SIDECAR=spam answers every request with an
// endless stream of lines for other requests. FAKE_SIDECAR=echo answers each request with
// its method and how many requests this process has read; method "slow" takes 300ms.
func TestMain(m *testing.M) {
	switch os.Getenv("FAKE_SIDECAR") {
	case "spam":
		in := bufio.NewScanner(os.Stdin)
		in.Scan()
		for {
			fmt.Println(`{"id": -1, "result": null}`)
		}
	case "echo":
		in := bufio.NewScanner(os.Stdin)
		for seen := 1; in.Scan(); seen++ {
			var req struct {
				ID     int64  `json:"id"`
				Method string `json:"method"`
			}
			_ = json.Unmarshal(in.Bytes(), &req)
			if req.Method == "slow" {
				time.Sleep(300 * time.Millisecond)
			}
			fmt.Printf(`{"id": %d, "result": {"method": %q, "seen": %d}}`+"\n", req.ID, req.Method, seen)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

type echo struct {
	Method string `json:"method"`
	Seen   int    `json:"seen"`
}

func echoClient(t *testing.T) *Client {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("FAKE_SIDECAR", "echo")
	c := &Client{Root: t.TempDir(), Command: []string{exe}}
	t.Cleanup(c.Close)
	return c
}

// A cancelled call returns at once and keeps the sidecar: its late answer is skipped, and
// the next call gets its own from the same process.
func TestCancelledCallKeepsTheSidecar(t *testing.T) {
	c := echoClient(t)
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	begin := time.Now()
	if err := c.Call(ctx, "slow", nil, nil); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("slow call: %v", err)
	}
	if waited := time.Since(begin); waited > 200*time.Millisecond {
		t.Fatalf("cancelled call returned after %s", waited)
	}
	var got echo
	if err := c.Call(t.Context(), "fast", nil, &got); err != nil {
		t.Fatal(err)
	}
	if got != (echo{Method: "fast", Seen: 2}) {
		t.Fatalf("got %+v, want the answer to fast from the same process", got)
	}
}

// A call cancelled while another one runs is never sent.
func TestCallCancelledInTheQueueIsNotSent(t *testing.T) {
	c := echoClient(t)
	first := make(chan error, 1)
	go func() { first <- c.Call(t.Context(), "slow", nil, nil) }()
	time.Sleep(50 * time.Millisecond) // the slow call holds the turn

	ctx, cancel := context.WithCancel(t.Context())
	go func() {
		time.Sleep(50 * time.Millisecond)
		cancel()
	}()
	if err := c.Call(ctx, "queued", nil, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("queued call: %v", err)
	}
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	var got echo
	if err := c.Call(t.Context(), "after", nil, &got); err != nil {
		t.Fatal(err)
	}
	if got.Seen != 2 {
		t.Fatalf("the sidecar read %d requests, want 2: the queued one was sent", got.Seen)
	}
}

// A sidecar that never answers is killed after the timeout, and nothing of it stays behind:
// the reader goroutine ends even though it had lines nobody would read.
func TestTimeoutLeavesNoReader(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("FAKE_SIDECAR", "spam")
	before := runtime.NumGoroutine()
	c := &Client{Root: t.TempDir(), Command: []string{exe}, Timeout: 100 * time.Millisecond}
	for range 3 {
		if err := c.Call(t.Context(), "read", nil, nil); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("call: %v", err)
		}
	}
	deadline := time.Now().Add(5 * time.Second)
	for runtime.NumGoroutine() > before {
		if time.Now().After(deadline) {
			buf := make([]byte, 1<<16)
			t.Fatalf("%d goroutines, %d before:\n%s", runtime.NumGoroutine(), before, buf[:runtime.Stack(buf, true)])
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// Every method alasd calls exists on the Python sidecar (module/control/sidecar.py), and the
// sidecar has no public method that alasd does not call.
func TestCalledMethodsExistInPython(t *testing.T) {
	called := map[string]bool{}
	call := regexp.MustCompile(`\.Call\([^"]*"([a-z_]+)"`) // the first string: Call(ctx, "method", …)
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		data, err := os.ReadFile(path)
		for _, m := range call.FindAllStringSubmatch(string(data), -1) {
			called[m[1]] = true
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	src, err := os.ReadFile("../../../module/control/sidecar.py")
	if err != nil {
		t.Fatal(err)
	}
	// Public methods of class Handlers: 4-space indented defs not starting with _
	defined := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^    def ([a-z][a-z_]*)\(`).FindAllStringSubmatch(string(src), -1) {
		defined[m[1]] = true
	}
	for name := range called {
		if !defined[name] {
			t.Errorf("alasd calls %q, sidecar.py has no such method", name)
		}
	}
	for name := range defined {
		if !called[name] {
			t.Errorf("sidecar.py method %q is never called by alasd: delete it or use it", name)
		}
	}
	if len(called) == 0 {
		t.Fatal("found no Call(...) in alasd")
	}
}
