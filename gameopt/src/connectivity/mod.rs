//! Opt-in route evidence and WireGuard configuration, without a live route owner.
mod network;
mod tunnel;

pub(crate) use network::run as network;
pub(crate) use tunnel::run as tunnel;
