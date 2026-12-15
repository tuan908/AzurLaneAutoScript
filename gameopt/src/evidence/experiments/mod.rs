//! Local JSON boundary for operator-collected trials.
mod domain;

use domain::{evaluate, validate, Artifact, PolicyEvidence};
use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;

const MAX_BYTES: u64 = 1024 * 1024;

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

pub(crate) fn policy_evidence(
    baseline: &Path,
    candidate: &Path,
    expected_profile: &str,
) -> io::Result<PolicyEvidence> {
    let report =
        evaluate(read(baseline)?, read(candidate)?, Some(expected_profile)).map_err(invalid)?;
    Ok(report.policy_evidence)
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    let value = match args {
        [sub, baseline, candidate] if sub == "compare" => {
            let report = evaluate(
                read(Path::new(baseline))?,
                read(Path::new(candidate))?,
                None,
            )
            .map_err(invalid)?;
            let mut value = serde_json::json!({
                "schema_version": 1,
                "pair_count": report.policy_evidence.paired_trials,
                "baseline_profile": report.baseline_profile,
                "candidate_profile": report.candidate_profile,
                "baseline": report.baseline,
                "candidate": report.candidate,
                "paired_cpu_cost_ratio_candidate_over_baseline": report.paired_cpu_cost_ratio,
                "blocked_by": report.blocked_by,
                "decision": report.decision,
                "policy_evidence": report.policy_evidence,
                "evidence_scope": "operator_supplied_trials_not_an_optimization_or_release_approval"
            });
            if let Some(treatment) = report.treatment {
                value["treatment"] = serde_json::to_value(treatment).map_err(io::Error::other)?;
            }
            value
        }
        [sub, path] if sub == "validate" => {
            let mut a = read(Path::new(path))?;
            validate(&mut a).map_err(invalid)?;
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
