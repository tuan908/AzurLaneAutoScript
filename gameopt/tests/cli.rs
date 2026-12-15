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
