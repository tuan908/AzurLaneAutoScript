//! Pure observations and advisory decisions; this code cannot restart a worker.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Health {
    pub(super) observed_ms: u64,
    pub(super) last_progress_ms: Option<u64>,
    pub(super) consecutive_stall_checks: u16,
    pub(super) running: Option<bool>,
    pub(super) last_recovery_ms: Option<u64>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum HealthAdvice {
    InsufficientEvidence,
    Healthy,
    NotRunning,
    Observe,
    Cooldown,
    InspectWithAlasd,
}

pub(super) fn health_advice(now: u64, health: Option<&Health>) -> HealthAdvice {
    let Some(h) = health else {
        return HealthAdvice::InsufficientEvidence;
    };
    if h.observed_ms > now
        || now - h.observed_ms > 30_000
        || h.last_progress_ms.is_some_and(|p| p > h.observed_ms)
        || h.last_recovery_ms.is_some_and(|r| r > now)
    {
        return HealthAdvice::InsufficientEvidence;
    }
    match h.running {
        None => return HealthAdvice::InsufficientEvidence,
        Some(false) => return HealthAdvice::NotRunning,
        Some(true) => {}
    }
    let Some(progress) = h.last_progress_ms else {
        return HealthAdvice::InsufficientEvidence;
    };
    if h.observed_ms - progress < 120_000 {
        return HealthAdvice::Healthy;
    }
    if h.consecutive_stall_checks < 3 {
        return HealthAdvice::Observe;
    }
    if h.last_recovery_ms.is_some_and(|r| now - r < 300_000) {
        return HealthAdvice::Cooldown;
    }
    HealthAdvice::InspectWithAlasd
}
