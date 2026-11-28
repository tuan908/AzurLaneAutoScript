package sidecar

import (
	"bufio"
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

// The test binary doubles as a sidecar: FAKE_SIDECAR=spam answers every request with an
// endless stream of lines for other requests.
func TestMain(m *testing.M) {
	if os.Getenv("FAKE_SIDECAR") == "spam" {
		in := bufio.NewScanner(os.Stdin)
		in.Scan()
		for {
			fmt.Println(`{"id": -1, "result": null}`)
		}
	}
	os.Exit(m.Run())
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
		if err := c.Call("read", nil, nil); !errors.Is(err, ErrUnavailable) {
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
	call := regexp.MustCompile(`\.Call\("([a-z_]+)"`)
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
