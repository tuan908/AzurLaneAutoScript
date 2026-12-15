import * as z from "zod";

const version = z.literal(1);
const count = z.number().int().nonnegative();
const number = z.number().nonnegative();
const pid = z.number().int().min(1).max(4_294_967_295);

export const Discovery = z.object({
  schema_version: version,
  read_only: z.literal(true),
  host: z.object({
    os: z.string().max(32),
    arch: z.string().max(32),
    logical_cpus: count.nullable(),
    total_physical_memory_bytes: count.nullable(),
  }),
  process_scan: z.enum(["complete", "incomplete", "unsupported"]),
  mumu_process_candidates: z
    .array(z.object({ pid, role: z.enum(["player", "vm", "service"]) }))
    .max(512),
  warnings: z.array(z.string().max(512)).max(16),
});
export const Observation = z.object({
  schema_version: version,
  read_only: z.literal(true),
  pid,
  // Rust outputs a u64 JSON number. Preserve its source text before testing identity.
  process_created_filetime_100ns: z.string().regex(/^[1-9][0-9]{0,19}$/),
  elapsed_ms: count.max(3_600_000),
  cpu_total_100ns: count,
  private_bytes: count.nullable(),
  process_exited: z.boolean(),
});

const stats = z.object({ median: number, p95: number });
const totals = z.object({
  cpu_seconds_per_task: stats,
  tasks_per_minute: stats,
  peak_private_bytes: stats,
  trial_capture_p95_ms: stats,
  failures: count,
});
const resolution = z.object({
  width: count.min(1).max(4_294_967_295),
  height: count.min(1).max(4_294_967_295),
});
const frameRate = z.object({ fps: count.min(1).max(4_294_967_295) });
const treatment = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("display_resolution"), baseline: resolution, candidate: resolution }),
  z.object({ kind: z.literal("frame_rate"), baseline: frameRate, candidate: frameRate }),
]);
export const Comparison = z.object({
  schema_version: version,
  pair_count: count.min(7).max(200),
  treatment: treatment.optional(),
  baseline: totals,
  candidate: totals,
  decision: z.enum(["do_not_recommend", "promising_in_supplied_trials", "insufficient_evidence"]),
  evidence_scope: z.literal("operator_supplied_trials_not_an_optimization_or_release_approval"),
  blocked_by: z
    .array(
      z.enum([
        "paired_throughput_below_98_percent",
        "increased_paired_failures",
        "paired_capture_p95_regressed_over_5_percent",
        "paired_peak_memory_regressed_over_5_percent",
      ]),
    )
    .max(4),
});
export const Policy = z.object({
  schema_version: version,
  dry_run: z.literal(true),
  recovery_owner: z.literal("alasd"),
  health: z.enum([
    "insufficient_evidence",
    "healthy",
    "not_running",
    "observe",
    "cooldown",
    "inspect_with_alasd",
  ]),
  candidate_to_review: z.string().min(1).max(128).nullable(),
});
export const NetworkProbe = z.object({
  schema_version: version,
  metric: z.literal("tcp_connect"),
  route: z.enum(["direct", "relay"]),
  successes: count.max(60),
  failures: count.max(60),
  samples_us: z.array(count.nullable()).min(1).max(60),
});
const latency = z.object({
  successes: count.max(60),
  failures: count.max(60),
  p95_us: count.nullable(),
});
export const NetworkComparison = z.object({
  schema_version: version,
  metric: z.literal("tcp_connect"),
  recommendation: z.enum(["keep_direct", "candidate_for_validation"]),
  applied: z.literal(false),
  pairs: z
    .array(
      z.object({
        first: z.enum(["direct", "relay"]),
        direct: latency,
        relay: latency,
        gate: z.enum([
          "improved",
          "direct_failure_rate_above_5_percent",
          "more_relay_failures",
          "median_regression",
          "tail_improvement_below_threshold",
          "insufficient_successes",
        ]),
      }),
    )
    .min(3)
    .max(8),
});
