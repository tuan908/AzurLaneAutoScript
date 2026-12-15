use super::Options;
use serde::Serialize;
use std::io::{self, Write};
use std::mem::size_of;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use windows_sys::Win32::Foundation::{
    CloseHandle, FILETIME, HANDLE, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::ProcessStatus::{
    K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows_sys::Win32::System::Threading::{
    GetProcessIoCounters, GetProcessTimes, OpenProcess, WaitForSingleObject, IO_COUNTERS,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
};

struct Process(HANDLE);

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: this type owns a non-null handle returned by OpenProcess.
        unsafe { CloseHandle(self.0) };
    }
}

#[derive(Serialize)]
struct Sample {
    schema_version: u8,
    read_only: bool,
    pid: u32,
    process_created_filetime_100ns: u64,
    observed_unix_ms: Option<u64>,
    elapsed_ms: u64,
    process_exited: bool,
    cpu_total_100ns: u64,
    private_bytes: Option<u64>,
    working_set_bytes: Option<u64>,
    memory_error_code: Option<i32>,
    io_read_bytes: Option<u64>,
    io_write_bytes: Option<u64>,
    io_error_code: Option<i32>,
}

fn filetime(value: FILETIME) -> u64 {
    (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime)
}

impl Process {
    fn read(&self, pid: u32, elapsed_ms: u64) -> io::Result<Sample> {
        let observed_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()
            .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok());

        // SAFETY: this is a zero-timeout wait using a live process handle with
        // PROCESS_SYNCHRONIZE. GetProcessTimes' exit time is undefined before exit.
        let process_exited = match unsafe { WaitForSingleObject(self.0, 0) } {
            WAIT_OBJECT_0 => true,
            WAIT_TIMEOUT => false,
            WAIT_FAILED => return Err(io::Error::last_os_error()),
            _ => return Err(io::Error::other("Unexpected process wait status")),
        };
        let [mut creation, mut exit, mut kernel, mut user] = [FILETIME::default(); 4];
        // SAFETY: handle is live; every output points to a separate writable FILETIME.
        if unsafe { GetProcessTimes(self.0, &mut creation, &mut exit, &mut kernel, &mut user) } == 0
        {
            return Err(io::Error::last_os_error());
        }

        let mut sample = Sample {
            schema_version: 1,
            read_only: true,
            pid,
            process_created_filetime_100ns: filetime(creation),
            observed_unix_ms,
            elapsed_ms,
            process_exited,
            cpu_total_100ns: filetime(kernel).saturating_add(filetime(user)),
            private_bytes: None,
            working_set_bytes: None,
            memory_error_code: None,
            io_read_bytes: None,
            io_write_bytes: None,
            io_error_code: None,
        };
        if !sample.process_exited {
            let size = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            let mut memory = PROCESS_MEMORY_COUNTERS_EX {
                cb: size,
                ..Default::default()
            };
            // SAFETY: the EX record has the documented common prefix with the basic
            // structure. The API uses the size of the EX buffer to fill the extra fields.
            if unsafe {
                K32GetProcessMemoryInfo(
                    self.0,
                    (&mut memory as *mut PROCESS_MEMORY_COUNTERS_EX)
                        .cast::<PROCESS_MEMORY_COUNTERS>(),
                    size,
                )
            } == 0
            {
                sample.memory_error_code = io::Error::last_os_error().raw_os_error();
            } else {
                sample.private_bytes = Some(memory.PrivateUsage as u64);
                sample.working_set_bytes = Some(memory.WorkingSetSize as u64);
            }
        }

        let mut counters = IO_COUNTERS::default();
        // SAFETY: handle is live and counters is writable for the full IO_COUNTERS size.
        if unsafe { GetProcessIoCounters(self.0, &mut counters) } == 0 {
            sample.io_error_code = io::Error::last_os_error().raw_os_error();
        } else {
            sample.io_read_bytes = Some(counters.ReadTransferCount);
            sample.io_write_bytes = Some(counters.WriteTransferCount);
        }

        Ok(sample)
    }
}

pub(super) fn run(options: Options, out: &mut impl Write) -> io::Result<()> {
    // SAFETY: use only query and wait rights on a non-inheritable handle.
    let handle = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            options.pid,
        )
    };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // Never reopen by PID: the same handle continues to refer to the original process.
    let process = Process(handle);
    let start = Instant::now();
    let finish = Duration::from_millis(options.duration_ms);
    loop {
        let now = start.elapsed();
        if now >= finish {
            return Ok(());
        }
        // start.elapsed() is checked against the bounded duration directly above.
        let sample = process.read(options.pid, now.as_millis() as u64)?;
        serde_json::to_writer(&mut *out, &sample).map_err(io::Error::other)?;
        writeln!(out)?;
        out.flush()?;
        if sample.process_exited {
            return Ok(());
        }

        // Skip missed intervals instead of bursting or accumulating sample drift.
        let elapsed_ms = start.elapsed().as_millis();
        let interval_ms = u128::from(options.interval_ms);
        let next_ms = (elapsed_ms / interval_ms + 1) * interval_ms;
        let wake_ms = next_ms.min(u128::from(options.duration_ms)) as u64;
        std::thread::sleep(Duration::from_millis(wake_ms).saturating_sub(start.elapsed()));
    }
}
