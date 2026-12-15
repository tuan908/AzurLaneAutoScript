//! Bounded, on-demand process observations. Nothing is persisted by this command.

use std::ffi::OsString;
use std::io::{self, Write};

#[cfg(windows)]
mod windows;

pub(crate) const USAGE: &str =
    "Usage: gameopt observe --pid <pid> [--duration <seconds>] [--interval-ms <ms>]";

const MAX_SAMPLES: u64 = 3_600;

struct Options {
    pid: u32,
    duration_ms: u64,
    interval_ms: u64,
}

impl Options {
    fn parse(args: &[OsString]) -> io::Result<Self> {
        let invalid = || io::Error::new(io::ErrorKind::InvalidInput, USAGE);
        let mut pid = None;
        let mut duration = None;
        let mut interval_ms = None;
        let mut pairs = args.chunks_exact(2);
        for pair in &mut pairs {
            let slot = match pair[0].to_str() {
                Some("--pid") => &mut pid,
                Some("--duration") => &mut duration,
                Some("--interval-ms") => &mut interval_ms,
                _ => return Err(invalid()),
            };
            if slot.is_some() {
                return Err(invalid());
            }
            *slot = Some(
                pair[1]
                    .to_str()
                    .and_then(|value| value.parse::<u64>().ok())
                    .ok_or_else(invalid)?,
            );
        }
        if !pairs.remainder().is_empty() {
            return Err(invalid());
        }
        let pid = pid
            .and_then(|value| u32::try_from(value).ok())
            .filter(|value| *value != 0)
            .ok_or_else(invalid)?;
        let duration = duration.unwrap_or(60);
        let interval_ms = interval_ms.unwrap_or(1_000);
        if !(1..=3_600).contains(&duration) || !(100..=60_000).contains(&interval_ms) {
            return Err(invalid());
        }
        let duration_ms = duration * 1_000;
        if duration_ms.div_ceil(interval_ms) > MAX_SAMPLES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Observation must contain at most 3600 samples; shorten the duration or increase the interval",
            ));
        }
        Ok(Self {
            pid,
            duration_ms,
            interval_ms,
        })
    }
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    platform_run(Options::parse(args)?, out)
}

#[cfg(windows)]
use windows::run as platform_run;

#[cfg(not(windows))]
fn platform_run(options: Options, _out: &mut impl Write) -> io::Result<()> {
    let Options {
        pid,
        duration_ms,
        interval_ms,
    } = options;
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        format!("Process observation requires native Windows (PID {pid}, duration {duration_ms}ms, interval {interval_ms}ms)"),
    ))
}
#[cfg(test)]
mod tests {
    use super::*;

    fn invoke(args: &[&str]) -> (io::Result<()>, Vec<u8>) {
        let mut out = Vec::new();
        let result = run(
            &args.iter().map(OsString::from).collect::<Vec<_>>(),
            &mut out,
        );
        (result, out)
    }

    #[test]
    fn argument_errors_are_rejected_before_touching_platform() {
        for args in [
            vec![],
            vec!["--pid"],
            vec!["--pid", "0"],
            vec!["--pid", "4294967296"],
            vec!["--pid", "3", "--pid", "4"],
            vec!["--pid", "3", "--duration", "0"],
            vec!["--pid", "3", "--duration", "3600", "--interval-ms", "999"],
            vec!["--pid", "3", "--interval-ms", "99"],
            vec!["--pid", "3", "--interval-ms", "60001"],
            vec!["--pid", "3", "--apply"],
        ] {
            let (result, out) = invoke(&args);
            assert_eq!(
                result.unwrap_err().kind(),
                io::ErrorKind::InvalidInput,
                "{args:?}"
            );
            assert!(out.is_empty());
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn valid_observation_is_explicitly_unsupported_on_non_windows() {
        let (result, out) = invoke(&["--pid", "3", "--duration", "1"]);
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::Unsupported);
        assert!(out.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn native_process_observation_reports_versioned_measured_values() {
        let pid = std::process::id().to_string();
        let (result, out) = invoke(&["--pid", &pid, "--duration", "1"]);
        result.unwrap();
        let text = String::from_utf8(out).unwrap();
        assert_eq!(text.lines().count(), 1);
        let record: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(record["schema_version"], 1);
        assert_eq!(record["pid"], std::process::id());
        assert!(record["process_created_filetime_100ns"].as_u64().unwrap() > 0);
        assert!(record["private_bytes"].as_u64().unwrap() > 0);
        assert!(record["cpu_total_100ns"].is_u64());
        assert!(record["io_read_bytes"].is_u64());
        assert!(record["io_write_bytes"].is_u64());
        assert_eq!(record["read_only"], true);
        assert_eq!(record["process_exited"], false);
    }
}
