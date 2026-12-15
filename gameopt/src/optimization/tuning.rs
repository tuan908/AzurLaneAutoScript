//! Explicit ADB display-size overrides, not host rendering resolution or FPS.
use serde::Serialize;
use std::{
    ffi::OsString,
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream},
    str::FromStr,
    time::{Duration, Instant},
};

const ADB: SocketAddr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 5037));
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_OUTPUT: usize = 4096;
const USAGE: &str = "Usage: gameopt tune display-size 127.0.0.1:PORT [--boot-id UUID --expect physical|WIDTHxHEIGHT --set physical|WIDTHxHEIGHT]";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Size {
    Physical,
    Override(u16, u16),
}

impl FromStr for Size {
    type Err = io::Error;

    fn from_str(value: &str) -> io::Result<Self> {
        if value == "physical" {
            return Ok(Self::Physical);
        }
        let bad = || input("display size must be physical or WIDTHxHEIGHT (1..8192 per axis)");
        let (width, height) = value.split_once('x').ok_or_else(bad)?;
        let parse = |part: &str| {
            if part.len() > 4 || !part.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(bad());
            }
            part.parse::<u16>()
                .ok()
                .filter(|n| (1..=8192).contains(n))
                .ok_or_else(bad)
        };
        Ok(Self::Override(parse(width)?, parse(height)?))
    }
}

impl std::fmt::Display for Size {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Physical => f.write_str("physical"),
            Self::Override(width, height) => write!(f, "{width}x{height}"),
        }
    }
}

struct Change<'a> {
    boot: &'a str,
    expect: Size,
    set: Size,
}

fn input(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg)
}

fn protocol(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg)
}

fn valid_boot(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, value)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                value == b'-'
            } else {
                value.is_ascii_hexdigit() && !value.is_ascii_uppercase()
            }
        })
}

fn decode_args(args: &[OsString]) -> io::Result<(SocketAddrV4, Option<Change<'_>>)> {
    let args: Vec<&str> = args
        .iter()
        .map(|arg| arg.to_str().ok_or_else(|| input(USAGE)))
        .collect::<io::Result<_>>()?;
    let (serial, change) = match args.as_slice() {
        ["display-size", serial] => (*serial, None),
        ["display-size", serial, "--boot-id", boot, "--expect", expect, "--set", set] => {
            if !valid_boot(boot) {
                return Err(input("invalid lowercase boot UUID returned by inspection"));
            }
            let expect = expect.parse()?;
            let set = set.parse()?;
            if expect == set {
                return Err(input("expected and new display overrides are identical"));
            }
            (*serial, Some(Change { boot, expect, set }))
        }
        _ => return Err(input(USAGE)),
    };
    let serial: SocketAddrV4 = serial.parse().map_err(|_| input("use 127.0.0.1:PORT"))?;
    if serial.ip() != &Ipv4Addr::LOCALHOST || matches!(serial.port(), 0 | 5037) {
        return Err(input("use the explicitly selected MuMu loopback ADB port"));
    }
    Ok((serial, change))
}

// A single noninteractive ADB shell selects, identifies, reads and then writes the
// same already-connected transport. Only validated enum values/UUIDs enter the script.
fn shell_script(change: Option<&Change<'_>>) -> String {
    let mut script = String::from(
        r#"brand="$(getprop ro.product.brand):$(getprop ro.product.manufacturer):$(getprop ro.hardware)"
brand="$(printf '%s' "$brand" | tr '[:upper:]' '[:lower:]')"
case "$brand" in
    *mumu*|*nemu*|*netease*) ;;
    *) [ -x /system/bin/libnemuVMprop ] || exit 20 ;;
esac
boot="$(cat /proc/sys/kernel/random/boot_id)" || exit 21
raw="$(wm size)" || exit 22
newline='
'
case "$raw" in
    "Physical size: "*"${newline}Override size: "*) current="${raw##*"${newline}Override size: "}" ;;
    "Physical size: "*) case "$raw" in *"$newline"*) exit 22 ;; esac; current=physical ;;
    *) exit 22 ;;
esac
"#,
    );
    if let Some(change) = change {
        use std::fmt::Write as _;
        let target = match change.set {
            Size::Physical => "reset".to_owned(),
            other => other.to_string(),
        };
        writeln!(
            script,
            "[ \"$boot\" = '{}' ] || exit 23\n[ \"$current\" = '{}' ] || exit 24\nwm size {} || exit 25\nraw=\"$(wm size)\" || exit 25",
            change.boot, change.expect, target
        )
        .expect("format into String");
    }
    script.push_str("printf '%s\\n%s\\n' \"$boot\" \"$raw\"");
    script
}

struct Service {
    socket: TcpStream,
    deadline: Instant,
}

impl Service {
    fn connect(endpoint: SocketAddr) -> io::Result<Self> {
        let start = Instant::now();
        let socket = TcpStream::connect_timeout(&endpoint, TIMEOUT)?;
        Ok(Self {
            socket,
            deadline: start + TIMEOUT,
        })
    }

    fn remaining(&self) -> io::Result<Duration> {
        self.deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
            .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "ADB request deadline exceeded"))
    }

    fn read(&mut self, mut buffer: &mut [u8]) -> io::Result<()> {
        while !buffer.is_empty() {
            self.socket.set_read_timeout(Some(self.remaining()?))?;
            let len = match self.socket.read(buffer) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                result => result?,
            };
            if len == 0 {
                return Err(protocol("ADB connection closed before a complete response"));
            }
            buffer = &mut buffer[len..];
        }
        Ok(())
    }

    fn send(&mut self, command: &str) -> io::Result<()> {
        let len = u16::try_from(command.len()).map_err(|_| input("oversized ADB request"))?;
        self.socket.set_write_timeout(Some(self.remaining()?))?;
        self.socket
            .write_all(format!("{len:04X}{command}").as_bytes())?;
        let mut status = [0; 4];
        self.read(&mut status)?;
        match &status {
            b"OKAY" => Ok(()),
            b"FAIL" => Err(io::Error::other(
                "ADB rejected the selected transport or shell service",
            )),
            _ => Err(protocol("unexpected ADB server response")),
        }
    }

    fn shell_output(&mut self) -> io::Result<(u8, String)> {
        let mut stdout = Vec::new();
        let mut total = 0;
        let mut saw_stderr = false;
        for _ in 0..64 {
            let mut header = [0; 5];
            self.read(&mut header)?;
            let size = u32::from_le_bytes(header[1..].try_into().expect("four bytes")) as usize;
            if size > MAX_OUTPUT - total {
                return Err(protocol("ADB command returned oversized output"));
            }
            total += size;
            let mut payload = vec![0; size];
            self.read(&mut payload)?;
            match header[0] {
                1 => stdout.extend_from_slice(&payload),
                2 => saw_stderr |= !payload.is_empty(),
                3 if size == 1 => {
                    if payload[0] == 0 && saw_stderr {
                        return Err(protocol("ADB command returned diagnostic output"));
                    }
                    return Ok((
                        payload[0],
                        String::from_utf8(stdout)
                            .map_err(|_| protocol("ADB output is not UTF-8"))?,
                    ));
                }
                _ => return Err(protocol("unexpected ADB shell packet")),
            }
        }
        Err(protocol("too many ADB shell packets"))
    }
}

#[derive(Serialize)]
struct Display {
    schema_version: u8,
    serial: SocketAddrV4,
    boot_id: String,
    physical_size: String,
    override_size: String,
    changed: bool,
    previous_override: Option<String>,
}

fn parse_display(serial: SocketAddrV4, output: &str) -> io::Result<Display> {
    let mut lines = output.lines();
    let boot_id = lines
        .next()
        .filter(|id| valid_boot(id))
        .ok_or_else(|| protocol("missing or invalid guest boot identity"))?;
    let physical = lines
        .next()
        .and_then(|line| line.strip_prefix("Physical size: "))
        .and_then(|value| value.parse::<Size>().ok())
        .filter(|size| *size != Size::Physical)
        .ok_or_else(|| protocol("guest did not report a valid physical size"))?;
    let override_size = match lines.next() {
        None => Size::Physical,
        Some(line) => line
            .strip_prefix("Override size: ")
            .and_then(|value| value.parse::<Size>().ok())
            .filter(|size| *size != Size::Physical)
            .ok_or_else(|| protocol("guest did not report a valid override size"))?,
    };
    if lines.next().is_some() {
        return Err(protocol("unexpected additional guest display state"));
    }
    Ok(Display {
        schema_version: 1,
        serial,
        boot_id: boot_id.to_owned(),
        physical_size: physical.to_string(),
        override_size: override_size.to_string(),
        changed: false,
        previous_override: None,
    })
}

fn display(
    endpoint: SocketAddr,
    serial: SocketAddrV4,
    change: Option<&Change<'_>>,
) -> io::Result<Display> {
    let mut service = Service::connect(endpoint)?;
    service.send(&format!("host:transport:{serial}"))?;
    let service_name = format!("shell,v2,raw:{}", shell_script(change));
    let unconfirmed = |_: io::Error| {
        io::Error::other("ADB result unknown; inspect this guest before retrying or restoring")
    };
    let (exit, output) = (|| {
        service.send(&service_name)?;
        service.shell_output()
    })()
    .map_err(|e| if change.is_some() { unconfirmed(e) } else { e })?;
    match exit {
        0 => {}
        20 => {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "no recognized MuMu guest marker; no override attempted",
            ))
        }
        21 | 22 => {
            return Err(protocol(
                "guest boot identity or display state unavailable; no override attempted",
            ))
        }
        23 => {
            return Err(input(
                "guest boot identity changed; inspect selected instance again",
            ))
        }
        24 => {
            return Err(input(
                "existing override differs from --expect; no override attempted",
            ))
        }
        _ if change.is_some() => return Err(unconfirmed(io::Error::other("guest command failed"))),
        _ => return Err(protocol("ADB display inspection failed")),
    }
    let mut result = parse_display(serial, &output).map_err(|e| {
        if change.is_some() {
            unconfirmed(e)
        } else {
            e
        }
    })?;
    if let Some(change) = change {
        if result.boot_id != change.boot || result.override_size != change.set.to_string() {
            return Err(unconfirmed(io::Error::other("readback does not match")));
        }
        result.changed = true;
        result.previous_override = Some(change.expect.to_string());
    }
    Ok(result)
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    let (serial, change) = decode_args(args)?;
    let result = display(ADB, serial, change.as_ref())?;
    serde_json::to_writer(&mut *out, &result).map_err(io::Error::other)?;
    writeln!(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    const BOOT: &str = "1ad61ac9-da7f-46ed-80f9-72cb5feeb241";
    const SERIAL: &str = "127.0.0.1:7555";

    fn decode(args: &[&str]) -> io::Result<(SocketAddrV4, Option<Size>)> {
        let values: Vec<_> = args.iter().map(OsString::from).collect();
        decode_args(&values).map(|(serial, change)| (serial, change.map(|c| c.set)))
    }

    #[test]
    fn tuning_validates_literal_target_and_never_interpolates_operator_shell() {
        assert!(decode(&["display-size", "192.0.2.1:7555"]).is_err());
        assert!(decode(&["display-size", "127.0.0.1:5037"]).is_err());
        assert!(decode(&["display-size", "127.0.0.1:7555;exit"]).is_err());
        for candidate in ["2x3;id", "0x720", "1920x1080\nexit"] {
            assert!(decode(&[
                "display-size",
                SERIAL,
                "--boot-id",
                BOOT,
                "--expect",
                "physical",
                "--set",
                candidate,
            ])
            .is_err());
        }
        assert_eq!(
            decode(&[
                "display-size",
                SERIAL,
                "--boot-id",
                BOOT,
                "--expect",
                "physical",
                "--set",
                "1920x1080",
            ])
            .unwrap()
            .1,
            Some(Size::Override(1920, 1080))
        );
    }

    fn read_adb_request(socket: &mut TcpStream) -> String {
        let mut prefix = [0; 4];
        socket.read_exact(&mut prefix).unwrap();
        let size = usize::from_str_radix(std::str::from_utf8(&prefix).unwrap(), 16).unwrap();
        let mut bytes = vec![0; size];
        socket.read_exact(&mut bytes).unwrap();
        String::from_utf8(bytes).unwrap()
    }

    fn packet(socket: &mut TcpStream, kind: u8, contents: &[u8]) {
        socket.write_all(&[kind]).unwrap();
        socket
            .write_all(&(contents.len() as u32).to_le_bytes())
            .unwrap();
        socket.write_all(contents).unwrap();
    }

    fn fake_guest(change: Option<&Change<'_>>, exit: u8, response: &str) -> io::Result<Display> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let endpoint = listener.local_addr().unwrap();
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                let (mut connection, _) = listener.accept().unwrap();
                connection
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                assert_eq!(
                    read_adb_request(&mut connection),
                    format!("host:transport:{SERIAL}")
                );
                connection.write_all(b"OKAY").unwrap();
                assert_eq!(
                    read_adb_request(&mut connection),
                    format!("shell,v2,raw:{}", shell_script(change))
                );
                connection.write_all(b"OKAY").unwrap();
                if !response.is_empty() {
                    packet(&mut connection, 1, response.as_bytes());
                }
                packet(&mut connection, 3, &[exit]);
            });
            let result = display(endpoint, SERIAL.parse().unwrap(), change);
            worker.join().unwrap();
            result
        })
    }

    #[test]
    fn adb_v2_reports_success_only_match_and_explicit_failure() {
        let change = Change {
            boot: BOOT,
            expect: Size::Physical,
            set: Size::Override(960, 540),
        };
        let good = format!("{BOOT}\nPhysical size: 1920x1080\nOverride size: 960x540\n");
        let old = format!("{BOOT}\nPhysical size: 1920x1080\n");
        let result = fake_guest(Some(&change), 0, &good).unwrap();
        assert!(result.changed);
        assert_eq!(result.previous_override.as_deref(), Some("physical"));
        assert_eq!(result.override_size, "960x540");
        assert!(fake_guest(Some(&change), 0, &old)
            .err()
            .unwrap()
            .to_string()
            .contains("result unknown"));
        assert!(fake_guest(Some(&change), 24, "")
            .err()
            .unwrap()
            .to_string()
            .contains("no override attempted"));
        assert_eq!(
            fake_guest(None, 20, "").err().unwrap().kind(),
            io::ErrorKind::Unsupported
        );
    }

    #[cfg(unix)]
    #[test]
    fn fixed_shell_checks_identity_and_matches_before_invoking_wm() {
        let change = Change {
            boot: BOOT,
            expect: Size::Physical,
            set: Size::Override(960, 540),
        };
        let script = shell_script(Some(&change));
        let mock = |brand: &str, boot: &str, initial: &str| {
            let prelude = format!(
                r#"getprop() {{ printf '%s\n' '{brand}'; }}
cat() {{ printf '%s\n' '{boot}'; }}
current='{initial}'
wm() {{
    if [ "$#" = 2 ]; then
        [ "$2" = 960x540 ] || return 40
        current="$2"
        printf 'MUTATED\n' >&2
    else
        printf 'Physical size: 1920x1080\n'
        [ "$current" = physical ] || printf 'Override size: %s\n' "$current"
    fi
}}
"#
            );
            std::process::Command::new("sh")
                .args(["-c", &(prelude + &script)])
                .output()
                .unwrap()
        };
        let success = mock("mumu", BOOT, "physical");
        assert!(success.status.success());
        assert_eq!(success.stderr, b"MUTATED\n");
        assert!(String::from_utf8(success.stdout)
            .unwrap()
            .contains("960x540"));
        for (brand, boot, initial, exit) in [
            ("google", BOOT, "physical", 20),
            ("mumu", "different-boot", "physical", 23),
            ("mumu", BOOT, "1200x800", 24),
        ] {
            let failure = mock(brand, boot, initial);
            assert_eq!(failure.status.code(), Some(exit));
            assert!(failure.stderr.is_empty());
        }
    }
}
