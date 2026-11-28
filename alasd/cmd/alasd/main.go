// alasd is the ALAS control server: the dashboard, the control API, and the owner of the Alas
// worker processes. It replaces control_server.py; Alas itself stays Python.
//
//	alasd [-p 22267] [--host 127.0.0.1] [--root .] [--python .venv/Scripts/python.exe] [-k password]
//	      [--log-level info] [--log-format text] [--fake-workers] [--run alas alas2]
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"alasd/internal/api"
	"alasd/internal/health"
	"alasd/internal/instances"
	"alasd/internal/logging"
	"alasd/internal/sidecar"
	"alasd/internal/worker"
)

type stringList []string

func (s *stringList) String() string { return strings.Join(*s, ",") }
func (s *stringList) Set(v string) error {
	*s = append(*s, v)
	return nil
}

func defaultPython(root string) string {
	if runtime.GOOS == "windows" {
		return filepath.Join(root, ".venv", "Scripts", "python.exe")
	}
	return filepath.Join(root, ".venv", "bin", "python")
}

func main() {
	if err := run(); err != nil {
		slog.Error("alasd stopped", "error", err)
		os.Exit(1)
	}
}

// run the server until a signal or a server error; deferred cleanups run on every return.
func run() error {
	port := flag.Int("p", 22267, "port")
	flag.IntVar(port, "port", 22267, "port")
	host := flag.String("host", "127.0.0.1", "address to listen on")
	root := flag.String("root", ".", "ALAS folder")
	python := flag.String("python", "", "Python of ALAS (default: .venv in the ALAS folder)")
	key := flag.String("k", "", "password of the API (default: Password in config/deploy.yaml)")
	flag.StringVar(key, "key", "", "password of the API")
	fakeWorkers := flag.Bool("fake-workers", false, "run dev_tools/fake_worker.py instead of Alas (dashboard smoke tests)")
	logLevel := flag.String("log-level", "info", "least important log lines shown: debug (every API call), info, warn or error")
	logFormat := flag.String("log-format", "text", "log lines as text or json")
	var runs stringList
	flag.Var(&runs, "run", "instance to start at launch, repeat or list after the flags")
	flag.Parse()
	// `--run alas alas2` as control_server.py accepted it
	runs = append(runs, flag.Args()...)

	level, err := logging.ParseLevel(*logLevel)
	if err != nil {
		return err
	}
	logger, err := logging.New(os.Stderr, logging.Format(*logFormat), level)
	if err != nil {
		return err
	}
	slog.SetDefault(logger)

	// Ctrl+C or SIGTERM ends ctx, also during startup
	ctx, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()

	absRoot, err := filepath.Abs(*root)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(absRoot, "module", "control", "worker.py")); err != nil {
		return fmt.Errorf("%s is not an ALAS folder (module/control/worker.py is missing)", absRoot)
	}
	py := *python
	if py == "" {
		py = defaultPython(absRoot)
	}
	if _, err := os.Stat(py); err != nil {
		return fmt.Errorf("python not found at %s; run `uv sync` in %s or pass --python", py, absRoot)
	}

	config := &sidecar.Client{Root: absRoot, Command: []string{py, "-m", "module.control.sidecar"}}
	defer config.Close()
	var deploy struct {
		Password *string  `json:"password"`
		Run      []string `json:"run"`
	}
	if err := config.Call(ctx, "deploy", nil, &deploy); err != nil {
		if ctx.Err() != nil {
			return nil // stopped while starting
		}
		slog.Warn("cannot read config/deploy.yaml", "error", err)
	}
	password := *key
	if password == "" && deploy.Password != nil {
		password = *deploy.Password
	}
	if len(runs) == 0 {
		runs = deploy.Run
	}

	workerConfig := worker.Config{Root: absRoot, Python: []string{py}}
	if *fakeWorkers {
		workerConfig.Command = func(id, fn string) []string {
			return []string{py, filepath.Join("dev_tools", "fake_worker.py"), id, fn}
		}
		slog.Warn("fake workers: instances run dev_tools/fake_worker.py, not Alas")
	}
	registry := worker.NewRegistry(workerConfig)
	service := &instances.Service{Root: absRoot, Workers: registry, Config: config}
	monitor := health.NewMonitor(service, health.NewPolicyStore(absRoot))

	server := api.New(&api.API{
		Root: absRoot, Service: service, Config: config, Monitor: monitor, Password: password,
	})

	addr := net.JoinHostPort(*host, strconv.Itoa(*port))
	var lc net.ListenConfig
	listener, err := lc.Listen(ctx, "tcp", addr)
	if err != nil {
		return fmt.Errorf("cannot listen on %s: %w", addr, err)
	}
	httpServer := &http.Server{
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		// Idle keep-alive connections are closed; event streams are not idle
		IdleTimeout: 2 * time.Minute,
	}
	// Shutdown waits for open requests; event streams would never end by themselves
	httpServer.RegisterOnShutdown(server.CloseStreams)
	slog.Info("ALAS control server started", "url", "http://"+addr+"/dashboard/",
		"root", absRoot, "python", py, "password", password != "")

	// The monitor has its own context: it must stop before the workers do, so a shutdown is
	// never "recovered".
	monitorCtx, stopMonitor := context.WithCancel(ctx)
	defer stopMonitor()
	monitorDone := make(chan struct{})
	go func() {
		defer close(monitorDone)
		monitor.Run(monitorCtx)
	}()
	startInstances(service, runs, absRoot)

	serveErr := make(chan error, 1)
	go func() { serveErr <- httpServer.Serve(listener) }()

	select {
	case <-ctx.Done():
		slog.Info("shutting down", "cause", context.Cause(ctx))
	case err := <-serveErr:
		if !errors.Is(err, http.ErrServerClosed) {
			slog.Error("server failed", "error", err)
		}
	}

	stopMonitor()
	<-monitorDone
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	_ = httpServer.Shutdown(shutdown)
	cancel()
	var wg sync.WaitGroup
	for _, m := range registry.All() {
		wg.Go(func() { m.Stop() })
	}
	wg.Wait()
	slog.Info("ALAS control server stopped")
	return nil
}

// startInstances started at launch: --run, Run in deploy.yaml, and config/reloadalas left by an update.
func startInstances(service *instances.Service, runs []string, root string) {
	reload := filepath.Join(root, "config", "reloadalas")
	if data, err := os.ReadFile(reload); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			if line = strings.TrimSpace(line); line != "" {
				runs = append(runs, line)
			}
		}
		_ = os.Remove(reload)
	}
	seen := map[string]bool{}
	for _, id := range runs {
		if seen[id] {
			continue
		}
		seen[id] = true
		if _, err := service.Start(id); err != nil {
			slog.Error("cannot start instance", "instance", id, "error", err)
		} else {
			slog.Info("instance started", "instance", id)
		}
	}
}
