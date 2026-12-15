use super::{role, Candidate, Report};
use std::{io, mem::size_of};
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_NO_MORE_FILES, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

struct Snapshot(HANDLE);

impl Drop for Snapshot {
    fn drop(&mut self) {
        // SAFETY: Snapshot owns exactly one valid Tool Help snapshot handle.
        unsafe { CloseHandle(self.0) };
    }
}

pub(super) fn populate(mut report: Report) -> Report {
    let mut memory = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: memory is writable and dwLength describes the actual buffer.
    if unsafe { GlobalMemoryStatusEx(&mut memory) } == 0 {
        report.warnings.push(format!(
            "Host memory unavailable: {}",
            io::Error::last_os_error()
        ));
    } else {
        report.host.total_physical_memory_bytes = Some(memory.ullTotalPhys);
        report.host.available_physical_memory_bytes = Some(memory.ullAvailPhys);
    }

    match scan(&mut report.mumu_process_candidates) {
        Ok(()) => report.process_scan = "complete",
        Err(error) => {
            report.process_scan = "incomplete";
            report.warnings.push(format!("MuMu process scan: {error}"));
        }
    }
    report
        .mumu_process_candidates
        .sort_unstable_by_key(|candidate| candidate.pid);
    report
}

fn scan(candidates: &mut Vec<Candidate>) -> io::Result<()> {
    // SAFETY: The process-only snapshot accepts a zero process ID.
    let handle = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = Snapshot(handle);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: snapshot is live and entry is a writable, correctly sized buffer.
    let mut found = unsafe { Process32FirstW(snapshot.0, &mut entry) };
    while found != 0 {
        let name_len = entry
            .szExeFile
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(entry.szExeFile.len());
        // The allowlist contains only ASCII: reject other names without allocating.
        let mut ascii = [0u8; 260];
        if let Some(name) = ascii.get_mut(..name_len) {
            if entry.szExeFile[..name_len].iter().all(|&unit| unit < 128) {
                for (byte, &unit) in name.iter_mut().zip(&entry.szExeFile[..name_len]) {
                    *byte = unit as u8;
                }
                if let Ok(image) = std::str::from_utf8(name) {
                    if let Some(role) = role(image) {
                        candidates.push(Candidate {
                            pid: entry.th32ProcessID,
                            parent_pid: entry.th32ParentProcessID,
                            image: image.into(),
                            role,
                        });
                    }
                }
            }
        }
        // SAFETY: the same valid handle and writable entry are reused.
        found = unsafe { Process32NextW(snapshot.0, &mut entry) };
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
        Ok(())
    } else {
        Err(error)
    }
}
