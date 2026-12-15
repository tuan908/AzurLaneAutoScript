//! Bounded TCP handshake evidence. No routing changes or application payloads.
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Read, Write},
    net::{IpAddr, SocketAddr, TcpStream},
    path::Path,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const USAGE: &str = "network probe direct|relay IP:PORT [SAMPLES [TIMEOUT_MS]] | network compare DIRECT.json RELAY.json ... (3–8 pairs)";
const MAX_SAMPLES: usize = 60;
const MIN_COMPARE_SAMPLES: usize = 20;
const MAX_ARTIFACT_BYTES: u64 = 32 * 1024;
const INTERVAL_MS: u64 = 100;
// Pairs taken further apart are too vulnerable to changes in background load.
const MAX_PAIR_GAP_MS: u64 = 5 * 60 * 1000;
const METRIC: &str = "tcp_connect";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Route {
    Direct,
    Relay,
}

#[derive(Deserialize, Serialize)]
struct Evidence {
    schema_version: u8,
    metric: String,
    route: Route,
    endpoint: SocketAddr,
    timeout_ms: u64,
    interval_ms: u64,
    started_at_unix_ms: u64,
    ended_at_unix_ms: u64,
    successes: usize,
    failures: usize,
    // null is a failed connect, not a timed-out latency or estimated packet loss.
    samples_us: Vec<Option<u64>>,
}

#[derive(Serialize)]
struct Summary {
    successes: usize,
    failures: usize,
    p50_us: Option<u64>,
    p95_us: Option<u64>,
    adjacent_variation_p95_us: Option<u64>,
}

#[derive(Serialize)]
struct Pair {
    first: Route,
    direct: Summary,
    relay: Summary,
    gate: &'static str,
}

#[derive(Serialize)]
struct Decision {
    schema_version: u8,
    metric: &'static str,
    recommendation: &'static str,
    applied: bool,
    pairs: Vec<Pair>,
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    match args.split_first() {
        Some((command, args)) if command == "probe" => emit(out, &probe(args)?),
        Some((command, args)) if command == "compare" => emit(out, &compare(args)?),
        _ => Err(invalid(USAGE)),
    }
}

fn emit(out: &mut impl Write, value: &impl Serialize) -> io::Result<()> {
    serde_json::to_writer(&mut *out, value).map_err(io::Error::other)?;
    writeln!(out)
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}

fn probe(args: &[OsString]) -> io::Result<Evidence> {
    if !(2..=4).contains(&args.len()) {
        return Err(invalid(USAGE));
    }
    let route = match args[0].to_str() {
        Some("direct") => Route::Direct,
        Some("relay") => Route::Relay,
        _ => return Err(invalid("route label must be direct or relay")),
    };
    let endpoint = args[1]
        .to_str()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| invalid("explicit literal IPv4:port or [IPv6]:port required; no DNS"))?;
    validate_endpoint(endpoint)?;
    let count = number(args.get(2), 30, 1, MAX_SAMPLES, "samples")?;
    let timeout_ms = number(args.get(3), 500, 100, 1000, "timeout_ms")? as u64;
    let timeout = Duration::from_millis(timeout_ms);
    let interval = Duration::from_millis(INTERVAL_MS);
    let mut samples_us = Vec::with_capacity(count);
    let started_at_unix_ms = unix_ms()?;

    for sample in 0..count {
        if sample != 0 {
            thread::sleep(interval);
        }
        let start = Instant::now();
        // One connect to the caller's endpoint; no application writes or reads.
        let elapsed = TcpStream::connect_timeout(&endpoint, timeout)
            .map(|_| micros(start.elapsed()))
            .ok();
        samples_us.push(elapsed);
    }

    let successes = samples_us.iter().flatten().count();
    let ended_at_unix_ms = unix_ms()?;
    if ended_at_unix_ms < started_at_unix_ms {
        return Err(io::Error::other(
            "system clock moved backwards during probe",
        ));
    }
    Ok(Evidence {
        schema_version: 1,
        metric: METRIC.into(),
        route,
        endpoint,
        timeout_ms,
        interval_ms: INTERVAL_MS,
        started_at_unix_ms,
        ended_at_unix_ms,
        successes,
        failures: count - successes,
        samples_us,
    })
}

fn number(
    arg: Option<&OsString>,
    default: usize,
    min: usize,
    max: usize,
    description: &str,
) -> io::Result<usize> {
    match arg {
        None => Ok(default),
        Some(arg) => arg
            .to_str()
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|value| (min..=max).contains(value))
            .ok_or_else(|| invalid(format!("{description} must be between {min} and {max}"))),
    }
}

fn validate_endpoint(endpoint: SocketAddr) -> io::Result<()> {
    let ip = endpoint.ip().to_canonical();
    if endpoint.port() == 0
        || ip.is_unspecified()
        || ip.is_multicast()
        || matches!(ip, IpAddr::V4(v4) if v4.is_broadcast())
    {
        return Err(invalid(
            "an explicit unicast destination and nonzero port are required",
        ));
    }
    Ok(())
}

fn micros(duration: Duration) -> u64 {
    duration.as_micros().try_into().unwrap_or(u64::MAX)
}

fn unix_ms() -> io::Result<u64> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?;
    duration.as_millis().try_into().map_err(io::Error::other)
}

fn read_evidence(path: &Path, route: Route) -> io::Result<Evidence> {
    if !path.symlink_metadata()?.is_file() {
        return Err(invalid("network evidence must be a regular file"));
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_ARTIFACT_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_ARTIFACT_BYTES {
        return Err(invalid("network evidence exceeds 32 KiB"));
    }
    let value: Evidence = serde_json::from_slice(&bytes)
        .map_err(|err| invalid(format!("invalid network evidence: {err}")))?;
    let len = value.samples_us.len();
    let elapsed = value
        .ended_at_unix_ms
        .checked_sub(value.started_at_unix_ms)
        .unwrap_or_default();
    if value.schema_version != 1
        || value.metric != METRIC
        || value.route != route
        || !(MIN_COMPARE_SAMPLES..=MAX_SAMPLES).contains(&len)
        || !(100..=1000).contains(&value.timeout_ms)
        || value.interval_ms != INTERVAL_MS
        || value.started_at_unix_ms == 0
        || elapsed < (len as u64 - 1) * INTERVAL_MS
        || value.successes != value.samples_us.iter().flatten().count()
        || value.failures != len - value.successes
        || value
            .samples_us
            .iter()
            .flatten()
            .any(|us| *us / 1000 > elapsed)
    {
        return Err(invalid(
            "network evidence has an invalid version, route, sample count, timing or failure count",
        ));
    }
    validate_endpoint(value.endpoint)?;
    Ok(value)
}

fn compare(args: &[OsString]) -> io::Result<Decision> {
    if !(6..=16).contains(&args.len()) || args.len() % 2 != 0 {
        return Err(invalid(USAGE));
    }
    let mut pairs = Vec::with_capacity(args.len() / 2);
    let mut settings = None;
    let mut previous_pair_end = None;
    let mut direct_first = 0;
    for pair in args.chunks_exact(2) {
        let direct = read_evidence(Path::new(&pair[0]), Route::Direct)?;
        let relay = read_evidence(Path::new(&pair[1]), Route::Relay)?;
        let key = |record: &Evidence| (record.endpoint, record.timeout_ms, record.samples_us.len());
        let expected = settings.get_or_insert_with(|| key(&direct));
        if key(&direct) != *expected || key(&relay) != *expected {
            return Err(invalid(
                "all reports must have the same endpoint, timeout and sample count",
            ));
        }
        let (first, second) = if direct.started_at_unix_ms <= relay.started_at_unix_ms {
            direct_first += 1;
            (&direct, &relay)
        } else {
            (&relay, &direct)
        };
        let gap = second
            .started_at_unix_ms
            .checked_sub(first.ended_at_unix_ms);
        if gap.is_none_or(|gap| gap > MAX_PAIR_GAP_MS)
            || previous_pair_end.is_some_and(|end| first.started_at_unix_ms < end)
        {
            return Err(invalid("probe windows must not overlap; list pairs chronologically and run both arms within 5 minutes of each other"));
        }
        previous_pair_end = Some(second.ended_at_unix_ms);
        let direct_summary = summarize(&direct);
        let relay_summary = summarize(&relay);
        let gate = evaluate(&direct_summary, &relay_summary);
        pairs.push(Pair {
            first: first.route,
            direct: direct_summary,
            relay: relay_summary,
            gate,
        });
    }
    if direct_first == 0 || direct_first == pairs.len() {
        return Err(invalid(
            "at least one pair must run relay first and one pair direct first",
        ));
    }
    Ok(Decision {
        schema_version: 1,
        metric: METRIC,
        recommendation: if pairs.iter().all(|p| p.gate == "improved") {
            "candidate_for_validation"
        } else {
            "keep_direct"
        },
        applied: false,
        pairs,
    })
}

fn summarize(evidence: &Evidence) -> Summary {
    let mut latencies: Vec<_> = evidence.samples_us.iter().flatten().copied().collect();
    let mut variation: Vec<_> = evidence
        .samples_us
        .windows(2)
        .filter_map(|w| Some(w[0]?.abs_diff(w[1]?)))
        .collect();
    latencies.sort_unstable();
    variation.sort_unstable();
    Summary {
        successes: evidence.successes,
        failures: evidence.failures,
        p50_us: percentile(&latencies, 50),
        p95_us: percentile(&latencies, 95),
        adjacent_variation_p95_us: percentile(&variation, 95),
    }
}

fn percentile(sorted: &[u64], percentile: usize) -> Option<u64> {
    if sorted.is_empty() {
        None
    } else {
        Some(sorted[(sorted.len() * percentile).div_ceil(100) - 1])
    }
}

fn evaluate(direct: &Summary, relay: &Summary) -> &'static str {
    if direct.failures * 20 > direct.successes + direct.failures {
        return "direct_failure_rate_above_5_percent";
    }
    if relay.failures > direct.failures {
        return "more_relay_failures";
    }
    match (direct.p50_us, relay.p50_us, direct.p95_us, relay.p95_us) {
        (Some(d50), Some(r50), Some(d95), Some(r95)) => {
            if r50 > d50 {
                "median_regression"
            } else if d95.saturating_sub(r95) >= 5000 && u128::from(r95) * 5 <= u128::from(d95) * 4
            {
                "improved"
            } else {
                "tail_improvement_below_threshold"
            }
        }
        _ => "insufficient_successes",
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn call(args: &[&str]) -> io::Result<Value> {
        let args: Vec<_> = args.iter().map(OsString::from).collect();
        let mut out = Vec::new();
        run(&args, &mut out)?;
        serde_json::from_slice(&out).map_err(io::Error::other)
    }

    #[test]
    fn probe_measures_a_single_loopback_connect_without_payload() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = listener.local_addr().unwrap().to_string();
        let value = call(&["probe", "direct", &endpoint, "1", "500"]).unwrap();
        assert_eq!(value["metric"], "tcp_connect");
        assert_eq!(value["successes"], 1);
        let (mut conn, _) = listener.accept().unwrap();
        conn.set_read_timeout(Some(std::time::Duration::from_secs(1)))
            .unwrap();
        use std::io::Read;
        assert_eq!(conn.read(&mut [0u8; 1]).unwrap(), 0);
    }

    #[test]
    fn probe_rejects_unbounded_or_ambiguous_targets() {
        for (endpoint, samples, timeout) in [
            ("localhost:1234", "1", "500"),
            ("0.0.0.0:1234", "1", "500"),
            ("[::ffff:224.0.0.1]:1234", "1", "500"),
            ("255.255.255.255:1234", "1", "500"),
            ("127.0.0.1:0", "1", "500"),
            ("127.0.0.1:1234", "61", "500"),
            ("127.0.0.1:1234", "1", "1001"),
        ] {
            assert_eq!(
                call(&["probe", "direct", endpoint, samples, timeout])
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::InvalidInput,
                "{endpoint} {samples} {timeout}"
            );
        }
    }

    fn evidence(route: &str, start: u64, connect_us: u64) -> Value {
        json!({
            "schema_version": 1, "metric": "tcp_connect", "route": route,
            "endpoint": "127.0.0.1:1234", "timeout_ms": 500, "started_at_unix_ms": start,
            "ended_at_unix_ms": start + 1900, "interval_ms": 100,
            "successes": 20, "failures": 0, "samples_us": vec![connect_us;20]
        })
    }

    fn compare(changes: impl FnOnce(&mut [Value])) -> io::Result<Value> {
        let mut reports = vec![
            evidence("direct", 1000, 20_000),
            evidence("relay", 4000, 10_000),
            evidence("direct", 10000, 20_000),
            evidence("relay", 7000, 10_000),
            evidence("direct", 13000, 20_000),
            evidence("relay", 16000, 10_000),
        ];
        changes(&mut reports);
        let temp = std::env::temp_dir().join(format!(
            "gameopt-network-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir(&temp).unwrap();
        let mut args = vec![OsString::from("compare")];
        for (i, report) in reports.iter().enumerate() {
            let path = temp.join(format!("{i}.json"));
            std::fs::write(&path, report.to_string()).unwrap();
            args.push(path.into_os_string());
        }
        let mut out = Vec::new();
        let result = run(&args, &mut out)
            .and_then(|()| serde_json::from_slice(&out).map_err(io::Error::other));
        std::fs::remove_dir_all(temp).unwrap();
        result
    }

    #[test]
    fn route_only_recommended_with_consistent_tail_improvement() {
        let value = compare(|_| {}).unwrap();
        assert_eq!(value["recommendation"], "candidate_for_validation");
        assert_eq!(value["pairs"][0]["direct"]["p95_us"], 20_000);
        assert_eq!(value["pairs"][0]["relay"]["p95_us"], 10_000);
        assert_eq!(value["applied"], false);
        let value = compare(|r| r[3]["samples_us"] = json!(vec![16_000; 20])).unwrap();
        assert_eq!(value["recommendation"], "keep_direct");
    }

    #[test]
    fn keep_direct_on_any_added_connection_failure() {
        let value = compare(|r| {
            r[1]["samples_us"][0] = Value::Null;
            r[1]["successes"] = json!(19);
            r[1]["failures"] = json!(1);
        })
        .unwrap();
        assert_eq!(value["recommendation"], "keep_direct");
    }

    #[test]
    fn rejects_mismatched_endpoint_overlaps_and_fixed_order() {
        vector_mismatch(|r| r[2]["endpoint"] = json!("127.0.0.1:5555"));
        vector_mismatch(|r| r[2] = evidence("direct", 7000, 20_000));
        vector_mismatch(|r| {
            r[2] = evidence("direct", 7000, 20_000);
            r[3] = evidence("relay", 10000, 10_000);
        });
    }

    fn vector_mismatch(change: impl FnOnce(&mut [Value])) {
        assert_eq!(
            compare(change).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
    }
}
