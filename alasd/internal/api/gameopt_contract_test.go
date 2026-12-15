package api

import (
	"encoding/json"
	"net"
	"net/url"
	"os"
	"os/exec"
	"testing"
)

func TestGameOptRecoveryCLI(t *testing.T) {
	binary := os.Getenv("ALAS_GAMEOPT_TEST_BINARY")
	if binary == "" {
		t.Skip("run dev_tools/check.sh gameopt-contract after building GameOpt")
	}
	env := newEnv(t, "fixture-only-password")
	env.api.Monitor.Tick(t.Context())
	server, err := url.Parse(env.server.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, port, err := net.SplitHostPort(server.Host)
	if err != nil || host != "127.0.0.1" {
		t.Fatalf("expected loopback fixture: %v", err)
	}
	stall := func(action, token string, want bool, flags ...string) {
		t.Helper()
		args := append([]string{"recover", action, port, "alas"}, flags...)
		cmd := exec.CommandContext(t.Context(), binary, args...)
		cmd.Env = append(os.Environ(), "GAMEOPT_ALASD_TOKEN="+token)
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v: %s", action, err, output)
		}
		var result struct {
			Owner          string `json:"owner"`
			Profile        string `json:"profile"`
			RestartOnStall bool   `json:"restart_on_stall"`
		}
		if err := json.Unmarshal(output, &result); err != nil {
			t.Fatal(err)
		}
		if result.Owner != "alasd" || result.Profile != "alas" || result.RestartOnStall != want {
			t.Fatalf("%s response mismatch: %+v", action, result)
		}
	}
	stall("show", "fixture-only-password", false)
	denied := exec.CommandContext(t.Context(), binary, "recover", "enable-stall", port, "alas", "--confirm")
	denied.Env = append(os.Environ(), "GAMEOPT_ALASD_TOKEN=wrong-token")
	if err := denied.Run(); err == nil {
		t.Fatal("unauthenticated update unexpectedly succeeded")
	}
	stall("show", "fixture-only-password", false)
	stall("enable-stall", "fixture-only-password", true, "--confirm")
	if env.api.Monitor.Policy.Instance("alas2").RestartOnStall {
		t.Fatal("GameOpt changed another profile")
	}
	stall("disable-stall", "fixture-only-password", false, "--confirm")
}
