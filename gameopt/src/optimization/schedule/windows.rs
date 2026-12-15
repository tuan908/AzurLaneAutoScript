use super::{invalid, Group, Priority, Request};
use serde::Serialize;
use std::{
    ffi::OsString,
    io::{self, Write},
    os::windows::ffi::OsStringExt,
    path::Path,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, HANDLE, WAIT_FAILED, WAIT_TIMEOUT},
    System::Threading::{
        GetPriorityClass, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
        SetPriorityClass, WaitForSingleObject, BELOW_NORMAL_PRIORITY_CLASS, IDLE_PRIORITY_CLASS,
        NORMAL_PRIORITY_CLASS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION,
        PROCESS_SYNCHRONIZE,
    },
};

struct Process(HANDLE);

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: this wrapper owns the live handle exactly once.
        unsafe { CloseHandle(self.0) };
    }
}

#[derive(Serialize)]
struct Receipt {
    schema_version: u8,
    operation: &'static str,
    pid: u32,
    created_100ns: u64,
    original_priority: Priority,
    current_priority: Priority,
    applied: bool,
}

impl Process {
    fn open(pid: u32, write_access: bool) -> io::Result<Self> {
        let access = PROCESS_QUERY_LIMITED_INFORMATION
            | PROCESS_SYNCHRONIZE
            | if write_access {
                PROCESS_SET_INFORMATION
            } else {
                0
            };
        // SAFETY: the access flags and PID are values; a null return is handled.
        let handle = unsafe { OpenProcess(access, 0, pid) };
        if handle.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(handle))
        }
    }

    fn image_path(&self) -> io::Result<OsString> {
        let mut path = vec![0u16; 32_768];
        let mut size = path.len() as u32;
        // SAFETY: path provides size writable UTF-16 units, size is writable, process is live.
        if unsafe { QueryFullProcessImageNameW(self.0, 0, path.as_mut_ptr(), &mut size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(OsString::from_wide(&path[..size as usize]))
    }

    fn created(&self) -> io::Result<u64> {
        let mut creation = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        // SAFETY: process has query rights and the four output values are writable and distinct.
        if unsafe { GetProcessTimes(self.0, &mut creation, &mut exit, &mut kernel, &mut user) } == 0
        {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: process has synchronization access; zero timeout never blocks.
        match unsafe { WaitForSingleObject(self.0, 0) } {
            WAIT_TIMEOUT => {}
            WAIT_FAILED => return Err(io::Error::last_os_error()),
            _ => return Err(invalid("MuMu VM process has already exited")),
        }
        Ok((u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime))
    }

    fn priority(&self) -> io::Result<Priority> {
        // SAFETY: valid process handle with query rights.
        match unsafe { GetPriorityClass(self.0) } {
            IDLE_PRIORITY_CLASS => Ok(Priority::Idle),
            BELOW_NORMAL_PRIORITY_CLASS => Ok(Priority::BelowNormal),
            NORMAL_PRIORITY_CLASS => Ok(Priority::Normal),
            0 => Err(io::Error::last_os_error()),
            _ => Err(invalid(
                "current priority class is outside GameOpt's supported reversible set",
            )),
        }
    }

    fn set_priority(&self, target: Priority) -> io::Result<()> {
        let platform = match target {
            Priority::Idle => IDLE_PRIORITY_CLASS,
            Priority::BelowNormal => BELOW_NORMAL_PRIORITY_CLASS,
            Priority::Normal => NORMAL_PRIORITY_CLASS,
        };
        // SAFETY: this caller opens with PROCESS_SET_INFORMATION and validated platform value.
        if unsafe { SetPriorityClass(self.0, platform) } == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

fn verify_image(process: &Process, expected: &Path) -> io::Result<()> {
    if !expected.is_absolute() {
        return Err(invalid(
            "an absolute expected Windows image path is required",
        ));
    }
    let image = process.image_path()?;
    // Demand the exact OS-returned path, without lossy case/path canonicalization.
    if image != expected.as_os_str() || !super::known_image(Path::new(&image)) {
        return Err(invalid(
            "actual process image does not match the expected MuMu path exactly",
        ));
    }
    Ok(())
}

pub(super) fn execute(request: Request<'_>, out: &mut impl Write) -> io::Result<()> {
    let process = Process::open(request.pid, request.change.is_some())?;
    verify_image(&process, request.image)?;
    let created_100ns = process.created()?;
    let previous = process.priority()?;
    let (operation, current, applied) = if let Some(change) = request.change {
        if change.created_100ns != created_100ns {
            return Err(invalid("MuMu VM process identity changed; inspect again"));
        }
        if change.current != previous {
            return Err(invalid(
                "current priority differed from expectation; no change made",
            ));
        }
        process.set_priority(change.target)?;
        if process.priority().ok() != Some(change.target) {
            return Err(io::Error::other(
                "priority change was submitted but could not be verified; inspect before further action",
            ));
        }
        (change.action, change.target, true)
    } else {
        ("inspect", previous, false)
    };
    serde_json::to_writer(
        &mut *out,
        &Receipt {
            schema_version: 1,
            operation,
            pid: request.pid,
            created_100ns,
            original_priority: previous,
            current_priority: current,
            applied,
        },
    )
    .map_err(io::Error::other)?;
    writeln!(out)
}

#[derive(Serialize)]
struct GroupRow {
    pid: u32,
    created_100ns: u64,
    original_priority: Priority,
    target_priority: Priority,
    status: &'static str,
    apply_error: Option<String>,
    restore_error: Option<String>,
}

fn expect_process(process: &Process, created: u64, expected: Priority) -> io::Result<()> {
    if process.created()? != created {
        return Err(invalid("process identity changed"));
    }
    if process.priority()? != expected {
        return Err(invalid("process priority changed"));
    }
    Ok(())
}

fn write_group(
    rows: &[GroupRow],
    operation: &str,
    complete: bool,
    out: &mut impl Write,
) -> io::Result<()> {
    serde_json::to_writer(
        &mut *out,
        &serde_json::json!({
            "schema_version": 1,
            "operation": operation,
            "complete": complete,
            "atomic": false,
            "entries": rows
        }),
    )
    .map_err(io::Error::other)?;
    writeln!(out)?;
    out.flush()
}

pub(super) fn group(group: Group, apply: bool, out: &mut impl Write) -> io::Result<()> {
    let mut rows = Vec::with_capacity(group.entries.len());
    let mut handles = Vec::with_capacity(group.entries.len());
    for e in &group.entries {
        let process = Process::open(e.pid, apply)
            .and_then(|p| {
                verify_image(&p, &e.image)?;
                expect_process(&p, e.created_100ns, e.current)?;
                Ok(p)
            })
            .map_err(|err| {
                io::Error::other(format!(
                    "group preflight rejected PID {}: {err}; no changes made",
                    e.pid
                ))
            })?;
        handles.push(process);
        rows.push(GroupRow {
            pid: e.pid,
            created_100ns: e.created_100ns,
            original_priority: e.current,
            target_priority: e.target,
            status: "preflight_verified",
            apply_error: None,
            restore_error: None,
        });
    }
    if !apply {
        return write_group(&rows, "group-plan", true, out);
    }

    for i in 0..handles.len() {
        let e = &group.entries[i];
        let process = &handles[i];
        let submitted = expect_process(process, e.created_100ns, e.current)
            .and_then(|()| process.set_priority(e.target));
        let changed = submitted.is_ok();
        let result = submitted.and_then(|()| expect_process(process, e.created_100ns, e.target));
        if let Err(error) = result {
            rows[i].status = if changed {
                "verification_failed"
            } else {
                "apply_failed"
            };
            rows[i].apply_error = Some(error.to_string());
            for j in (0..i + usize::from(changed)).rev() {
                let e = &group.entries[j];
                let process = &handles[j];
                let restore = expect_process(process, e.created_100ns, e.target)
                    .and_then(|()| process.set_priority(e.current))
                    .and_then(|()| expect_process(process, e.created_100ns, e.current));
                match restore {
                    Ok(()) => rows[j].status = "restored_verified",
                    Err(error) => {
                        rows[j].status = "manual_inspection_required";
                        rows[j].restore_error = Some(error.to_string());
                    }
                }
            }
            for row in &mut rows[i + 1..] {
                row.status = "not_attempted";
            }
            write_group(&rows, "group-apply", false, out)?;
            return Err(io::Error::other(
                "group apply incomplete; review the per-process receipt",
            ));
        }
        rows[i].status = "applied_verified";
    }
    write_group(&rows, "group-apply", true, out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        process::{Child, Command, Stdio},
        time::Duration,
    };

    struct Fixture {
        child: Child,
        dir: PathBuf,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    #[ignore = "spawned only by the priority actuation fixture"]
    fn priority_fixture_child() {
        std::thread::sleep(Duration::from_secs(15));
    }

    #[test]
    fn applies_and_restores_priority_on_a_disposable_matching_image() {
        let dir = std::env::temp_dir().join(format!("gameopt-priority-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("MuMuNxDevice.exe");
        fs::copy(std::env::current_exe().unwrap(), &path).unwrap();
        let fixture = Fixture {
            child: Command::new(&path)
                .args([
                    "--ignored",
                    "--exact",
                    "optimization::schedule::windows::tests::priority_fixture_child",
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
            dir,
        };
        let pid = fixture.child.id();
        let stable = Process::open(pid, false).unwrap();
        let image = stable.image_path().unwrap();
        let created = stable.created().unwrap();
        let original = stable.priority().unwrap();
        let target = if original == Priority::BelowNormal {
            Priority::Normal
        } else {
            Priority::BelowNormal
        };
        let apply = |action, current, target| {
            execute(
                Request {
                    pid,
                    image: Path::new(&image),
                    change: Some(super::super::Change {
                        action,
                        created_100ns: created,
                        current,
                        target,
                    }),
                },
                &mut Vec::new(),
            )
            .unwrap();
            assert_eq!(stable.priority().unwrap(), target);
        };
        apply("apply", original, target);
        apply("restore", target, original);
    }
}
