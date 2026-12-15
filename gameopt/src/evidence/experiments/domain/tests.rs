use super::*;

fn artifact(profile: &str, cpu: f64) -> Artifact {
    Artifact {
        schema_version: 1,
        treatment: None,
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

fn artifact_json(profile: &str, cpu: f64) -> serde_json::Value {
    serde_json::json!({
        "schema_version": 1, "profile": profile,
        "setup": {
            "workload": "alas-task", "host": "same-host", "emulator_version": "test",
            "width": 1280, "height": 720, "fps": 60, "warmup_seconds": 10, "trial_seconds": 60
        },
        "trials": (1..=7).map(|pair| serde_json::json!({
            "pair": pair, "elapsed_seconds": 60, "cpu_seconds": cpu, "completed": 100,
            "failures": 0, "peak_private_bytes": 10_000, "capture_p95_ms": 80.0
        })).collect::<Vec<_>>()
    })
}

fn treatment_arms(kind: &str) -> (serde_json::Value, serde_json::Value) {
    let mut b = artifact_json("baseline", 100.0);
    let mut c = artifact_json("candidate", 70.0);
    for arm in [&mut b, &mut c] {
        arm["schema_version"] = 2.into();
        arm["treatment"] = kind.into();
    }
    (b, c)
}

fn evaluate_json(b: serde_json::Value, c: serde_json::Value) -> Result<Comparison, String> {
    evaluate(
        serde_json::from_value(b).map_err(|e| e.to_string())?,
        serde_json::from_value(c).map_err(|e| e.to_string())?,
        Some("candidate"),
    )
}

#[test]
fn one_declared_display_treatment_can_be_evaluated() {
    let (b, mut c) = treatment_arms("frame_rate");
    c["setup"]["fps"] = 30.into();
    let report = evaluate_json(b, c).unwrap();
    assert!(report.policy_evidence.eligible);
    assert_eq!(
        serde_json::to_value(report.treatment).unwrap(),
        serde_json::json!({
            "kind": "frame_rate", "baseline": {"fps": 60}, "candidate": {"fps": 30}
        })
    );

    let (b, mut c) = treatment_arms("display_resolution");
    c["setup"]["width"] = 1024.into();
    c["setup"]["height"] = 576.into();
    let report = evaluate_json(b, c).unwrap();
    assert!(report.policy_evidence.eligible);
    assert_eq!(
        serde_json::to_value(report.treatment).unwrap(),
        serde_json::json!({
            "kind": "display_resolution", "baseline": {"width": 1280, "height": 720},
            "candidate": {"width": 1024, "height": 576}
        })
    );
}

#[test]
fn rejects_noop_mixed_mismatched_and_confounding_treatments() {
    let (b, c) = treatment_arms("frame_rate");
    assert!(evaluate_json(b.clone(), c.clone()).is_err());
    let mut c = c;
    c["setup"]["fps"] = 30.into();
    for (field, value) in [
        ("width", 640.into()),
        ("height", 480.into()),
        ("workload", "other".into()),
        ("host", "other".into()),
        ("emulator_version", "other".into()),
        ("warmup_seconds", 11.into()),
        ("trial_seconds", 61.into()),
    ] {
        let mut drift = c.clone();
        drift["setup"][field] = value;
        assert!(evaluate_json(b.clone(), drift).is_err(), "{field}");
    }
    assert!(evaluate_json(artifact_json("baseline", 100.0), c.clone()).is_err());
    for label in ["display_resolution", "arbitrary_setting"] {
        let mut changed = c.clone();
        changed["treatment"] = label.into();
        assert!(evaluate_json(b.clone(), changed).is_err());
    }
    c.as_object_mut().unwrap().remove("treatment");
    assert!(evaluate_json(b, c).is_err());
}

#[test]
fn v1_never_accepts_a_treatment() {
    let mut b = artifact_json("baseline", 100.0);
    let c = artifact_json("candidate", 70.0);
    assert!(evaluate_json(b.clone(), c.clone())
        .unwrap()
        .treatment
        .is_none());
    b["treatment"] = "frame_rate".into();
    assert!(evaluate_json(b.clone(), c.clone()).is_err());
    b["treatment"] = serde_json::Value::Null;
    assert!(evaluate_json(b, c).is_err());
}
