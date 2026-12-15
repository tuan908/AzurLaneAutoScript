# GameOpt: measure before tuning

GameOpt is an opt-in Rust CLI for running and evaluating Windows + MuMu optimization
experiments alongside ALAS. Nothing starts or applies automatically. The dashboard
GameOpt page (open **GameOpt** in the top bar, or `/dashboard/#/tools/gameopt`)
reviews local reports and points to operational controls; it does not
run local system commands. `alasd` remains the owner of workers and recovery;
use the existing [ALAS soak probe](soak-probe.md) for long-running worker, UI and log health.

For source changes, see the [GameOpt context map](gameopt-architecture.md).

## Build and discover

Use the `gameopt-windows-x64` artifact from the matching **passing** GitHub Actions run,
or build in a native Windows terminal, not WSL. The artifact is a test build, not a
signed release; `SOURCE.txt` identifies the compiled Git revision and `SHA256SUMS.txt`
lets you verify the extracted executable.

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

`mumu --exe ABSOLUTE_EXE` reads the Windows executable's file-version resource without
launching it. To reconcile transport evidence, add `--instances UI_PORTS.json
--adb-devices SNAPSHOT.txt`. Use UI-exported records such as
`[{"index":0,"adb_port":16384}]` and a current UTF-8 ADB snapshot. The command checks
the declared port against the snapshot; it does not infer ports or assert guest identity.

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

For unchanged dimensions and FPS (for example, a priority change), keep the version-1
artifact below. For a display experiment (including a guest display override), set
`"schema_version": 2` and `"treatment": "display_resolution"` in **both** files.
Record the actual width and height for each arm and keep FPS, workload, host, emulator
version and timings identical. For a frame-rate experiment, use
`"treatment": "frame_rate"` in both files and vary only FPS. The comparator rejects
mixed versions, different treatment declarations, an unchanged treatment, and drift in
any non-treatment field. Do not use two treatments in one comparison. GameOpt does not
verify that the operator changed the declared setting.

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

## Manual experiment journal

Use supported MuMu settings only. Make a restore plan and hash your recorded baseline
and candidate snapshots using the same reproducible method. Keep snapshots private.
Use `journal prepare DIR BASELINE_SHA256 CANDIDATE_SHA256` before making a manual
change; `DIR` must be new and on a local filesystem that supports hard links (e.g. NTFS).
After independently confirming each state, use `journal applied DIR OBSERVED_SHA256` or
`journal restored DIR OBSERVED_SHA256` with newly observed fingerprints, and
`journal inspect DIR` after any interruption. The journal records your evidence, not
the actual device configuration. A missing or invalid preparation is a stop signal.
Staging protects committed records from interrupted writes; physical power-loss
directory-entry durability on Windows is not established. No journal subcommand restores settings.

## Opt-in Windows and Android tuning

Stop the ALAS workload before changing display geometry. Confirm the guest/instance in
MuMu and connect it yourself using the vendor-documented local ADB port. The following
command only talks to an **already running** ADB server on localhost; it never starts
one. An unrecognized MuMu guest or stale boot identity is refused.

```powershell
$serial = '127.0.0.1:16384' # replace with this instance's verified port
$before = & $g tune display-size $serial | ConvertFrom-Json
& $g tune display-size $serial --boot-id $before.boot_id --expect $before.override_size --set 960x540
# After the manual test, restore the exact recorded setting:
& $g tune display-size $serial --boot-id $before.boot_id --expect 960x540 --set $before.override_size
```

Do not allow other ADB/GUI writers or benchmarks to change the same setting at the
same time. Android display override is not the MuMu host renderer FPS or resolution
setting. A changed aspect ratio can break screenshot recognition or touch mapping.
If any mutation result is unknown, inspect again; do not blindly repeat it.
Do not assume reboot restores the setting.

For one Windows VM, supply the verified process image path and capture the returned
creation time and priority before applying anything:

```powershell
$vmPid = 1234 # replace with the confirmed MuMu VM PID
$image = (Get-Process -Id $vmPid).Path
$vm = & $g schedule inspect $vmPid $image | ConvertFrom-Json
# Example only, if the observed priority is normal:
& $g schedule apply $vmPid $image $vm.created_100ns normal below-normal
& $g schedule restore $vmPid $image $vm.created_100ns below-normal normal
```

A group manifest for `schedule group-plan MANIFEST.json` and
`schedule group-apply MANIFEST.json` has schema version 1 and 2–16 distinct entries
with `pid`, `image`, `created_100ns`, `current` and `target`. Group entries are
restricted to transitions between `normal` and `below-normal`. The tool verifies all
members before trying changes and attempts guarded compensation on partial failure.
It does not make independent OS writes atomic or guarantee crash recovery. Do not
run other priority-changing tools at the same time. Retain
the receipt and inspect any member for which compensation could not be verified.

## Recovery via ALAS

The recovery CLI uses the existing authenticated plaintext HTTP listener on
`127.0.0.1` only. Provide the password to the process via `GAMEOPT_ALASD_TOKEN`;
do not paste it into a report, pass it as an argument, or persist it as a global
environment variable. The credentials never go through DNS or a proxy.
The commands are:

```text
gameopt recover show PORT PROFILE
gameopt recover enable-stall PORT PROFILE --confirm
gameopt recover disable-stall PORT PROFILE --confirm
```

This changes only the selected profile’s restart-on-stall setting and checks persisted
state. It does not directly restart a worker or MuMu process. The existing daemon
retains ownership of cooldowns, restart budgets and takeover behavior. If the result is
unknown, run `show` first. Disable it during a controlled baseline if it was not part
of that baseline, and do not alter other recovery policy fields.

## Direct route vs. relay

Only probe endpoints you operate or are authorized to test. Each `network probe
direct|relay IP:PORT [SAMPLES [TIMEOUT_MS]]` performs bounded TCP connects to **one**
literal address, with no application payload; you set and verify each route out of band.
Compare 3–8 pairs with `network compare DIRECT.json RELAY.json DIRECT.json RELAY.json
DIRECT.json RELAY.json` (use ≥20 observations per arm and both orders across pairs).
Keep the direct route unless every paired window clears the latency and reliability gates.
TCP connection time is not game RTT; connect failures are not packet loss. The tool does
not authenticate a manually chosen route or change routing. For a ready-to-import
Android WireGuard profile and a scoped relay/firewall configuration, use the
[operator guide](../../gameopt/deploy/wireguard/README.md). The [Kotlin companion](../../gameopt/android/README.md) imports the same Android profile. Android VPN consent,
relay provisioning and tunnel activation remain explicit operator actions. Turn the
tunnel off in the official app to return to the direct path.

## Live validation before claiming an improvement

- Native Windows CI exercises synthetic Win32 fixtures, not your installed MuMu.
- Verify exact MuMu version and guest/instance mapping before using configuration
  controls on your workstation; run crash/rollback, missing permission, PID reuse and multi-instance scenarios.
- Measure actual games and ALAS workloads and verify no functional regression. Report
  the workload, denominator, sample counts and raw data; do not claim 100× from a
  request count, a synthetic fixture or a single run.
- This version does not implement multipath or automatic relay switching, undocumented
  MuMu host settings, automatic emulator power cycling, or hands-off tuning. Do not
  infer any of these capabilities from an observed benchmark result.

Run `dev_tools/check.sh gameopt` (format, Clippy, tests and release build). On Linux,
then run `dev_tools/check.sh gameopt-contract` to verify the compiled CLI against an
authenticated, isolated ALAS API fixture.
