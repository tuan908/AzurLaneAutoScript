# GameOpt: measure before tuning

GameOpt is an opt-in Rust CLI for running and evaluating Windows + MuMu optimization
experiments alongside ALAS. It does not start with ALAS, alter emulator settings, add a
daemon, or require dashboard access. `alasd` remains the owner of workers and recovery;
use the existing [ALAS soak probe](soak-probe.md) for long-running worker, UI and log health.

## Build and discover

Use a native Windows terminal, not WSL:

```powershell
cargo build --locked --release --manifest-path gameopt/Cargo.toml
$g = '.\gameopt\target\release\gameopt.exe'
& $g discover --json
& $g capabilities --mumu-exe 'D:\path\to\MuMuPlayer.exe'
```

`discover` reports CPU parallelism available to the caller, physical memory on Windows,
and candidate MuMu processes by known image name. `complete` means enumeration finished,
not that MuMu was found. `incomplete` and `unsupported` must not be interpreted as absence.
Treat PID and parent PID as snapshots, never as durable identities or targets for actions.

`capabilities [--mumu-exe FILE] [--adb-devices FILE]` checks an explicitly supplied
image name and PE header and optionally summarizes the UTF-8 output of `adb devices -l`
that you collected separately. It does not execute a binary or expose the paths or
device identifiers. Neither a known filename nor an ADB listing establishes a verified
MuMu version, installation, or mapping between an ALAS profile, a Windows PID and a guest.
Compare against Task Manager and your running MuMu instances on the workstation.

## Measure, compare and decide

1. Pick a repeatable workload. Record machine label, emulator version, resolution, FPS,
   the warm-up period and the trial duration. Start with one emulator PID; one process's CPU
   and private bytes are not total emulator or machine measurements. Record baseline and
   candidate runs in AB/BA order, under comparable conditions, with at least seven matched
   pairs and the same workload. Avoid running discovery or other profiler tools in just one arm.
2. Reconfirm the intended PID in Task Manager immediately before observing. Collect counters with `observe --pid PID --duration 61 --interval-ms 1000`. Use
   PowerShell 7.4+ or Command Prompt redirection to save the JSONL as UTF-8. Capture task
   completions, failures and screenshot-capture p95 separately over the same window.
   An unavailable sample is not zero; a restart invalidates the trial.
3. Convert the observation (approximately 60 seconds between the first and last sample)
   to one trial: `bench trial 1 observation.jsonl 12 0 10.0` (last arguments are
   completions, failures and capture p95 in milliseconds). The converter uses CPU counter
   deltas and the **highest sampled** private-memory value; it cannot detect peaks between
   samples. Reconcile against an independent Windows tool before relying on the counters.
4. Put the returned trial objects in one JSON array per arm using the format below.
   Use `bench validate BASELINE.json` and `bench compare BASELINE.json CANDIDATE.json`.
   A promising result needs at least 15% median paired CPU-seconds/task reduction and
   improvement in at least 80% of pairs; every pair must also pass throughput (≥98%),
   failures (no increase), capture p95 and peak private memory (neither more than 5% worse).
5. Ask for advice only after reviewing the raw data: `policy advise evidence.json`.
   It recomputes the paired comparisons and does not start, stop or supervise anything.
   An approved rollback attestation is an operator statement, not proof of a safe actuator.

Benchmark artifact (synthetic structure; include 7–200 trials, not just one):

```json
{
  "schema_version": 1,
  "profile": "baseline",
  "setup": {
    "workload": "fixed-stage",
    "host": "bench-pc",
    "emulator_version": "record-exact-version",
    "width": 1280,
    "height": 720,
    "fps": 30,
    "warmup_seconds": 60,
    "trial_seconds": 60
  },
  "trials": [
    {"pair": 1, "elapsed_seconds": 60, "cpu_seconds": 6, "completed": 12,
     "failures": 0, "peak_private_bytes": 104857600, "capture_p95_ms": 10}
  ]
}
```

Policy evidence (artifact filenames are plain sibling JSON files; candidate ID must
equal its artifact's profile; times must share a single monotonic origin):

```json
{
  "schema_version": 1,
  "now_ms": 500000,
  "health": {
    "observed_ms": 499000,
    "last_progress_ms": 498000,
    "consecutive_stall_checks": 0,
    "running": true,
    "last_recovery_ms": null
  },
  "baseline": "baseline.json",
  "candidates": [
    {"id": "candidate", "artifact": "candidate.json", "rollback_attested": false}
  ]
}
```

## Manual changes and rollback

Use supported MuMu settings only. Make a restore plan and hash your recorded baseline
and candidate snapshots using the same reproducible method. Keep snapshots private.
Use `journal prepare DIR BASELINE_SHA256 CANDIDATE_SHA256` before making a manual
change; `DIR` must be new and on a local filesystem that supports hard links (e.g. NTFS).
After independently confirming each state, use `journal applied DIR OBSERVED_SHA256` or
`journal restored DIR OBSERVED_SHA256` with newly observed fingerprints, and
`journal inspect DIR` after any interruption. The journal records your evidence, not
the actual device configuration. A missing or invalid preparation is a stop signal.
Staging protects committed records from interrupted writes; physical power-loss
directory-entry durability on Windows is not established. No command restores settings.

## Direct route vs. relay

Only probe endpoints you operate or are authorized to test. Each `network probe
direct|relay IP:PORT [SAMPLES [TIMEOUT_MS]]` performs bounded TCP connects to **one**
literal address, with no application payload; you set and verify each route out of band.
Compare 3–8 pairs with `network compare DIRECT.json RELAY.json DIRECT.json RELAY.json
DIRECT.json RELAY.json` (use ≥20 observations per arm and both orders across pairs).
Keep the direct route unless every paired window clears the latency and reliability gates.
TCP connection time is not game RTT; connect failures are not packet loss. The tool does
not authenticate a manually chosen route, install a VPN, or change routing.

## Live validation before claiming an improvement

- Native Windows CI exercises synthetic Win32 fixtures, not your installed MuMu.
- Verify exact MuMu version and guest/instance mapping before implementing configuration
  writes; run crash/rollback, missing permission, PID reuse and multi-instance scenarios.
- Measure actual games and ALAS workloads and verify no functional regression. Report
  the workload, denominator, sample counts and raw data; do not claim 100× from a
  request count, a synthetic fixture or a single run.
- This version does not implement relay provisioning, WireGuard/Android per-app
  routing, dashboard controls, automatic emulator changes/recovery, or multi-instance
  scheduling. These need verified platform interfaces and live tests.

Run `dev_tools/check.sh gameopt` (format, Clippy, tests and release build).
