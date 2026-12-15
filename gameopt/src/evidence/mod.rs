//! Facts about a host, observed workload and operator-supplied experiments.
mod capabilities;
mod discovery;
mod experiments;
mod mumu;
mod telemetry;
mod trial;

pub(crate) use capabilities::run as capabilities;
pub(crate) use discovery::run as discover;
pub(crate) use experiments::{policy_evidence, run as benchmark};
pub(crate) use mumu::run as mumu;
pub(crate) use telemetry::run as observe;
pub(crate) use trial::run as trial;
