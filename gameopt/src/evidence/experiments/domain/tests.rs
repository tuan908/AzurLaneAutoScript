use super::*;

fn artifact(profile: &str, cpu: f64) -> Artifact {
    Artifact {
        schema_version: 1,
        setup: Setup {
            workload: "alas-task".into(),
            host: "same-host".into(),
            emulator_version: "test".into(),
            width: 1280,
            height: 720,
            fps: 30,
            warmup_seconds: 10,
            trial_seconds: 60,
        },
        profile: profile.into(),
        trials: (1..=7)
            .map(|pair| Trial {
                pair,
                elapsed_seconds: 60.0,
                cpu_seconds: cpu,
                completed: 100,
                failures: 0,
                peak_private_bytes: 10_000,
                capture_p95_ms: 80.0,
            })
            .collect(),
    }
}

#[test]
fn paired_comparison_preserves_scope_and_sorts_pair_ids() {
    let mut candidate = artifact("candidate", 70.0);
    candidate.trials.reverse();
    let r = evaluate(artifact("baseline", 100.0), candidate, None).unwrap();
    assert_eq!(r.decision, "promising_in_supplied_trials");
    assert_eq!(r.policy_evidence.paired_trials, 7);
}

#[test]
fn policy_verdict_binds_candidate_profile() {
    let evidence = evaluate(
        artifact("baseline", 100.0),
        artifact("candidate", 70.0),
        Some("candidate"),
    )
    .unwrap()
    .policy_evidence;
    assert!(evidence.eligible);
    assert_eq!(evidence.paired_trials, 7);
    assert_eq!(evidence.additional_failures, 0);
    assert_eq!(evidence.throughput_change_bps, 0);
    assert_eq!(evidence.cpu_seconds_per_task_reduction_bps, 3000);
    assert!(evaluate(
        artifact("baseline", 100.0),
        artifact("candidate", 70.0),
        Some("unrelated"),
    )
    .is_err());
}

#[test]
fn one_failed_pair_blocks_cpu_gain() {
    let mut candidate = artifact("candidate", 20.0);
    candidate.trials[0].failures = 1;
    let r = evaluate(artifact("baseline", 100.0), candidate, None).unwrap();
    assert_eq!(r.decision, "do_not_recommend");
    assert_eq!(r.blocked_by[0], "increased_paired_failures");
}

#[test]
fn setup_mismatch_and_duplicate_pair_are_invalid() {
    let mut candidate = artifact("candidate", 20.0);
    candidate.setup.fps = 60;
    assert!(evaluate(artifact("baseline", 100.0), candidate, None).is_err());

    let mut candidate = artifact("candidate", 20.0);
    candidate.trials[0].pair = 2;
    assert!(evaluate(artifact("baseline", 100.0), candidate, None).is_err());
}
