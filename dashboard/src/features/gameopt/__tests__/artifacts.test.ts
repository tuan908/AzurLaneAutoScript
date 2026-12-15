import { describe, expect, it } from "vitest";

import { MAX_FILE_BYTES, summarizeArtifact } from "../artifacts";

const discovery = {
  schema_version: 1,
  read_only: true,
  host: { os: "windows", arch: "x86_64", logical_cpus: 16, total_physical_memory_bytes: 2 ** 35 },
  process_scan: "complete",
  mumu_process_candidates: [{ pid: 31, role: "vm", image: "DO NOT SHOW" }],
  warnings: ["C:\\private\\file"],
};

function observation(elapsed: number, cpu: number, memory: number | null, identityOffset = 0) {
  return JSON.stringify({
    schema_version: 1,
    read_only: true,
    pid: 31,
    process_created_filetime_100ns: "identity",
    elapsed_ms: elapsed,
    cpu_total_100ns: cpu,
    private_bytes: memory,
    process_exited: false,
  }).replace('"identity"', String(134123456789012340n + BigInt(identityOffset)));
}

const stats = { median: 1, p95: 2 };
const summary = {
  cpu_seconds_per_task: stats,
  tasks_per_minute: stats,
  peak_private_bytes: stats,
  trial_capture_p95_ms: stats,
  failures: 0,
};

describe("GameOpt local artifact validation", () => {
  it("allows only explicit projected values and keeps validated process IDs", () => {
    const result = summarizeArtifact(JSON.stringify(discovery));
    expect(result).toMatchObject({ kind: "discovery", pids: [{ pid: 31, role: "vm" }] });
    expect(JSON.stringify(result)).not.toMatch(/DO NOT SHOW|private/);
  });

  it("summarizes JSONL sampled process counters without retaining identities", () => {
    const records = [observation(0, 0, null), observation(1_000, 5_000_000, 2 ** 20)];
    const result = summarizeArtifact(records.join("\n"));
    expect(result).toMatchObject({
      kind: "observation",
      metrics: expect.arrayContaining([
        { label: "Sampled private memory peak", value: "1.00 MiB" },
        { label: "CPU time delta", value: "0.500 s" },
        { label: "Private memory readings", value: "1 of 2" },
      ]),
    });
    expect(JSON.stringify(result)).not.toContain("134123456789012340");
  });

  it("rejects changing process identities even when JS numbers round to the same value", () => {
    expect(() =>
      summarizeArtifact([observation(0, 0, null), observation(1_000, 10, 7, 1)].join("\n")),
    ).toThrow("same process");
  });

  it("only displays aggregate benchmark metrics and a known verdict", () => {
    const text = JSON.stringify({
      schema_version: 1,
      pair_count: 7,
      baseline: summary,
      candidate: summary,
      baseline_profile: "secret host label",
      decision: "insufficient_evidence",
      blocked_by: [],
      evidence_scope: "operator_supplied_trials_not_an_optimization_or_release_approval",
    });
    const result = summarizeArtifact(text);
    expect(result).toMatchObject({ kind: "comparison", headline: "Insufficient evidence" });
    expect(JSON.stringify(result)).not.toContain("secret host label");
  });

  it("shows the deliberately changed resolution without exposing profile labels", () => {
    const result = summarizeArtifact(
      JSON.stringify({
        schema_version: 1,
        pair_count: 7,
        baseline: summary,
        candidate: summary,
        decision: "promising_in_supplied_trials",
        blocked_by: [],
        evidence_scope: "operator_supplied_trials_not_an_optimization_or_release_approval",
        treatment: {
          kind: "display_resolution",
          baseline: { width: 1280, height: 720, secret: "private data" },
          candidate: { width: 960, height: 540 },
        },
      }),
    );
    expect(result.metrics).toContainEqual({
      label: "Tested display resolution",
      value: "1280×720 → 960×540",
    });
    expect(JSON.stringify(result)).not.toContain("private data");
  });

  it("shows dry-run policy while dropping untrusted free-form candidate IDs", () => {
    const result = summarizeArtifact(
      JSON.stringify({
        schema_version: 1,
        dry_run: true,
        recovery_owner: "alasd",
        health: "observe",
        candidate_to_review: "file://sensitive",
      }),
    );
    expect(result).toMatchObject({ kind: "policy", headline: "Continue observing" });
    expect(JSON.stringify(result)).not.toContain("sensitive");
  });

  it("measures TCP connect results without retaining an imported endpoint", () => {
    const result = summarizeArtifact(
      JSON.stringify({
        schema_version: 1,
        metric: "tcp_connect",
        route: "direct",
        endpoint: "10.0.0.5:1234",
        successes: 2,
        failures: 1,
        samples_us: [1200, null, 700],
      }),
    );
    expect(result).toMatchObject({
      kind: "network",
      metrics: expect.arrayContaining([{ label: "TCP connect p95", value: "1.20 ms" }]),
    });
    expect(JSON.stringify(result)).not.toContain("10.0.0.5");
  });

  it("rejects unsupported, malformed, and oversized input without echoing private text", () => {
    for (const untrusted of [
      JSON.stringify({ ...discovery, schema_version: 42 }),
      JSON.stringify({
        ...discovery,
        mumu_process_candidates: [{ pid: "secret token", role: "vm" }],
      }),
      "{secret token",
      " ",
    ]) {
      expect(() => summarizeArtifact(untrusted)).toThrow();
      expect(() => summarizeArtifact(untrusted)).not.toThrow("secret token");
    }
    expect(() => summarizeArtifact("x".repeat(MAX_FILE_BYTES + 1))).toThrow("2 MiB");
  });
});
