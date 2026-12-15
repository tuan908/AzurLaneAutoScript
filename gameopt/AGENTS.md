# GameOpt contributor guide

GameOpt is one Rust binary with bounded contexts, not a second ALAS service.
Use the operator [runbook](../doc/modernization/gameopt.md) for CLI contracts.
Use the [context map](../doc/modernization/gameopt-architecture.md) to find an owner.

| Adding or changing | Start here | Preserve |
| --- | --- | --- |
| Host/guest identity, sampled counters or trial input | `src/evidence/` | Unknown is not zero; observed identity is not consent to mutate. |
| Matched-trial rules, performance gates or verdicts | `src/evidence/experiments/domain.rs` | Pure comparison; keep artifact loading and JSON response in the boundary. |
| Health/stall advice | `src/optimization/policy/domain.rs` | Advice does not execute. `alasd` owns worker recovery. |
| Tuning, priority, rollback receipts | `src/optimization/` | Explicit operator action; validate the target, expected value and read-back. |
| Route measurements and WireGuard config | `src/connectivity/` | TCP connects are not game RTT; generated config is not an active tunnel. |
| Recovery policy calls | `src/recovery/` | Loopback, authenticated `alasd` API; transport in `http.rs`. |
| Commands, usage and dispatch | `src/cli.rs` | Preserve CLI names, exit status and versioned JSON semantics. |
| Android consent, import and tunnel session | `android/app/src/main/kotlin/com/alas/gameopt/` | One included app, explicit destinations, no remote or startup tunnel actions. |
| Browser-side report summaries | `../dashboard/src/features/gameopt/` | Read local reports without upload or shell dispatch. |

Prefer narrow context entry points. Do not add a shared utilities layer for rules
exclusive to one context. Keep decisions deterministic and test them with fixtures;
test platform side effects through isolated adapters, never a real emulator by default.
Do not put credentials or workstation artifacts in source or test fixtures.

Before publishing: `dev_tools/check.sh gameopt` from the repository root. Linux with
Go available: also run `dev_tools/check.sh gameopt-contract` after the release build.
For changes to the benchmark JSON or dashboard reader, test both sides. Report native
Windows CI and real MuMu measurements separately.
