//! Read-only MuMu file-version and operator-supplied port evidence.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsString,
    fs::File,
    io::{self, Read, Write},
    net::SocketAddrV4,
    path::Path,
};

#[cfg(windows)]
#[path = "mumu/windows.rs"]
mod windows;

const LIMIT: u64 = 64 * 1024;
const MAX_INSTANCES: usize = 128;
const USAGE: &str = "Usage: gameopt mumu [--exe ABSOLUTE_MUMU_EXE] [--instances UI_PORTS.json --adb-devices SNAPSHOT.txt]";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Declaration {
    index: u32,
    adb_port: u16,
}

#[derive(Serialize)]
struct Evidence {
    index: u32,
    adb_port: u16,
    state: &'static str,
}

#[derive(Serialize)]
struct FileVersion {
    status: &'static str,
    file_version: Option<[u16; 4]>,
}

#[derive(Serialize)]
struct Report {
    schema_version: u8,
    read_only: bool,
    version: Option<FileVersion>,
    source: &'static str,
    instances: Vec<Evidence>,
    live_identity_verified: bool,
    actuation_supported: bool,
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    if args.len() == 1 && (args[0] == "--help" || args[0] == "-h") {
        return writeln!(out, "{USAGE}");
    }
    let (mut exe, mut ports, mut adb) = (None, None, None);
    let chunks = args.chunks_exact(2);
    if !chunks.remainder().is_empty() {
        return Err(invalid(USAGE));
    }
    for pair in chunks {
        if pair[1].is_empty() || pair[1].as_encoded_bytes().starts_with(b"--") {
            return Err(invalid(USAGE));
        }
        let path = Some(Path::new(&pair[1]));
        match pair[0].to_str() {
            Some("--exe") if exe.is_none() => exe = path,
            Some("--instances") if ports.is_none() => ports = path,
            Some("--adb-devices") if adb.is_none() => adb = path,
            _ => return Err(invalid(USAGE)),
        }
    }
    let (source, instances) = match (ports, adb) {
        (None, None) => ("not_supplied", Vec::new()),
        (Some(ports), Some(adb)) => (
            "operator_declared_ui_ports_and_offline_adb_snapshot",
            reconcile(&read_bounded(ports)?, &read_bounded(adb)?)?,
        ),
        _ => return Err(invalid("supply both --instances and --adb-devices")),
    };
    let version = exe.map(version_evidence).transpose()?;
    let report = Report {
        schema_version: 1,
        read_only: true,
        version,
        source,
        instances,
        live_identity_verified: false,
        actuation_supported: false,
    };
    serde_json::to_writer(&mut *out, &report).map_err(io::Error::other)?;
    writeln!(out)
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn read_bounded(path: &Path) -> io::Result<String> {
    if !path.metadata()?.is_file() {
        return Err(invalid("input must be a regular file"));
    }
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid("input must be a regular file"));
    }
    let mut contents = String::new();
    file.take(LIMIT + 1).read_to_string(&mut contents)?;
    if contents.len() as u64 > LIMIT {
        return Err(invalid("input exceeds 64 KiB"));
    }
    Ok(contents)
}

fn version_evidence(path: &Path) -> io::Result<FileVersion> {
    let known_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| {
            [
                "MuMuPlayer.exe",
                "MuMuNxMain.exe",
                "MuMuNxDevice.exe",
                "MuMuVMMHeadless.exe",
                "MuMuManager.exe",
            ]
            .iter()
            .any(|expected| name.eq_ignore_ascii_case(expected))
        });
    if !path.is_absolute() || !known_name {
        return Err(invalid(
            "use an absolute path to a recognized MuMu executable name",
        ));
    }
    #[cfg(windows)]
    {
        let path = path.canonicalize()?;
        if !path.metadata()?.is_file() {
            return Err(invalid("executable must be a regular file"));
        }
        windows::file_version(&path)
    }
    #[cfg(not(windows))]
    {
        Ok(FileVersion {
            status: "unsupported_platform",
            file_version: None,
        })
    }
}

fn reconcile(ports: &str, adb: &str) -> io::Result<Vec<Evidence>> {
    let declarations: Vec<Declaration> = serde_json::from_str(ports.trim_start_matches('\u{feff}'))
        .map_err(|_| invalid("invalid UI port declarations; expected index and adb_port"))?;
    if declarations.len() > MAX_INSTANCES {
        return Err(invalid("instance count exceeds 128"));
    }
    const HEADER: &str = "List of devices attached";
    let mut lines = adb
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    if lines.next() != Some(HEADER) {
        return Err(invalid(
            "ADB snapshot must contain the UTF-8 stdout of adb devices -l",
        ));
    }
    let mut states = BTreeMap::new();
    for row in lines {
        if row == HEADER || row.chars().any(|c| c.is_control() && c != '\t') {
            return Err(invalid("malformed ADB snapshot row"));
        }
        let mut words = row.split_ascii_whitespace();
        let (Some(address), Some(state)) = (words.next(), words.next()) else {
            return Err(invalid("malformed ADB snapshot row"));
        };
        let Ok(endpoint) = address.parse::<SocketAddrV4>() else {
            continue;
        };
        if *endpoint.ip() != std::net::Ipv4Addr::LOCALHOST {
            continue;
        }
        let state = match state {
            "device" => "device",
            "offline" => "offline",
            "unauthorized" => "unauthorized",
            _ => "other",
        };
        if states.insert(endpoint.port(), state).is_some() {
            return Err(invalid("duplicate loopback ADB port in snapshot"));
        }
    }
    let (mut indices, mut seen_ports) = (BTreeSet::new(), BTreeSet::new());
    let mut result = Vec::with_capacity(declarations.len());
    for Declaration { index, adb_port } in declarations {
        if adb_port == 0 || !indices.insert(index) || !seen_ports.insert(adb_port) {
            return Err(invalid(
                "instance indices and nonzero ADB ports must be unique",
            ));
        }
        result.push(Evidence {
            index,
            adb_port,
            state: states.get(&adb_port).copied().unwrap_or("not_seen"),
        });
    }
    result.sort_unstable_by_key(|evidence| evidence.index);
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconciles_only_explicit_local_ports() {
        let declarations = r#"[{"index":0,"adb_port":16384},{"index":1,"adb_port":16416},{"index":2,"adb_port":16448}]"#;
        let adb = "List of devices attached\n127.0.0.1:16384 device model:private\n127.0.0.1:16416 offline\n192.168.1.1:16448 device\n";
        let matches = reconcile(declarations, adb).unwrap();
        assert_eq!(
            matches.iter().map(|m| m.state).collect::<Vec<_>>(),
            ["device", "offline", "not_seen"]
        );
        assert!(!serde_json::to_string(&matches).unwrap().contains("192."));
    }

    #[test]
    fn rejects_duplicate_indices_ports_and_transport_rows() {
        let port = r#"[{"index":0,"adb_port":1},{"index":1,"adb_port":1}]"#;
        let index = r#"[{"index":0,"adb_port":1},{"index":0,"adb_port":2}]"#;
        let one = r#"[{"index":0,"adb_port":1}]"#;
        let empty = "List of devices attached\n";
        assert!(reconcile(port, empty).is_err());
        assert!(reconcile(index, empty).is_err());
        assert!(reconcile(
            one,
            "List of devices attached\n127.0.0.1:1 device\n127.0.0.1:1 offline\n"
        )
        .is_err());
        assert!(reconcile(one, "error: no daemon available").is_err());
    }
}
