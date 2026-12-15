//! ALAS daemon transport: fixed loopback HTTP, bounded messages and deadlines.
use super::error;
use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::{Duration, Instant},
};

pub(super) const BUDGET: Duration = Duration::from_secs(5);
const LIMIT: usize = 64 * 1024;

fn remaining(start: Instant) -> io::Result<Duration> {
    BUDGET
        .checked_sub(start.elapsed())
        .filter(|v| !v.is_zero())
        .ok_or_else(|| error("alasd request deadline expired"))
}

pub(super) fn request(
    port: u16,
    method: &str,
    path: &str,
    token: &str,
    body: &str,
) -> io::Result<Vec<u8>> {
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
