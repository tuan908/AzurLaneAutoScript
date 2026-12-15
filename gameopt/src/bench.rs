//! Offline comparison of operator-collected GameOpt trials.
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;

const MAX_BYTES: u64 = 1024 * 1024;
const MIN_TRIALS: usize = 7;
const MAX_TRIALS: usize = 200;
const MAX_SECONDS: f64 = 86_400.0;

#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Setup {
    workload: String,
    host: String,
    emulator_version: String,
    width: u32,
    height: u32,
    fps: u32,
    warmup_seconds: u32,
    trial_seconds: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Trial {
    pair: u32,
    elapsed_seconds: f64,
    cpu_seconds: f64,
    completed: u32,
    failures: u32,
    peak_private_bytes: u64,
    capture_p95_ms: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Artifact {
    schema_version: u32,
    setup: Setup,
    profile: String,
    trials: Vec<Trial>,
}

#[derive(Serialize)]
struct Stats {
    median: f64,
    p95: f64,
}

#[derive(Serialize)]
struct Summary {
    cpu_seconds_per_task: Stats,
    tasks_per_minute: Stats,
    peak_private_bytes: Stats,
    trial_capture_p95_ms: Stats,
    failures: u64,
}

fn invalid(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg.into())
}

fn read(path: &Path) -> io::Result<Artifact> {
    if !path.metadata()?.is_file() {
        return Err(invalid("benchmark input must be a regular file"));
    }
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid("benchmark input must be a regular file"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(invalid("benchmark input exceeds 1 MiB"));
    }
    serde_json::from_slice(&bytes).map_err(invalid_json)
}

fn invalid_json(err: serde_json::Error) -> io::Error {
    invalid(err.to_string())
}

fn short_label(label: &str) -> bool {
    !label.trim().is_empty() && label.len() <= 128 && !label.chars().any(char::is_control)
}

fn validate(a: &mut Artifact) -> io::Result<()> {
    let s = &a.setup;
    if a.schema_version != 1
        || ![&s.workload, &s.host, &s.emulator_version, &a.profile]
            .into_iter()
            .all(|field| short_label(field))
        || s.width == 0
        || s.height == 0
        || s.fps == 0
        || s.warmup_seconds == 0
        || s.warmup_seconds > 3_600
        || s.trial_seconds < 10
        || f64::from(s.trial_seconds) > MAX_SECONDS
        || !(MIN_TRIALS..=MAX_TRIALS).contains(&a.trials.len())
    {
        return Err(invalid(
            "invalid version, setup, or trial count (expected 7–200)",
        ));
    }
    a.trials.sort_unstable_by_key(|trial| trial.pair);
    if a.trials.windows(2).any(|w| w[0].pair == w[1].pair) {
        return Err(invalid("duplicate trial pair"));
    }
    for t in &a.trials {
        if t.pair == 0
            || t.completed == 0
            || !t.elapsed_seconds.is_finite()
            || (t.elapsed_seconds - f64::from(s.trial_seconds)).abs()
                > f64::from(s.trial_seconds) * 0.02
            || !t.cpu_seconds.is_finite()
            || !(0.000_000_1..=MAX_SECONDS * 4096.0).contains(&t.cpu_seconds)
            || t.peak_private_bytes == 0
            || !t.capture_p95_ms.is_finite()
            || !(0.0 < t.capture_p95_ms && t.capture_p95_ms <= t.elapsed_seconds * 1000.0)
        {
            return Err(invalid(format!("invalid measurements for pair {}", t.pair)));
        }
    }
    Ok(())
}

fn stats(values: impl Iterator<Item = f64>) -> Stats {
    let mut values: Vec<_> = values.collect();
    values.sort_unstable_by(f64::total_cmp);
    let n = values.len();
    Stats {
        median: (values[(n - 1) / 2] + values[n / 2]) / 2.0,
        p95: values[(n * 95).div_ceil(100) - 1],
    }
}

fn unit_cost(trial: &Trial) -> f64 {
    trial.cpu_seconds / f64::from(trial.completed)
}

fn throughput(trial: &Trial) -> f64 {
    60.0 * f64::from(trial.completed) / trial.elapsed_seconds
}

fn summarize(a: &Artifact) -> Summary {
    Summary {
        cpu_seconds_per_task: stats(a.trials.iter().map(unit_cost)),
        tasks_per_minute: stats(a.trials.iter().map(throughput)),
        peak_private_bytes: stats(a.trials.iter().map(|t| t.peak_private_bytes as f64)),
        trial_capture_p95_ms: stats(a.trials.iter().map(|t| t.capture_p95_ms)),
        failures: a.trials.iter().map(|t| u64::from(t.failures)).sum(),
    }
}

#[derive(Serialize)]
pub(crate) struct PolicyEvidence {
    pub(crate) paired_trials: usize,
    pub(crate) cpu_seconds_per_task_reduction_bps: i64,
    pub(crate) throughput_change_bps: i64,
    pub(crate) additional_failures: u64,
    pub(crate) eligible: bool,
}

pub(crate) fn policy_evidence(
    baseline: &Path,
    candidate: &Path,
    expected_profile: &str,
) -> io::Result<PolicyEvidence> {
    let (evidence, _) = evaluate(read(baseline)?, read(candidate)?, Some(expected_profile))?;
    Ok(evidence)
}

fn evaluate(
    mut baseline: Artifact,
    mut candidate: Artifact,
    expected_profile: Option<&str>,
) -> io::Result<(PolicyEvidence, serde_json::Value)> {
    validate(&mut baseline)?;
    validate(&mut candidate)?;
    if expected_profile.is_some_and(|expected| expected != candidate.profile) {
        return Err(invalid(
            "candidate artifact profile does not match the requested profile",
        ));
    }
    if baseline.setup != candidate.setup
        || baseline.profile == candidate.profile
        || !baseline
            .trials
            .iter()
            .map(|t| t.pair)
            .eq(candidate.trials.iter().map(|t| t.pair))
    {
        return Err(invalid(
            "comparison requires matching setups and pair IDs, and distinct profiles",
        ));
    }
    let b = summarize(&baseline);
    let c = summarize(&candidate);
    let paired = baseline.trials.iter().zip(&candidate.trials);
    let cpu_ratio = stats(paired.clone().map(|(b, c)| unit_cost(c) / unit_cost(b)));
    let mut gates = Vec::new();
    if paired
        .clone()
        .any(|(b, c)| throughput(c) < throughput(b) * 0.98)
    {
        gates.push("paired_throughput_below_98_percent");
    }
    if paired.clone().any(|(b, c)| c.failures > b.failures) {
        gates.push("increased_paired_failures");
    }
    if paired
        .clone()
        .any(|(b, c)| c.capture_p95_ms > b.capture_p95_ms * 1.05)
    {
        gates.push("paired_capture_p95_regressed_over_5_percent");
    }
    if paired
        .clone()
        .any(|(b, c)| c.peak_private_bytes as f64 > b.peak_private_bytes as f64 * 1.05)
    {
        gates.push("paired_peak_memory_regressed_over_5_percent");
    }
    let consistent_cpu_improvement = cpu_ratio.median <= 0.85
        && paired
            .clone()
            .filter(|(b, c)| unit_cost(c) < unit_cost(b))
            .count()
            >= (baseline.trials.len() * 4).div_ceil(5);
    let decision = if !gates.is_empty() {
        "do_not_recommend"
    } else if consistent_cpu_improvement {
        "promising_in_supplied_trials"
    } else {
        "insufficient_evidence"
    };
    let evidence = PolicyEvidence {
        paired_trials: baseline.trials.len(),
        cpu_seconds_per_task_reduction_bps: ((1.0 - cpu_ratio.median) * 10_000.0).floor() as i64,
        throughput_change_bps: paired
            .clone()
            .map(|(b, c)| ((throughput(c) / throughput(b) - 1.0) * 10_000.0).floor() as i64)
            .min()
            .expect("validated nonempty pairs"),
        additional_failures: paired
            .map(|(b, c)| u64::from(c.failures.saturating_sub(b.failures)))
            .sum(),
        eligible: gates.is_empty() && consistent_cpu_improvement,
    };
    let report = serde_json::json!({
        "schema_version": 1,
        "pair_count": baseline.trials.len(),
        "baseline_profile": baseline.profile,
        "candidate_profile": candidate.profile,
        "baseline": b,
        "candidate": c,
        "paired_cpu_cost_ratio_candidate_over_baseline": cpu_ratio,
        "blocked_by": gates,
        "decision": decision,
        "policy_evidence": &evidence,
        "evidence_scope": "operator_supplied_trials_not_an_optimization_or_release_approval"
    });
    Ok((evidence, report))
}

fn compare(baseline: Artifact, candidate: Artifact) -> io::Result<serde_json::Value> {
    evaluate(baseline, candidate, None).map(|(_, report)| report)
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    let value = match args {
        [sub, baseline, candidate] if sub == "compare" => {
            compare(read(Path::new(baseline))?, read(Path::new(candidate))?)?
        }
        [sub, path] if sub == "validate" => {
            let mut a = read(Path::new(path))?;
            validate(&mut a)?;
            serde_json::json!({"schema_version": 1, "profile": a.profile, "trials": a.trials.len(), "valid": true})
        }
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Usage: gameopt bench compare BASELINE.json CANDIDATE.json | bench validate ARTIFACT.json",
            ));
        }
    };
    serde_json::to_writer(&mut *out, &value).map_err(io::Error::other)?;
    writeln!(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn artifact(profile: &str, cpu: f64) -> Artifact {
        Artifact {
            schema_version: 1,
            setup: Setup {
                workload: "alas-task".into(),
                host: "same-host".into(),
                emulator_version: "test".into(),
                width: 1280,
                height: 720,
                fps: 30,
                warmup_seconds: 10,
                trial_seconds: 60,
            },
            profile: profile.into(),
            trials: (1..=7)
                .map(|pair| Trial {
                    pair,
                    elapsed_seconds: 60.0,
                    cpu_seconds: cpu,
                    completed: 100,
                    failures: 0,
                    peak_private_bytes: 10_000,
                    capture_p95_ms: 80.0,
                })
                .collect(),
        }
    }

    #[test]
    fn paired_comparison_preserves_scope_and_sorts_pair_ids() {
        let mut candidate = artifact("candidate", 70.0);
        candidate.trials.reverse();
        let r = compare(artifact("baseline", 100.0), candidate).unwrap();
        assert_eq!(r["decision"], "promising_in_supplied_trials");
        assert_eq!(r["pair_count"], 7);
    }

    #[test]
    fn policy_verdict_binds_candidate_profile() {
        let (evidence, _) = evaluate(
            artifact("baseline", 100.0),
            artifact("candidate", 70.0),
            Some("candidate"),
        )
        .unwrap();
        assert!(evidence.eligible);
        assert_eq!(evidence.paired_trials, 7);
        assert_eq!(evidence.additional_failures, 0);
        assert_eq!(evidence.throughput_change_bps, 0);
        assert_eq!(evidence.cpu_seconds_per_task_reduction_bps, 3000);
        assert!(evaluate(
            artifact("baseline", 100.0),
            artifact("candidate", 70.0),
            Some("unrelated"),
        )
        .is_err());
    }

    #[test]
    fn one_failed_pair_blocks_cpu_gain() {
        let mut candidate = artifact("candidate", 20.0);
        candidate.trials[0].failures = 1;
        let r = compare(artifact("baseline", 100.0), candidate).unwrap();
        assert_eq!(r["decision"], "do_not_recommend");
        assert_eq!(r["blocked_by"][0], "increased_paired_failures");
    }

    #[test]
    fn setup_mismatch_and_duplicate_pair_are_invalid() {
        let mut candidate = artifact("candidate", 20.0);
        candidate.setup.fps = 60;
        assert!(compare(artifact("baseline", 100.0), candidate).is_err());

        let mut candidate = artifact("candidate", 20.0);
        candidate.trials[0].pair = 2;
        assert!(compare(artifact("baseline", 100.0), candidate).is_err());
    }
}
