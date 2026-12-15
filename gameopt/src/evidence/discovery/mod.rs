use serde::Serialize;
use std::io::{self, Write};

#[cfg(windows)]
mod windows;

#[derive(Serialize)]
struct Report {
    schema_version: u8,
    read_only: bool,
    host: Host,
    process_scan: &'static str,
    mumu_process_candidates: Vec<Candidate>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
struct Host {
    os: &'static str,
    arch: &'static str,
    logical_cpus: Option<usize>,
    total_physical_memory_bytes: Option<u64>,
    available_physical_memory_bytes: Option<u64>,
}

#[derive(Serialize)]
struct Candidate {
    pid: u32,
    parent_pid: u32,
    image: String,
    role: &'static str,
}

#[cfg(any(windows, test))]
fn role(image: &str) -> Option<&'static str> {
    [
        ("MuMuPlayer.exe", "player"),
        ("MuMuNxMain.exe", "player"),
        ("MuMuNxDevice.exe", "vm"),
        ("MuMuVMMHeadless.exe", "vm"),
        ("MuMuVMMSVC.exe", "service"),
    ]
    .into_iter()
    .find_map(|(name, role)| image.eq_ignore_ascii_case(name).then_some(role))
}

fn collect() -> Report {
    let report = Report {
        schema_version: 1,
        read_only: true,
        host: Host {
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
            logical_cpus: std::thread::available_parallelism().ok().map(|n| n.get()),
            total_physical_memory_bytes: None,
            available_physical_memory_bytes: None,
        },
        process_scan: "unsupported",
        mumu_process_candidates: Vec::new(),
        warnings: Vec::new(),
    };
    #[cfg(windows)]
    let report = windows::populate(report);
    report
}

pub(crate) fn run(json: bool, out: &mut impl Write) -> io::Result<()> {
    let report = collect();
    if json {
        serde_json::to_writer(&mut *out, &report).map_err(io::Error::other)?;
        writeln!(out)
    } else {
        report.write_text(out)
    }
}

impl Report {
    fn write_text(&self, out: &mut impl Write) -> io::Result<()> {
        writeln!(
            out,
            "GameOpt discovery (read-only) on {} / {}",
            self.host.os, self.host.arch
        )?;
        if let Some(cpus) = self.host.logical_cpus {
            writeln!(out, "Logical CPUs available to GameOpt: {cpus}")?;
        }
        if let (Some(total), Some(available)) = (
            self.host.total_physical_memory_bytes,
            self.host.available_physical_memory_bytes,
        ) {
            writeln!(
                out,
                "Physical memory: {available} of {total} bytes available"
            )?;
        }
        writeln!(
            out,
            "MuMu process scan: {} ({} candidates)",
            self.process_scan,
            self.mumu_process_candidates.len()
        )?;
        for candidate in &self.mumu_process_candidates {
            writeln!(
                out,
                "  {} {} pid={} ppid={}",
                candidate.role, candidate.image, candidate.pid, candidate.parent_pid
            )?;
        }
        for warning in &self.warnings {
            writeln!(out, "Warning: {warning}")?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::role;

    #[test]
    fn candidate_matching_is_exact_and_case_insensitive() {
        assert_eq!(role("MUMUNXDEVICE.EXE"), Some("vm"));
        assert_eq!(role("MuMuNxMain.exe"), Some("player"));
        assert_eq!(role("MuMuVMMHeadless.exe"), Some("vm"));
        assert_eq!(role("MuMuPlayer.exe.old"), None);
        assert_eq!(role("other.exe"), None);
    }
}
