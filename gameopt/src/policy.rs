use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const MAX_INPUT: u64 = 64 * 1024;
const MAX_CANDIDATES: usize = 32;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    schema_version: u8,
    // Milliseconds from the same monotonic time origin.
    now_ms: u64,
    health: Option<Health>,
    baseline: Option<String>,
    candidates: Vec<Candidate>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Health {
    observed_ms: u64,
    last_progress_ms: Option<u64>,
    consecutive_stall_checks: u16,
    running: Option<bool>,
    last_recovery_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    id: String,
    artifact: String,
    rollback_attested: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
enum HealthAdvice {
    InsufficientEvidence,
    Healthy,
    NotRunning,
    Observe,
    Cooldown,
    InspectWithAlasd,
}

#[derive(Serialize)]
struct Advice<'a> {
    schema_version: u8,
    dry_run: bool,
    recovery_owner: &'static str,
    health: HealthAdvice,
    candidate_to_review: Option<&'a str>,
}

fn health_advice(now: u64, health: Option<&Health>) -> HealthAdvice {
    let Some(h) = health else {
        return HealthAdvice::InsufficientEvidence;
    };
    if h.observed_ms > now
        || now - h.observed_ms > 30_000
        || h.last_progress_ms.is_some_and(|p| p > h.observed_ms)
        || h.last_recovery_ms.is_some_and(|r| r > now)
    {
        return HealthAdvice::InsufficientEvidence;
    }
    match h.running {
        None => return HealthAdvice::InsufficientEvidence,
        Some(false) => return HealthAdvice::NotRunning,
        Some(true) => {}
    }
    let Some(progress) = h.last_progress_ms else {
        return HealthAdvice::InsufficientEvidence;
    };
    if h.observed_ms - progress < 120_000 {
        return HealthAdvice::Healthy;
    }
    if h.consecutive_stall_checks < 3 {
        return HealthAdvice::Observe;
    }
    if h.last_recovery_ms.is_some_and(|r| now - r < 300_000) {
        return HealthAdvice::Cooldown;
    }
    HealthAdvice::InspectWithAlasd
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn artifact_path(directory: &Path, name: &str) -> io::Result<PathBuf> {
    if name.len() > 128
        || name.strip_suffix(".json").is_none_or(|stem| {
            stem.is_empty()
                || !stem
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        })
    {
        return Err(invalid(
            "benchmark artifacts must be sibling JSON filenames",
        ));
    }
    let path = directory.join(name);
    if !std::fs::symlink_metadata(&path)?.is_file() {
        return Err(invalid(
            "benchmark artifact must be a regular file, not a symlink",
        ));
    }
    Ok(path)
}

fn advise<'a>(evidence: &'a Evidence, directory: &Path) -> io::Result<Advice<'a>> {
    if evidence.schema_version != 1 || evidence.candidates.len() > MAX_CANDIDATES {
        return Err(invalid(
            "unsupported policy schema or candidate limit exceeded",
        ));
    }
    let mut ids = std::collections::BTreeSet::new();
    let mut artifacts = std::collections::BTreeSet::new();
    for c in &evidence.candidates {
        if c.id.is_empty()
            || c.id.len() > 64
            || !c
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            || !ids.insert(&c.id)
            || !artifacts.insert(&c.artifact)
            || evidence.baseline.as_ref() == Some(&c.artifact)
        {
            return Err(invalid(
                "invalid candidate ID or duplicate candidate artifact",
            ));
        }
    }
    let health = health_advice(evidence.now_ms, evidence.health.as_ref());
    let mut best: Option<(&str, i64, i64)> = None;
    if health == HealthAdvice::Healthy && evidence.candidates.iter().any(|c| c.rollback_attested) {
        let baseline = artifact_path(
            directory,
            evidence
                .baseline
                .as_deref()
                .ok_or_else(|| invalid("a shared baseline is required for candidate review"))?,
        )?;
        for c in evidence.candidates.iter().filter(|c| c.rollback_attested) {
            let candidate = artifact_path(directory, &c.artifact)?;
            let e = crate::bench::policy_evidence(&baseline, &candidate, &c.id)?;
            if e.eligible && e.paired_trials >= 5 && e.additional_failures == 0 {
                let score = (
                    e.cpu_seconds_per_task_reduction_bps,
                    e.throughput_change_bps,
                );
                if best.is_none_or(|(id, cpu, throughput)| {
                    score > (cpu, throughput) || (score == (cpu, throughput) && c.id.as_str() < id)
                }) {
                    best = Some((&c.id, score.0, score.1));
                }
            }
        }
    }
    let candidate_to_review = best.map(|(id, _, _)| id);
    Ok(Advice {
        schema_version: 1,
        dry_run: true,
        recovery_owner: "alasd",
        health,
        candidate_to_review,
    })
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    let [command, path] = args else {
        return Err(invalid("usage: gameopt policy advise EVIDENCE.json"));
    };
    if command != "advise" {
        return Err(invalid("usage: gameopt policy advise EVIDENCE.json"));
    }
    // Check before opening to avoid blocking on named pipes. The read is independently capped.
    if !std::fs::metadata(path)?.is_file() {
        return Err(invalid("policy evidence must be a regular file"));
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_INPUT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_INPUT {
        return Err(invalid("policy evidence exceeds 64 KiB"));
    }
    let evidence: Evidence = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
    serde_json::to_writer(
        &mut *out,
        &advise(
            &evidence,
            Path::new(path).parent().unwrap_or_else(|| Path::new(".")),
        )?,
    )
    .map_err(io::Error::other)?;
    writeln!(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 500_000;

    fn health(progress: u64) -> Health {
        Health {
            observed_ms: NOW,
            last_progress_ms: Some(progress),
            consecutive_stall_checks: 3,
            running: Some(true),
            last_recovery_ms: None,
        }
    }

    #[test]
    fn stale_missing_future_and_cooldown_do_not_escalate() {
        assert_eq!(health_advice(NOW, None), HealthAdvice::InsufficientEvidence);
        let mut h = health(NOW - 130_000);
        h.observed_ms -= 31_000;
        assert_eq!(
            health_advice(NOW, Some(&h)),
            HealthAdvice::InsufficientEvidence
        );
        h.observed_ms = NOW;
        h.last_recovery_ms = Some(NOW + 1);
        assert_eq!(
            health_advice(NOW, Some(&h)),
            HealthAdvice::InsufficientEvidence
        );
        h.last_recovery_ms = Some(NOW - 10_000);
        assert_eq!(health_advice(NOW, Some(&h)), HealthAdvice::Cooldown);
        h.last_recovery_ms = None;
        assert_eq!(health_advice(NOW, Some(&h)), HealthAdvice::InspectWithAlasd);
        h.consecutive_stall_checks = 2;
        assert_eq!(health_advice(NOW, Some(&h)), HealthAdvice::Observe);
    }

    #[test]
    fn unhealthy_hosts_never_read_artifacts_and_duplicates_fail_closed() {
        let mut e = Evidence {
            schema_version: 1,
            now_ms: NOW,
            health: None,
            baseline: Some("invalid missing baseline".into()),
            candidates: vec![Candidate {
                id: "candidate".into(),
                artifact: "invalid missing candidate".into(),
                rollback_attested: true,
            }],
        };
        assert_eq!(
            advise(&e, Path::new(".")).unwrap().candidate_to_review,
            None
        );
        e.health = Some(health(NOW - 100));
        assert!(advise(&e, Path::new(".")).is_err());
        e.candidates[0].rollback_attested = false;
        assert_eq!(
            advise(&e, Path::new(".")).unwrap().candidate_to_review,
            None
        );
    }

    #[test]
    fn path_traversal_and_absolute_paths_are_rejected_before_lookup() {
        for name in [
            "../other.json",
            "C:\\file.json",
            "/foo.json",
            "foo/bar.json",
        ] {
            assert_eq!(
                artifact_path(Path::new("."), name).unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
        }
    }
}
