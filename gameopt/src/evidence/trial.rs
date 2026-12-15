//! Convert one explicit observation window into a benchmark trial.
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Read, Write},
    path::Path,
};

const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ROWS: usize = 3_600;
const USAGE: &str =
    "Usage: gameopt bench trial PAIR OBSERVATION.jsonl COMPLETED FAILURES CAPTURE_P95_MS";

#[derive(Deserialize)]
struct Observation {
    schema_version: u8,
    read_only: bool,
    pid: u32,
    process_created_filetime_100ns: u64,
    elapsed_ms: u64,
    process_exited: bool,
    cpu_total_100ns: u64,
    private_bytes: Option<u64>,
}

#[derive(Serialize)]
struct Trial {
    pair: u32,
    elapsed_seconds: f64,
    cpu_seconds: f64,
    completed: u32,
    failures: u32,
    peak_private_bytes: u64,
    capture_p95_ms: f64,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn summarize(bytes: &str, trial: &mut Trial) -> io::Result<()> {
    let mut first: Option<Observation> = None;
    let mut last: Option<Observation> = None;
    let mut peak = 0;
    for (index, line) in bytes.lines().enumerate() {
        if index >= MAX_ROWS {
            return Err(invalid("observation exceeds 3600 rows"));
        }
        let row: Observation = serde_json::from_str(line).map_err(io::Error::other)?;
        if row.schema_version != 1
            || !row.read_only
            || row.pid == 0
            || row.process_created_filetime_100ns == 0
            || row.process_exited
            || last.as_ref().or(first.as_ref()).is_some_and(|prev| {
                row.pid != prev.pid
                    || row.process_created_filetime_100ns != prev.process_created_filetime_100ns
                    || row.elapsed_ms <= prev.elapsed_ms
                    || row.cpu_total_100ns < prev.cpu_total_100ns
            })
        {
            return Err(invalid(
                "observation has invalid order, counters, liveness or process identity",
            ));
        }
        peak = peak.max(
            row.private_bytes
                .filter(|&bytes| bytes > 0)
                .ok_or_else(|| invalid("private bytes are unavailable for at least one sample"))?,
        );
        if first.is_none() {
            first = Some(row);
        } else {
            last = Some(row);
        }
    }
    let first = first.ok_or_else(|| invalid("at least two samples are required"))?;
    let last = last.ok_or_else(|| invalid("at least two samples are required"))?;
    if last.pid != first.pid
        || last.process_created_filetime_100ns != first.process_created_filetime_100ns
        || last.elapsed_ms <= first.elapsed_ms
        || last.cpu_total_100ns <= first.cpu_total_100ns
    {
        return Err(invalid(
            "observation does not identify a single active process",
        ));
    }
    trial.elapsed_seconds = (last.elapsed_ms - first.elapsed_ms) as f64 / 1_000.0;
    trial.cpu_seconds = (last.cpu_total_100ns - first.cpu_total_100ns) as f64 / 10_000_000.0;
    trial.peak_private_bytes = peak;
    if trial.capture_p95_ms > trial.elapsed_seconds * 1000.0 {
        return Err(invalid("capture p95 exceeds observation duration"));
    }
    Ok(())
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    let [pair, path, completed, failures, capture] = args else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, USAGE));
    };
    let uint = |value: &OsString| {
        value
            .to_str()
            .and_then(|s| s.parse::<u32>().ok())
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, USAGE))
    };
    let mut trial = Trial {
        pair: uint(pair)?,
        elapsed_seconds: 0.0,
        cpu_seconds: 0.0,
        completed: uint(completed)?,
        failures: uint(failures)?,
        peak_private_bytes: 0,
        capture_p95_ms: capture
            .to_str()
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|x| x.is_finite() && *x > 0.0)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, USAGE))?,
    };
    if trial.pair == 0 || trial.completed == 0 {
        return Err(invalid("pair and completed must be positive"));
    }
    let path = Path::new(path);
    if !std::fs::metadata(path)?.is_file() {
        return Err(invalid("observation must be a regular file"));
    }
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid("observation must be a regular file"));
    }
    let mut data = String::new();
    file.take(MAX_BYTES + 1).read_to_string(&mut data)?;
    if data.len() as u64 > MAX_BYTES {
        return Err(invalid("observation exceeds 2 MiB"));
    }
    summarize(&data, &mut trial)?;
    serde_json::to_writer(&mut *out, &trial).map_err(io::Error::other)?;
    writeln!(out)
}
