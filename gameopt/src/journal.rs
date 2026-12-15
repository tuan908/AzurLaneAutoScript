//! Bounded, append-only records for manual configuration experiments.
//!
//! The operator supplies fingerprints; this module never reads emulator settings.
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
    sync::atomic::{AtomicUsize, Ordering},
};

#[cfg(test)]
mod tests;

const SCHEMA: u8 = 1;
const MAX_RECORD_BYTES: usize = 1024;
const PREPARED: &str = "01-prepared.json";
const DECISION: &str = "02-decision.json";
const RESTORED: &str = "03-restored.json";
static TEMP_ID: AtomicUsize = AtomicUsize::new(0);

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Prepared {
    schema_version: u8,
    baseline_sha256: String,
    candidate_sha256: String,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ObservationKind {
    Applied,
    Restored,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    schema_version: u8,
    kind: ObservationKind,
    observed_sha256: String,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum State {
    Prepared,
    AppliedObserved,
    RestoredObserved,
}

#[derive(Serialize)]
struct Report {
    schema_version: u8,
    state: State,
    baseline_sha256: String,
    candidate_sha256: String,
    applied_evidence_recorded: bool,
    evidence_source: &'static str,
    automation_supported: bool,
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    let Some((command, args)) = args.split_first() else {
        return Err(usage());
    };
    let report = match (command.to_str(), args) {
        (Some("prepare"), [dir, baseline, candidate]) => {
            let baseline = input_digest(baseline)?;
            let candidate = input_digest(candidate)?;
            if baseline == candidate {
                return Err(invalid("baseline and candidate fingerprints must differ"));
            }
            let dir = Path::new(dir);
            fs::create_dir(dir)?;
            let prepared = Prepared {
                schema_version: SCHEMA,
                baseline_sha256: baseline,
                candidate_sha256: candidate,
            };
            publish(dir, PREPARED, &prepared)?;
            if let Some(parent) = dir.parent() {
                sync_directory(if parent.as_os_str().is_empty() {
                    Path::new(".")
                } else {
                    parent
                })?;
            }
            inspect(dir)?
        }
        (Some("inspect"), [dir]) => inspect(Path::new(dir))?,
        (Some("applied"), [dir, observed]) => append(
            Path::new(dir),
            ObservationKind::Applied,
            input_digest(observed)?,
        )?,
        (Some("restored"), [dir, observed]) => append(
            Path::new(dir),
            ObservationKind::Restored,
            input_digest(observed)?,
        )?,
        _ => return Err(usage()),
    };
    serde_json::to_writer(&mut *out, &report)?;
    writeln!(out)
}

fn usage() -> io::Error {
    invalid(
        "Usage: gameopt journal prepare DIR BASELINE_SHA256 CANDIDATE_SHA256 | \
         journal applied DIR OBSERVED_SHA256 | journal restored DIR OBSERVED_SHA256 | journal inspect DIR",
    )
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn corrupt(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn valid_digest(hex: &str) -> bool {
    hex.len() == 64 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn input_digest(arg: &OsString) -> io::Result<String> {
    arg.to_str()
        .filter(|n| valid_digest(n))
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| invalid("fingerprints must be 64 hexadecimal SHA-256 characters"))
}

fn read_record<T: serde::de::DeserializeOwned>(dir: &Path, name: &str) -> io::Result<Option<T>> {
    let path = dir.join(name);
    match fs::symlink_metadata(&path) {
        Ok(meta) if !meta.is_file() => return Err(corrupt("journal record is not a regular file")),
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take((MAX_RECORD_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err(corrupt("journal record exceeds the size limit"));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

fn inspect(dir: &Path) -> io::Result<Report> {
    if !fs::symlink_metadata(dir)?.is_dir() {
        return Err(invalid("journal must be a real directory"));
    }
    let prepared: Prepared = read_record(dir, PREPARED)?.ok_or_else(|| {
        corrupt("no committed preparation record; do not change emulator settings")
    })?;
    if prepared.schema_version != SCHEMA
        || !valid_digest(&prepared.baseline_sha256)
        || !valid_digest(&prepared.candidate_sha256)
        || prepared
            .baseline_sha256
            .eq_ignore_ascii_case(&prepared.candidate_sha256)
    {
        return Err(corrupt("invalid preparation record"));
    }
    // Read newest first: a concurrent publisher may append between reads, but cannot
    // remove a prior record. Never interpret a later checkpoint without its predecessor.
    let restored = read_record::<Observation>(dir, RESTORED)?;
    let decision = read_record::<Observation>(dir, DECISION)?;
    let (state, applied_evidence_recorded) = match (decision, restored) {
        (None, None) => (State::Prepared, false),
        (Some(checkpoint), tail) => match checkpoint.kind {
            ObservationKind::Applied => {
                check_observation(&checkpoint, &prepared.candidate_sha256)?;
                if let Some(tail) = tail {
                    if !matches!(tail.kind, ObservationKind::Restored) {
                        return Err(corrupt("final journal record is not a restore observation"));
                    }
                    check_observation(&tail, &prepared.baseline_sha256)?;
                    (State::RestoredObserved, true)
                } else {
                    (State::AppliedObserved, true)
                }
            }
            ObservationKind::Restored if tail.is_none() => {
                check_observation(&checkpoint, &prepared.baseline_sha256)?;
                (State::RestoredObserved, false)
            }
            ObservationKind::Restored => {
                return Err(corrupt("journal has duplicate restore records"))
            }
        },
        (None, Some(_)) => return Err(corrupt("final journal record has no predecessor")),
    };
    Ok(Report {
        schema_version: SCHEMA,
        state,
        baseline_sha256: prepared.baseline_sha256,
        candidate_sha256: prepared.candidate_sha256,
        applied_evidence_recorded,
        evidence_source: "operator_supplied_sha256",
        automation_supported: false,
    })
}

fn check_observation(observation: &Observation, expected: &str) -> io::Result<()> {
    if observation.schema_version != SCHEMA
        || !expected.eq_ignore_ascii_case(&observation.observed_sha256)
    {
        return Err(corrupt(
            "published observation does not match the expected fingerprint",
        ));
    }
    Ok(())
}

fn append(dir: &Path, kind: ObservationKind, observed_sha256: String) -> io::Result<Report> {
    let report = inspect(dir)?;
    let (checkpoint, expected) = match (kind, report.state) {
        (ObservationKind::Applied, State::Prepared) => (DECISION, &report.candidate_sha256),
        (ObservationKind::Restored, State::Prepared) => (DECISION, &report.baseline_sha256),
        (ObservationKind::Restored, State::AppliedObserved) => (RESTORED, &report.baseline_sha256),
        _ => {
            return Err(invalid(
                "observation does not follow the committed journal state",
            ))
        }
    };
    if !observed_sha256.eq_ignore_ascii_case(expected) {
        return Err(invalid(
            "fingerprint does not match; journal was not advanced",
        ));
    }
    publish(
        dir,
        checkpoint,
        &Observation {
            schema_version: SCHEMA,
            kind,
            observed_sha256,
        },
    )?;
    inspect(dir)
}

fn publish(dir: &Path, name: &str, data: &impl Serialize) -> io::Result<()> {
    let mut candidate = None;
    for _ in 0..32 {
        let path = dir.join(format!(
            ".stage-{}-{}.tmp",
            std::process::id(),
            TEMP_ID.fetch_add(1, Ordering::Relaxed)
        ));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => {
                candidate = Some((path, file));
                break;
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    let (path, mut file) =
        candidate.ok_or_else(|| io::Error::other("no staging slot available"))?;
    let result = (|| {
        serde_json::to_writer(&mut file, data)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        drop(file);
        // Publish only a completely written record. A concurrent writer cannot
        // replace a checkpoint; both possible second records use the same path.
        fs::hard_link(&path, dir.join(name)).map_err(|e| {
            io::Error::new(
                e.kind(),
                format!("cannot publish {name} on this filesystem (or another writer won): {e}"),
            )
        })?;
        sync_directory(dir)
    })();
    let _ = fs::remove_file(path);
    result
}

#[cfg(unix)]
fn sync_directory(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}

#[cfg(not(unix))]
fn sync_directory(_: &Path) -> io::Result<()> {
    // No portable directory flush here: process interruption is covered, but
    // physical power-loss durability of directory entries is not promised.
    Ok(())
}
