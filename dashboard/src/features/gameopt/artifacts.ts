import {
  Comparison,
  Discovery,
  NetworkComparison,
  NetworkProbe,
  Observation,
  Policy,
} from "./artifact-schemas";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 3_600;

type Metric = { label: string; value: string };

export interface ArtifactSummary {
  kind: "discovery" | "observation" | "comparison" | "policy" | "network";
  headline: string;
  detail: string;
  metrics: Metric[];
  pids?: { pid: number; role: "player" | "vm" | "service" }[];
}

function metric(label: string, value: string | number | null): Metric {
  return { label, value: value === null ? "Unavailable" : String(value) };
}

function mib(value: number | null) {
  return value === null ? null : (value / 2 ** 20).toFixed(2) + " MiB";
}

function ms(value: number | null) {
  return value === null ? null : (value / 1_000).toFixed(2) + " ms";
}

const SCANS = {
  complete: "Discovery complete",
  incomplete: "Discovery incomplete",
  unsupported: "Windows process scan unavailable",
};
const HEALTH = {
  insufficient_evidence: "Insufficient evidence",
  healthy: "Healthy in supplied evidence",
  not_running: "Process not running",
  observe: "Continue observing",
  cooldown: "Recovery cooldown",
  inspect_with_alasd: "Inspect in ALAS",
};
const DECISIONS = {
  do_not_recommend: "Candidate did not pass",
  promising_in_supplied_trials: "Promising in supplied trials",
  insufficient_evidence: "Insufficient evidence",
};
const GATES = {
  paired_throughput_below_98_percent: "throughput below 98% of baseline",
  increased_paired_failures: "more failures",
  paired_capture_p95_regressed_over_5_percent: "capture p95 over 5% worse",
  paired_peak_memory_regressed_over_5_percent: "sampled peak memory over 5% worse",
};

function arrow(before: number, after: number, precision: number) {
  return before.toFixed(precision) + " → " + after.toFixed(precision);
}

function summarizeDocument(value: unknown): ArtifactSummary | undefined {
  const discovery = Discovery.safeParse(value);
  if (discovery.success) {
    const data = discovery.data;
    const pids = [
      ...new Map(
        data.mumu_process_candidates.map((candidate) => [candidate.pid, candidate]),
      ).values(),
    ];
    return {
      kind: "discovery",
      headline: SCANS[data.process_scan],
      detail:
        "Candidate PIDs are snapshots. Verify the intended process in Task Manager before observing it.",
      metrics: [
        metric("Logical CPU capacity", data.host.logical_cpus),
        metric("Physical memory", mib(data.host.total_physical_memory_bytes)),
        metric("Process candidates", pids.length),
        metric("Discovery warnings", data.warnings.length),
      ],
      pids,
    };
  }
  const comparison = Comparison.safeParse(value);
  if (comparison.success) {
    const {
      baseline: b,
      candidate: c,
      decision,
      pair_count: count,
      blocked_by: gates,
      treatment,
    } = comparison.data;
    return {
      kind: "comparison",
      headline: DECISIONS[decision],
      detail:
        gates.length > 0
          ? "Blocked by: " + gates.map((gate) => GATES[gate]).join("; ") + "."
          : "These are operator-supplied trials, not optimization or release approval.",
      metrics: [
        metric("Paired trials", count),
        ...(treatment?.kind === "display_resolution"
          ? [
              metric(
                "Tested display resolution",
                `${treatment.baseline.width}×${treatment.baseline.height} → ${treatment.candidate.width}×${treatment.candidate.height}`,
              ),
            ]
          : treatment?.kind === "frame_rate"
            ? [
                metric(
                  "Tested frame rate",
                  `${treatment.baseline.fps} → ${treatment.candidate.fps} FPS`,
                ),
              ]
            : []),
        metric(
          "Median CPU seconds/task (baseline → candidate)",
          arrow(b.cpu_seconds_per_task.median, c.cpu_seconds_per_task.median, 3),
        ),
        metric(
          "Median tasks/min (baseline → candidate)",
          arrow(b.tasks_per_minute.median, c.tasks_per_minute.median, 1),
        ),
        metric(
          "Median sampled peak private memory (baseline → candidate)",
          mib(b.peak_private_bytes.median) + " → " + mib(c.peak_private_bytes.median),
        ),
        metric(
          "Median trial capture p95 (baseline → candidate)",
          arrow(b.trial_capture_p95_ms.median, c.trial_capture_p95_ms.median, 2) + " ms",
        ),
        metric("Failures (baseline → candidate)", arrow(b.failures, c.failures, 0)),
      ],
    };
  }
  const policy = Policy.safeParse(value);
  if (policy.success) {
    return {
      kind: "policy",
      headline: HEALTH[policy.data.health],
      detail: "Dry-run advice only. Worker recovery remains with ALAS.",
      metrics: [
        metric(
          "Candidate to review",
          policy.data.candidate_to_review === null ? "None" : "Available in the source report",
        ),
      ],
    };
  }
  const probe = NetworkProbe.safeParse(value);
  if (probe.success) {
    const { route, successes, failures, samples_us: samples } = probe.data;
    const times = samples.filter((time) => time !== null).toSorted((a, b) => a - b);
    if (times.length !== successes || samples.length - successes !== failures) {
      throw new Error("Network probe counts do not match its samples.");
    }
    return {
      kind: "network",
      headline: route === "direct" ? "Direct TCP probe" : "Relay-labeled TCP probe",
      detail: "TCP connection time is not game latency. Failed connections are not packet loss.",
      metrics: [
        metric("Successful connections", successes),
        metric("Failed connections", failures),
        metric("TCP connect p95", ms(times[Math.ceil(times.length * 0.95) - 1] ?? null)),
      ],
    };
  }
  const network = NetworkComparison.safeParse(value);
  if (network.success) {
    const { recommendation, pairs } = network.data;
    const improved = pairs.filter((pair) => pair.gate === "improved").length;
    if ((recommendation === "candidate_for_validation") !== (improved === pairs.length)) {
      throw new Error("Network recommendation does not match its paired results.");
    }
    return {
      kind: "network",
      headline:
        recommendation === "keep_direct" ? "Keep direct routing" : "Relay candidate for validation",
      detail: "TCP comparison only. No route was verified or changed by GameOpt.",
      metrics: [
        metric("Paired windows", pairs.length),
        metric("Windows that met the gate", improved),
        ...pairs.map((pair, i) =>
          metric(
            "Pair " + (i + 1) + " TCP connect p95 (direct → relay)",
            (ms(pair.direct.p95_us) ?? "Unavailable") +
              " → " +
              (ms(pair.relay.p95_us) ?? "Unavailable"),
          ),
        ),
      ],
    };
  }
  return undefined;
}

function summarizeObservations(text: string): ArtifactSummary {
  const lines = text.split("\n", MAX_ROWS + 1);
  if (lines.length > MAX_ROWS || lines.some((line) => line.length > 2_048)) {
    throw new Error("Observation files support at most 3,600 bounded JSON Lines records.");
  }
  const samples = lines.map((line) => {
    const parsed = Observation.safeParse(readJson(line, true));
    if (!parsed.success) {
      throw new Error(
        "Invalid GameOpt observation. Use unedited UTF-8 output from gameopt observe and an up-to-date browser.",
      );
    }
    return parsed.data;
  });
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last) throw new Error("No observation records found.");
  for (const [i, sample] of samples.entries()) {
    const previous = samples[i - 1];
    if (
      sample.pid !== first.pid ||
      sample.process_created_filetime_100ns !== first.process_created_filetime_100ns
    ) {
      throw new Error("All observation records must come from the same process.");
    }
    if (
      previous &&
      (sample.elapsed_ms <= previous.elapsed_ms ||
        sample.cpu_total_100ns < previous.cpu_total_100ns ||
        previous.process_exited)
    ) {
      throw new Error(
        "Observation timestamps or CPU counters are not ordered, or a record follows process exit.",
      );
    }
  }
  const memory = samples.flatMap(({ private_bytes: bytes }) => (bytes === null ? [] : [bytes]));
  const enough = samples.length > 1;
  return {
    kind: "observation",
    headline: last.process_exited ? "Process exited during observation" : "Process observation",
    detail: "Single-process counters only. Sampled memory may miss peaks between readings.",
    metrics: [
      metric("Process ID", first.pid),
      metric("Samples", samples.length),
      metric(
        "Observed time",
        enough ? ((last.elapsed_ms - first.elapsed_ms) / 1_000).toFixed(3) + " s" : null,
      ),
      metric(
        "CPU time delta",
        enough
          ? ((last.cpu_total_100ns - first.cpu_total_100ns) / 10_000_000).toFixed(3) + " s"
          : null,
      ),
      metric("Sampled private memory peak", mib(memory.length > 0 ? Math.max(...memory) : null)),
      metric("Private memory readings", memory.length + " of " + samples.length),
    ],
  };
}

function readJson(text: string, observation = false): unknown {
  try {
    if (!observation) return JSON.parse(text) as unknown;
    return JSON.parse(text, (key, value: unknown, context?: { source?: string }): unknown => {
      if (key === "process_created_filetime_100ns") {
        return typeof value === "number" ? context?.source : undefined;
      }
      return value;
    }) as unknown;
  } catch {
    // Native parse errors may reproduce untrusted imported content.
    return undefined;
  }
}

export function summarizeArtifact(raw: string): ArtifactSummary {
  if (raw.length > MAX_FILE_BYTES) throw new Error("Choose a GameOpt file no larger than 2 MiB.");
  const text = raw.trim();
  const document = summarizeDocument(readJson(text));
  if (document) return document;
  if (text.includes('"process_created_filetime_100ns"')) return summarizeObservations(text);
  throw new Error(
    "Unsupported or malformed GameOpt output. Choose a version-1 JSON or JSON Lines report.",
  );
}
