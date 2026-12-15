//! Pure experiment validation and comparison. No files, OS state or actuation.
use serde::{Deserialize, Serialize};

const MIN_TRIALS: usize = 7;
const MAX_TRIALS: usize = 200;
const MAX_SECONDS: f64 = 86_400.0;

#[derive(Clone, Deserialize, PartialEq)]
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
pub(super) struct Trial {
    pair: u32,
    elapsed_seconds: f64,
    cpu_seconds: f64,
    completed: u32,
    failures: u32,
    peak_private_bytes: u64,
    capture_p95_ms: f64,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Treatment {
    FrameRate,
    DisplayResolution,
}

// Missing is allowed only for v1; explicit null is never a valid treatment.
fn present_treatment<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Treatment>, D::Error> {
    Treatment::deserialize(deserializer).map(Some)
}

#[derive(Serialize)]
pub(super) struct FrameRate {
    fps: u32,
}

#[derive(Serialize)]
pub(super) struct Resolution {
    width: u32,
    height: u32,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum TreatmentReport {
    FrameRate {
        baseline: FrameRate,
        candidate: FrameRate,
    },
    DisplayResolution {
        baseline: Resolution,
        candidate: Resolution,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Artifact {
    schema_version: u32,
    #[serde(default, deserialize_with = "present_treatment")]
    treatment: Option<Treatment>,
    setup: Setup,
    pub(super) profile: String,
    pub(super) trials: Vec<Trial>,
}

#[derive(Serialize)]
pub(super) struct Stats {
    median: f64,
    p95: f64,
}

#[derive(Serialize)]
pub(super) struct Summary {
    cpu_seconds_per_task: Stats,
    tasks_per_minute: Stats,
    peak_private_bytes: Stats,
    trial_capture_p95_ms: Stats,
    failures: u64,
}

pub(super) struct Comparison {
    pub(super) baseline_profile: String,
    pub(super) candidate_profile: String,
    pub(super) baseline: Summary,
    pub(super) candidate: Summary,
    pub(super) paired_cpu_cost_ratio: Stats,
    pub(super) blocked_by: Vec<&'static str>,
    pub(super) decision: &'static str,
    pub(super) policy_evidence: PolicyEvidence,
    pub(super) treatment: Option<TreatmentReport>,
}

fn short_label(label: &str) -> bool {
    !label.trim().is_empty() && label.len() <= 128 && !label.chars().any(char::is_control)
}

pub(super) fn validate(a: &mut Artifact) -> Result<(), String> {
    let s = &a.setup;
    if !matches!((a.schema_version, a.treatment), (1, None) | (2, Some(_)))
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
        return Err("invalid version, setup, or trial count (expected 7–200)".into());
    }
    a.trials.sort_unstable_by_key(|trial| trial.pair);
    if a.trials.windows(2).any(|w| w[0].pair == w[1].pair) {
        return Err("duplicate trial pair".into());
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
            return Err(format!("invalid measurements for pair {}", t.pair));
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

fn compare_setups(
    baseline: &Artifact,
    candidate: &Artifact,
) -> Result<Option<TreatmentReport>, String> {
    const SETUP_MISMATCH: &str =
        "comparison requires matching setups and pair IDs, and distinct profiles";
    if baseline.schema_version != candidate.schema_version {
        return Err("comparison requires matching artifact schema versions".into());
    }
    let b = &baseline.setup;
    let c = &candidate.setup;
    let mut normalized = c.clone();
    let report = match (baseline.treatment, candidate.treatment) {
        (None, None) => None,
        (Some(Treatment::FrameRate), Some(Treatment::FrameRate)) if b.fps != c.fps => {
            normalized.fps = b.fps;
            Some(TreatmentReport::FrameRate {
                baseline: FrameRate { fps: b.fps },
                candidate: FrameRate { fps: c.fps },
            })
        }
        (Some(Treatment::DisplayResolution), Some(Treatment::DisplayResolution))
            if (b.width, b.height) != (c.width, c.height) =>
        {
            (normalized.width, normalized.height) = (b.width, b.height);
            Some(TreatmentReport::DisplayResolution {
                baseline: Resolution {
                    width: b.width,
                    height: b.height,
                },
                candidate: Resolution {
                    width: c.width,
                    height: c.height,
                },
            })
        }
        _ => {
            return Err(
                "both arms must declare the same treatment and its setting must change".into(),
            )
        }
    };
    if b != &normalized {
        return Err(if report.is_some() {
            "non-treatment setup fields must match"
        } else {
            SETUP_MISMATCH
        }
        .into());
    }
    Ok(report)
}

pub(super) fn evaluate(
    mut baseline: Artifact,
    mut candidate: Artifact,
    expected_profile: Option<&str>,
) -> Result<Comparison, String> {
    validate(&mut baseline)?;
    validate(&mut candidate)?;
    if expected_profile.is_some_and(|expected| expected != candidate.profile) {
        return Err("candidate artifact profile does not match the requested profile".into());
    }
    let treatment = compare_setups(&baseline, &candidate)?;
    if baseline.profile == candidate.profile
        || !baseline
            .trials
            .iter()
            .map(|t| t.pair)
            .eq(candidate.trials.iter().map(|t| t.pair))
    {
        return Err(
            "comparison requires matching setups and pair IDs, and distinct profiles".into(),
        );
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
    Ok(Comparison {
        baseline_profile: baseline.profile,
        candidate_profile: candidate.profile,
        baseline: b,
        candidate: c,
        paired_cpu_cost_ratio: cpu_ratio,
        blocked_by: gates,
        decision,
        policy_evidence: evidence,
        treatment,
    })
}

#[cfg(test)]
mod tests;
