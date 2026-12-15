# GameOpt context map

GameOpt is a local tool underneath the ALAS modernization branch. Its domain is
**a controlled tuning experiment**, not device management or worker lifecycle.
Keep one Rust binary for now: these contexts share deployment and versioning,
not ownership of decisions or platform side effects.

| Context | Owns | Does not own |
| --- | --- | --- |
| **Evidence** | Host/guest observations, a sampled process, a trial and matched comparison. A typed benchmark verdict is the public input to advice. | Tuning effects, recovery or the truth of operator-entered claims. |
| **Optimization** | Tuning advice; explicit Windows priority/Android display actions; the operator's experiment receipt. | ALAS worker startup, VPN or benchmark accounting. Advice cannot invoke a tuning command. |
| **Connectivity** | Bounded connection observations, route comparisons and scoped WireGuard material. | Game packet telemetry, credential distribution or automatically switching routes. |
| **Recovery** | The opt-in policy update workflow and its transport to the local authenticated ALAS API. | Deciding or executing worker restarts; `alasd` owns that state and policy enforcement. |

`cli.rs` composes the context entry points. Optimization reads recomputed benchmark
evidence via the **Evidence** facade; it does not import benchmark internals. The other
contexts do not call each other. IO lives at the edge of each use case (JSON files,
Windows handles, ADB, or local HTTP); the experiment and advisory health decisions
are pure and covered by small tests. `gameopt/tests/architecture.rs` guards this
dependency direction and keeps those pure decision modules free of direct I/O.

The dashboard is a separate consumer. It reads versioned reports locally, and uses
the existing authenticated ALAS surface for recovery. It does not run GameOpt commands.
The [Android companion](../../gameopt/android/README.md) is another explicit
consumer of Connectivity artifacts: a locally imported WireGuard profile crosses
the boundary; neither the desktop CLI nor the dashboard can toggle the guest VPN.
The CLI keeps version-1 benchmark inputs compatible. Version-2 inputs explicitly
name the one treatment allowed to change; comparisons continue to produce version-1
reports, with optional treatment metadata for the dashboard.

## Vocabulary for changes

- An **observation** is an individual read against a process identity. A **trial**
  adds workload outcomes over the matching observation window. A **comparison**
  evaluates matched trials; it does not approve an optimization.
- **Advice** is read-only. An **actuation** is an operator-authorized change with
  identity and expected-state checks. A **receipt** records evidence, not a promise
  of automatic rollback.
- A **relay candidate** is a measured TCP route option, not a running VPN or a
  verified game route.

Promote a context to its own crate only when something needs to reuse it as a library,
or when a real dependency or release constraint requires compiler-level isolation.
Do not introduce a server, a repository abstraction, or a global event bus solely to
make the folder layout look like DDD.
