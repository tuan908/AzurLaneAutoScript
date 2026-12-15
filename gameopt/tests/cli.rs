use serde_json::Value;
use std::process::Command;

fn run(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_gameopt"))
        .args(args)
        .output()
        .unwrap()
}

#[test]
fn discover_has_versioned_read_only_contract() {
    let output = run(&["discover", "--json"]);
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["schema_version"], 1);
    assert_eq!(value["read_only"], true);
    assert_eq!(value["host"]["os"], std::env::consts::OS);
    assert!(value["host"]["logical_cpus"].as_u64().unwrap() > 0);
    assert!(value["mumu_process_candidates"].is_array());
    #[cfg(windows)]
    {
        assert_eq!(value["process_scan"], "complete");
        assert!(
            value["host"]["total_physical_memory_bytes"]
                .as_u64()
                .unwrap()
                > 0
        );
    }
    #[cfg(not(windows))]
    {
        assert_eq!(value["process_scan"], "unsupported");
        assert!(value["host"]["total_physical_memory_bytes"].is_null());
        assert_eq!(
            value["mumu_process_candidates"].as_array().unwrap().len(),
            0
        );
    }
}

#[test]
fn unsupported_arguments_exit_nonzero_without_json() {
    let output = run(&["discover", "--apply"]);
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    assert!(!output.stderr.is_empty());
}

#[test]
fn help_describes_supported_command() {
    let output = run(&["--help"]);
    assert!(output.status.success());
    assert!(String::from_utf8(output.stdout)
        .unwrap()
        .contains("discover"));
}

#[cfg(windows)]
#[test]
fn discovers_running_mumu_named_fixture() {
    let dir = std::env::temp_dir().join(format!("gameopt-fixture-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let exe = dir.join("MuMuNxDevice.exe");
    std::fs::copy(env!("CARGO_BIN_EXE_gameopt"), &exe).unwrap();
    let child = Command::new(&exe)
        .args(["discover", "--json"])
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let pid = child.id();
    let output = child.wait_with_output().unwrap();
    std::fs::remove_dir_all(dir).unwrap();

    assert!(output.status.success());
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    let candidates = value["mumu_process_candidates"].as_array().unwrap();
    assert!(candidates
        .iter()
        .any(|candidate| candidate["pid"] == pid && candidate["role"] == "vm"));
}

#[test]
fn turns_observed_process_counters_into_one_trial() {
    let fixture = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/observe.jsonl");
    let output = run(&["bench", "trial", "1", fixture, "12", "0", "10.0"]);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let trial: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(trial["pair"], 1);
    assert_eq!(trial["elapsed_seconds"], 60.0);
    assert_eq!(trial["cpu_seconds"], 6.0);
    assert_eq!(trial["completed"], 12);
    assert_eq!(trial["peak_private_bytes"], 1024);
}

#[test]
fn rejects_a_middle_row_from_a_reused_process_id() {
    let dir = std::env::temp_dir().join(format!("gameopt-trial-test-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let fixture = dir.join("observe.jsonl");
    let mut rows = include_str!("fixtures/observe.jsonl").lines();
    let first = rows.next().unwrap();
    let middle = rows.next().unwrap().replace("100000000,", "100000001,");
    let last = rows.next().unwrap();
    std::fs::write(&fixture, format!("{first}\n{middle}\n{last}\n")).unwrap();
    let output = run(&[
        "bench",
        "trial",
        "1",
        fixture.to_str().unwrap(),
        "12",
        "0",
        "10",
    ]);
    std::fs::remove_dir_all(dir).unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("process identity"));
}

#[test]
fn policy_reuses_benchmark_gates_through_cli() {
    let dir = std::env::temp_dir().join(format!("gameopt-policy-test-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let artifact = |profile: &str, cpu: f64, completed: u32| {
        serde_json::json!({
            "schema_version":1, "profile":profile,
            "setup":{"workload":"fixture","host":"fake","emulator_version":"fake",
                "width":1280,"height":720,"fps":30,"warmup_seconds":60,"trial_seconds":60},
            "trials":(1..=7).map(|pair| serde_json::json!({
                "pair":pair, "elapsed_seconds":60, "cpu_seconds":cpu,
                "completed":completed, "failures":0, "peak_private_bytes":1000, "capture_p95_ms":10
            })).collect::<Vec<_>>(),
        })
    };
    let write = |name: &str, data: Value| {
        std::fs::write(dir.join(name), serde_json::to_vec(&data).unwrap()).unwrap();
    };
    write("baseline.json", artifact("baseline", 10.0, 10));
    write("candidate.json", artifact("candidate", 7.0, 10));
    write("unsafe.json", artifact("unsafe", 1.0, 5));
    write(
        "policy.json",
        serde_json::json!({
            "schema_version":1, "now_ms":1000,
            "health":{"observed_ms":1000,"last_progress_ms":999,
                "consecutive_stall_checks":0,"running":true,"last_recovery_ms":null},
            "baseline":"baseline.json",
            "candidates":[
                {"id":"candidate","artifact":"candidate.json","rollback_attested":true},
                {"id":"unsafe","artifact":"unsafe.json","rollback_attested":true}
            ]
        }),
    );
    let output = run(&[
        "policy",
        "advise",
        dir.join("policy.json").to_str().unwrap(),
    ]);
    std::fs::remove_dir_all(dir).unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let advice: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(advice["dry_run"], true);
    assert_eq!(advice["recovery_owner"], "alasd");
    assert_eq!(advice["candidate_to_review"], "candidate");
}
