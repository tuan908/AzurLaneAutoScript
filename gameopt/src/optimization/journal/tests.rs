use super::run;
use serde_json::Value;
use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

const BASE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const CANDIDATE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const OTHER: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
static ID: AtomicUsize = AtomicUsize::new(0);

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        loop {
            let path = std::env::temp_dir().join(format!(
                "gameopt-journal-test-{}-{}",
                std::process::id(),
                ID.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => panic!("{e}"),
            }
        }
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn call(dir: &Path, action: &str, data: &[&str]) -> io::Result<Value> {
    let args: Vec<_> = [OsString::from(action), dir.as_os_str().to_owned()]
        .into_iter()
        .chain(data.iter().map(OsString::from))
        .collect();
    let mut out = Vec::new();
    run(&args, &mut out)?;
    Ok(serde_json::from_slice(&out)?)
}

#[test]
fn rejects_invalid_or_mismatched_evidence_without_advancing() {
    let temp = Temp::new();
    let dir = temp.0.join("trial");
    assert!(call(&dir, "prepare", &["bad", CANDIDATE]).is_err());
    assert!(!dir.exists());
    assert_eq!(
        call(&dir, "prepare", &[BASE, CANDIDATE]).unwrap()["state"],
        "prepared"
    );
    assert!(call(&dir, "applied", &[OTHER]).is_err());
    assert_eq!(call(&dir, "inspect", &[]).unwrap()["state"], "prepared");
    assert_eq!(
        call(&dir, "applied", &[CANDIDATE]).unwrap()["state"],
        "applied_observed"
    );
    assert!(call(&dir, "restored", &[CANDIDATE]).is_err());
    assert_eq!(
        call(&dir, "restored", &[BASE]).unwrap()["state"],
        "restored_observed"
    );
    assert!(call(&dir, "applied", &[CANDIDATE]).is_err());
}

#[test]
fn ignores_unpublished_partial_record_and_verifies_manual_restore_after_interrupt() {
    let temp = Temp::new();
    let dir = temp.0.join("trial");
    call(&dir, "prepare", &[BASE, CANDIDATE]).unwrap();
    fs::write(dir.join(".stage-stale.tmp"), b"{partial").unwrap();
    assert_eq!(call(&dir, "inspect", &[]).unwrap()["state"], "prepared");
    let report = call(&dir, "restored", &[BASE]).unwrap();
    assert_eq!(report["state"], "restored_observed");
    assert_eq!(report["applied_evidence_recorded"], false);
    assert_eq!(report["automation_supported"], false);
}

#[test]
fn rejects_corrupt_published_record() {
    let temp = Temp::new();
    let dir = temp.0.join("trial");
    call(&dir, "prepare", &[BASE, CANDIDATE]).unwrap();
    fs::write(dir.join("02-decision.json"), b"{partial").unwrap();
    assert!(call(&dir, "inspect", &[]).is_err());
}

#[test]
fn competing_applies_have_at_most_one_winner() {
    let temp = Temp::new();
    let dir = temp.0.join("trial");
    call(&dir, "prepare", &[BASE, CANDIDATE]).unwrap();
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|s| {
        let threads = (0..2)
            .map(|_| {
                let barrier = &barrier;
                let dir = &dir;
                s.spawn(move || {
                    barrier.wait();
                    call(dir, "applied", &[CANDIDATE]).is_ok()
                })
            })
            .collect::<Vec<_>>();
        assert_eq!(
            threads
                .into_iter()
                .filter_map(|thread| thread.join().unwrap().then_some(()))
                .count(),
            1
        );
    });
    assert_eq!(
        call(&dir, "inspect", &[]).unwrap()["state"],
        "applied_observed"
    );
}
