# GameOpt: measure before tuning

GameOpt is an optional Rust command-line tool for Windows + MuMu. Start with evidence from
the unmodified machine. Keep ownership of ALAS workers and recovery in `alasd`, and keep the
[ALAS soak probe](soak-probe.md) for long-running worker, log and UI health. GameOpt does not
ship with the launcher or run in the background.

## First slice: read-only discovery

Run these commands in the Windows checkout, with MuMu running:

```powershell
cargo run --locked --release --manifest-path gameopt/Cargo.toml -- discover
cargo run --locked --release --manifest-path gameopt/Cargo.toml -- discover --json
```

The version-1 JSON includes CPU parallelism available to the process, host physical RAM on
Windows, and snapshot-based MuMu process candidates with image, PID, parent PID and role.
No executable paths, command lines, ADB data, network requests, or files are collected or
written by the command. It starts no subprocesses and does not ask for administrator rights.

- `complete` means enumeration finished; an empty list means no known names matched.
- `incomplete` means enumeration failed or stopped early; keep any returned candidates
  but do not interpret an empty list as proof MuMu is absent.
- `unsupported` on Linux/WSL reports only portable host facts. Run the Windows binary
  outside WSL to see Windows processes.
- Candidates are exact known image-name matches, not verified installations or instance
  identities. PIDs and parent PIDs can become stale; never use them to target an action.

As a workstation check, compare the discovered names and PIDs with Task Manager before
and after opening MuMu, then with a second instance. Include your MuMu version and any
unmatched process names when reporting results. The synthetic Windows CI fixture checks
native enumeration but cannot verify a real emulator.

## Roadmap and evidence gates

| Slice | Deliverable and gate |
| --- | --- |
| Discovery (next) | Verify installed version and identify each instance using supported, read-only MuMu interfaces. Pair any tracked PID with process creation time. Keep unknown versions explicitly unsupported. |
| Telemetry | Bounded local collection of CPU time, private memory and I/O, with explicit unavailable samples. Compare with Task Manager or an independent Windows counter before trusting the collector. |
| Baseline | Record hardware/emulator version, workload, resolution, FPS, warm-up and run duration. Repeat paired trials at fixed settings; report CPU-seconds per completed task, memory peak, capture p95, task throughput and failures. Include raw samples and collector overhead. |
| Optimization | Change one setting at a time. Require workload benefit and no throughput or reliability regression. Prefer assisted/manual changes until a supported write API and crash-safe rollback have both been verified. |
| Recovery and routing | Keep recovery under the existing ALAS owner. Consider network routing separately only after direct-route latency, jitter and loss are measured; keep the direct route if no candidate improves it. |

A 100× claim must identify the workload and denominator. Discovery is not a performance
measurement. No configuration writes, scheduler changes, VPN/relay support, automatic
recovery, or dashboard integration are part of this slice.

Verification: `dev_tools/check.sh gameopt`. The same entry point runs in Windows CI
for native discovery and on Linux for the portable contract.
