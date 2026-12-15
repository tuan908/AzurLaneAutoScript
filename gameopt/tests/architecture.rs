//! Guardrails for the ownership and dependency direction described in AGENTS.md.
use std::{fs, path::Path};

fn files_in(root: &Path) -> Vec<std::path::PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(root).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(files_in(&path));
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            files.push(path);
        }
    }
    files
}

#[test]
fn bounded_contexts_depend_only_on_the_evidence_facade() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for owner in ["evidence", "optimization", "connectivity", "recovery"] {
        for path in files_in(&src.join(owner)) {
            let source = fs::read_to_string(&path).unwrap();
            let code = source
                .lines()
                .filter(|line| !line.trim_start().starts_with("//"))
                .collect::<String>()
                .split_whitespace()
                .collect::<String>();
            for target in [
                "cli",
                "evidence",
                "optimization",
                "connectivity",
                "recovery",
            ] {
                if owner != target {
                    if owner == "optimization" && target == "evidence" {
                        for part in code.split("crate::evidence::").skip(1) {
                            assert!(
                                part.starts_with("policy_evidence("),
                                "{path:?}: use the typed evidence facade"
                            );
                        }
                        continue;
                    }
                    assert!(
                        !code.contains(&format!("crate::{target}::")),
                        "{path:?}: {owner} must not depend on {target}"
                    );
                }
            }
            assert!(
                !code.contains("usecrate::{"),
                "{path:?}: use explicit context imports so dependencies stay auditable"
            );
        }
    }
}

#[test]
fn decision_domains_do_not_import_io_or_adapters() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for path in [
        "evidence/experiments/domain.rs",
        "optimization/policy/domain.rs",
    ] {
        let source = fs::read_to_string(src.join(path)).unwrap();
        // The two pure modules currently need only the prelude and serde derives.
        for dependency in [
            "std::",
            "crate::",
            "super::",
            "windows_sys",
            "serde_json",
            "unsafe ",
        ] {
            assert!(!source.contains(dependency), "{path}: {dependency}");
        }
    }
}

#[test]
fn advice_cannot_reach_tuning_or_recovery() {
    let source = include_str!("../src/optimization/policy/mod.rs");
    for actuator in [
        "super::schedule",
        "super::tuning",
        "super::journal",
        "crate::recovery",
        "use super::{",
    ] {
        assert!(!source.contains(actuator), "{actuator}");
    }
}
