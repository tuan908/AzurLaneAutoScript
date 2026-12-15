use serde::Deserialize;
use serde_json::json;
use std::{
    ffi::OsString,
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::{Duration, Instant},
};

const USAGE: &str =
    "usage: gameopt recover show|enable-stall|disable-stall PORT PROFILE [--confirm]";
const BUDGET: Duration = Duration::from_secs(5);
const LIMIT: usize = 64 * 1024;

fn error(message: impl Into<String>) -> io::Error {
    io::Error::other(message.into())
}

fn remaining(start: Instant) -> io::Result<Duration> {
    BUDGET
        .checked_sub(start.elapsed())
        .filter(|v| !v.is_zero())
        .ok_or_else(|| error("alasd request deadline expired"))
}

fn request(port: u16, method: &str, path: &str, token: &str, body: &str) -> io::Result<Vec<u8>> {
    let started = Instant::now();
    let mut stream =
        TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), BUDGET)?;
    // HTTP/1.0 asks the server to close framing. No DNS, proxies, redirects or retries.
    let wire = format!("{method} {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let mut bytes = wire.as_bytes();
    while !bytes.is_empty() {
        stream.set_write_timeout(Some(remaining(started)?))?;
        let count = stream.write(bytes)?;
        if count == 0 {
            return Err(error("short write to alasd"));
        }
        bytes = &bytes[count..];
    }
    let mut response = Vec::new();
    let mut buf = [0; 4096];
    loop {
        stream.set_read_timeout(Some(remaining(started)?))?;
        let n = stream.read(&mut buf)?;
        if n == 0 {
            break;
        }
        if response.len() + n > LIMIT {
            return Err(error("alasd response exceeds 64 KiB"));
        }
        response.extend_from_slice(&buf[..n]);
    }
    let split = response
        .windows(4)
        .position(|b| b == b"\r\n\r\n")
        .ok_or_else(|| error("invalid alasd response"))?;
    let head =
        std::str::from_utf8(&response[..split]).map_err(|_| error("invalid alasd headers"))?;
    let mut lines = head.split("\r\n");
    let mut status = lines.next().unwrap_or_default().split_whitespace();
    if !matches!(status.next(), Some("HTTP/1.0" | "HTTP/1.1")) {
        return Err(error("invalid alasd response version"));
    }
    let code = status
        .next()
        .and_then(|n| n.parse::<u16>().ok())
        .ok_or_else(|| error("invalid alasd response status"))?;
    if code != 200 {
        return Err(error(format!("alasd returned HTTP {code}")));
    }
    let content = &response[split + 4..];
    for line in lines {
        let (name, value) = line
            .split_once(':')
            .ok_or_else(|| error("invalid alasd headers"))?;
        if name.eq_ignore_ascii_case("transfer-encoding")
            || (name.eq_ignore_ascii_case("content-length")
                && value.trim().parse::<usize>().ok() != Some(content.len()))
        {
            return Err(error("unsupported or incomplete alasd response"));
        }
    }
    Ok(content.to_vec())
}

#[derive(Deserialize)]
struct Instance {
    id: String,
    health: Option<Health>,
}
#[derive(Deserialize)]
struct Health {
    recovery: Recovery,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recovery {
    gave_up: bool,
    restarts_last_hour: u32,
    next_attempt_at: Option<String>,
}
#[derive(Deserialize)]
struct PolicyResponse {
    policy: Policy,
}

#[derive(Deserialize)]
struct Policy {
    instances: std::collections::BTreeMap<String, Override>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Override {
    restart_on_stall: Option<bool>,
    stall_minutes: Option<u32>,
}

impl Policy {
    fn enabled(&self, profile: &str) -> bool {
        // Mirrors alasd/internal/health/policy.go defaultInstance.
        self.instances
            .get(profile)
            .and_then(|value| value.restart_on_stall)
            .unwrap_or(false)
    }

    fn stall_minutes(&self, profile: &str) -> u32 {
        self.instances
            .get(profile)
            .and_then(|value| value.stall_minutes)
            .unwrap_or(30)
    }
}

fn decode_policy(body: &[u8]) -> io::Result<Policy> {
    serde_json::from_slice::<PolicyResponse>(body)
        .map(|data| data.policy)
        .map_err(|_| error("invalid alasd recovery policy response"))
}

fn fetch_policy(port: u16, token: &str) -> io::Result<Policy> {
    decode_policy(&request(port, "GET", "/api/v1/recovery", token, "")?)
}

fn fetch(port: u16, profile: &str, token: &str) -> io::Result<Option<Recovery>> {
    let body = request(
        port,
        "GET",
        &format!("/api/v1/instances/{profile}"),
        token,
        "",
    )?;
    let status: Instance =
        serde_json::from_slice(&body).map_err(|_| error("invalid alasd instance response"))?;
    if status.id != profile {
        return Err(error("alasd returned an unexpected profile"));
    }
    Ok(status.health.map(|h| h.recovery))
}

fn execute(args: &[OsString], token: &str, out: &mut impl Write) -> io::Result<()> {
    let fields = args
        .iter()
        .map(|v| v.to_str().ok_or_else(|| error(USAGE)))
        .collect::<io::Result<Vec<_>>>()?;
    let (port_text, profile, desired) = match fields.as_slice() {
        ["show", port, profile] => (*port, *profile, None),
        ["enable-stall", port, profile, "--confirm"] => (*port, *profile, Some(true)),
        ["disable-stall", port, profile, "--confirm"] => (*port, *profile, Some(false)),
        _ => return Err(error(USAGE)),
    };
    let port = port_text
        .parse::<u16>()
        .ok()
        .filter(|v| *v > 0)
        .ok_or_else(|| error("invalid alasd port"))?;
    if profile.is_empty()
        || profile.len() > 64
        || !profile
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(error("invalid profile identifier"));
    }
    if token.is_empty() || token.len() > 1024 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(error(
            "set GAMEOPT_ALASD_TOKEN to a valid bearer token for your local alasd",
        ));
    }
    let health = fetch(port, profile, token)?;
    let mut policy = fetch_policy(port, token)?;
    if let Some(enabled) = desired.filter(|v| *v != policy.enabled(profile)) {
        if enabled
            && (policy.stall_minutes(profile) == 0
                || health
                    .as_ref()
                    .is_none_or(|h| h.gave_up || h.next_attempt_at.is_some()))
        {
            return Err(error("alasd recovery guardrail blocked activation; review existing policy or pending recovery"));
        }
        let change = json!({"instances": {profile: {"restartOnStall": enabled}}});
        let response = request(
            port,
            "PATCH",
            "/api/v1/recovery/policy",
            token,
            &change.to_string(),
        )
        .map_err(|e| {
            error(format!(
                "recovery update: {e}; check current state with recover show before retrying"
            ))
        })?;
        let returned = decode_policy(&response)
            .map_err(|_| error("update accepted but invalid response; run recover show"))?;
        if returned
            .instances
            .get(profile)
            .and_then(|v| v.restart_on_stall)
            != Some(enabled)
        {
            return Err(error(
                "alasd update did not confirm the requested override; run recover show",
            ));
        }
        policy = fetch_policy(port, token)
            .map_err(|_| error("update accepted but not verified; run recover show"))?;
        if policy
            .instances
            .get(profile)
            .and_then(|v| v.restart_on_stall)
            != Some(enabled)
        {
            return Err(error("effective recovery policy did not match the request"));
        }
    }
    serde_json::to_writer(
        &mut *out,
        &json!({
            "schema_version": 1,
            "owner": "alasd",
            "profile": profile,
            "restart_on_stall": policy.enabled(profile),
            "stall_minutes": policy.stall_minutes(profile),
            "gave_up": health.as_ref().map(|h| h.gave_up),
            "restarts_last_hour": health.as_ref().map(|h| h.restarts_last_hour),
            "pending_recovery": health.as_ref().map(|h| h.next_attempt_at.is_some())
        }),
    )
    .map_err(io::Error::other)?;
    writeln!(out)
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    execute(
        args,
        &std::env::var("GAMEOPT_ALASD_TOKEN").unwrap_or_default(),
        out,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::BufRead, net::TcpListener};

    #[test]
    fn requires_confirmation_and_rejects_injection_without_connecting() {
        for (args, token) in [
            (vec!["enable-stall", "1", "alas"], "ok"),
            (vec!["show", "1", "../bad"], "ok"),
            (vec!["show", "1", "alas"], "line\r\nbreak"),
        ] {
            assert!(execute(
                &args.into_iter().map(Into::into).collect::<Vec<_>>(),
                token,
                &mut Vec::new()
            )
            .is_err());
        }
    }

    #[test]
    fn applies_only_profile_stall_flag_and_rechecks() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port().to_string();
        let server = std::thread::spawn(move || {
            let mut enabled = false;
            for index in 0..4 {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(BUDGET)).unwrap();
                let mut reader = io::BufReader::new(&mut stream);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert_eq!(
                    line,
                    match index {
                        0 => "GET /api/v1/instances/alas HTTP/1.0\r\n",
                        2 => "PATCH /api/v1/recovery/policy HTTP/1.0\r\n",
                        _ => "GET /api/v1/recovery HTTP/1.0\r\n",
                    }
                );
                let mut token = false;
                let mut length = 0;
                loop {
                    line.clear();
                    assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                    if line == "\r\n" {
                        break;
                    }
                    token |= line == "Authorization: Bearer test-token\r\n";
                    if let Some(value) = line.strip_prefix("Content-Length: ") {
                        length = value.trim().parse().unwrap();
                    }
                }
                assert!(token);
                if index == 2 {
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    assert_eq!(
                        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
                        json!({"instances":{"alas":{"restartOnStall":true}}})
                    );
                    enabled = true;
                }
                let body = if index == 0 {
                    json!({"id":"alas","health":{"recovery":{
                        "policy":{"restartOnStall":false,"stallMinutes":20}, "gaveUp":false,
                        "restartsLastHour":0, "nextAttemptAt":null
                    }}})
                } else {
                    json!({"policy":{"instances":{"alas":{"restartOnStall":enabled,"stallMinutes":30}}}})
                }.to_string();
                write!(
                    stream,
                    "HTTP/1.0 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        let args = ["enable-stall", &port, "alas", "--confirm"].map(OsString::from);
        let mut out = Vec::new();
        execute(&args, "test-token", &mut out).unwrap();
        server.join().unwrap();
        let result: serde_json::Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(result["restart_on_stall"], true);
        assert_eq!(result["owner"], "alasd");
        assert_eq!(result["stall_minutes"], 30);
        assert!(!String::from_utf8(out).unwrap().contains("test-token"));
    }
}
