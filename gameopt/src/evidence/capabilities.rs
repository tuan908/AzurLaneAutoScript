use serde::Serialize;
use std::{
    collections::HashSet,
    ffi::{OsStr, OsString},
    fs::File,
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};

const ADB_LIMIT: u64 = 64 * 1024;
const USAGE: &str = "Usage: gameopt capabilities [--mumu-exe FILE] [--adb-devices FILE]";

#[derive(Serialize)]
struct Report {
    schema_version: u8,
    read_only: bool,
    mumu: Option<ImageEvidence>,
    adb_snapshot: Option<AdbCounts>,
    instance_mapping_verified: bool,
    actuation_supported: bool,
}

#[derive(Serialize)]
struct ImageEvidence {
    known_image_name: bool,
    windows_pe_header: bool,
}

#[derive(Default, Serialize)]
struct AdbCounts {
    device: usize,
    offline: usize,
    unauthorized: usize,
    other: usize,
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    if args.len() == 1 && (args[0] == "--help" || args[0] == "-h") {
        return writeln!(out, "{USAGE}");
    }
    let mut chunks = args.chunks_exact(2);
    let (mut image, mut adb) = (None, None);
    if !chunks.remainder().is_empty() {
        return Err(invalid(USAGE));
    }
    for pair in &mut chunks {
        if pair[1].is_empty() || pair[1].as_encoded_bytes().starts_with(b"--") {
            return Err(invalid(USAGE));
        }
        match pair[0].to_str() {
            Some("--mumu-exe") if image.is_none() => image = Some(Path::new(&pair[1])),
            Some("--adb-devices") if adb.is_none() => adb = Some(Path::new(&pair[1])),
            _ => return Err(invalid(USAGE)),
        }
    }
    let report = Report {
        schema_version: 1,
        read_only: true,
        mumu: image.map(inspect_image).transpose()?,
        adb_snapshot: adb.map(read_adb).transpose()?,
        instance_mapping_verified: false,
        actuation_supported: false,
    };
    serde_json::to_writer(&mut *out, &report).map_err(io::Error::other)?;
    writeln!(out)
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn regular_file(path: &Path) -> io::Result<File> {
    // Reject special files before opening; the caller supplies a local file.
    if !std::fs::metadata(path)?.is_file() {
        return Err(invalid("input must be a regular file"));
    }
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid("input must be a regular file"));
    }
    Ok(file)
}

fn known_image(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    [
        "MuMuPlayer.exe",
        "MuMuNxMain.exe",
        "MuMuNxDevice.exe",
        "MuMuVMMHeadless.exe",
        "MuMuManager.exe",
        "MuMuVMMSVC.exe",
    ]
    .iter()
    .any(|expected| name.eq_ignore_ascii_case(expected))
}

fn inspect_image(path: &Path) -> io::Result<ImageEvidence> {
    let mut file = regular_file(path)?;
    Ok(ImageEvidence {
        known_image_name: path.file_name().is_some_and(known_image),
        windows_pe_header: is_pe(&mut file)?,
    })
}

fn is_pe(file: &mut (impl Read + Seek)) -> io::Result<bool> {
    fn header(reader: &mut impl Read, buffer: &mut [u8]) -> io::Result<bool> {
        match reader.read_exact(buffer) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
            Err(error) => Err(error),
        }
    }
    let mut dos = [0; 64];
    if !header(file, &mut dos)? || &dos[..2] != b"MZ" {
        return Ok(false);
    }
    let offset = u32::from_le_bytes([dos[60], dos[61], dos[62], dos[63]]);
    if !(64..=1024 * 1024).contains(&offset) {
        return Ok(false);
    }
    file.seek(SeekFrom::Start(offset.into()))?;
    let mut coff = [0; 24];
    Ok(header(file, &mut coff)?
        && &coff[..4] == b"PE\0\0"
        && u16::from_le_bytes([coff[22], coff[23]]) & 2 != 0)
}

fn read_adb(path: &Path) -> io::Result<AdbCounts> {
    let mut bytes = Vec::new();
    regular_file(path)?
        .take(ADB_LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > ADB_LIMIT {
        return Err(invalid("ADB snapshot exceeds 64 KiB"));
    }
    parse_adb(&bytes)
}

fn parse_adb(bytes: &[u8]) -> io::Result<AdbCounts> {
    const HEADER: &str = "List of devices attached";
    let mut lines = std::str::from_utf8(bytes)
        .map_err(|_| invalid("ADB snapshot must be valid UTF-8"))?
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    if lines.next() != Some(HEADER) {
        return Err(invalid(
            "ADB snapshot must contain the stdout of adb devices -l",
        ));
    }
    let mut seen = HashSet::new();
    let mut counts = AdbCounts::default();
    for line in lines {
        if line.chars().any(|c| c.is_control() && c != '\t') || line == HEADER {
            return Err(invalid("malformed ADB snapshot row"));
        }
        let mut words = line.split_ascii_whitespace();
        let (Some(serial), Some(state)) = (words.next(), words.next()) else {
            return Err(invalid("malformed ADB snapshot row"));
        };
        if !seen.insert(serial) {
            return Err(invalid("duplicate ADB snapshot transport"));
        }
        match state {
            "device" => counts.device += 1,
            "offline" => counts.offline += 1,
            "unauthorized" => counts.unauthorized += 1,
            _ => counts.other += 1,
        }
    }
    Ok(counts)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_recognizes_actual_configured_names() {
        assert!(known_image(OsStr::new("MUMUNXMAIN.EXE")));
        assert!(!known_image(OsStr::new("MuMuPlayer.exe.backup")));
    }

    #[test]
    fn counts_states_and_never_copies_transport_metadata() {
        let data = b"List of devices attached\r\n127.0.0.1:5555 device product:hidden transport_id:1\r\nABC offline\nDEF unauthorized usb:secret\nXYZ no permissions (user)\nHIJ recovery\n";
        let out = parse_adb(data).unwrap();
        assert_eq!(
            (out.device, out.offline, out.unauthorized, out.other),
            (1, 1, 1, 2)
        );
        let report = serde_json::to_string(&out).unwrap();
        assert!(
            !report.contains("hidden")
                && !report.contains("127.0.0.1")
                && !report.contains("secret")
        );
    }

    #[test]
    fn rejects_unrecognizable_bad_or_duplicate_listing() {
        assert!(parse_adb(b"failed: not an adb listing").is_err());
        assert!(parse_adb(b"List of devices attached\nABC device\nABC offline\n").is_err());
        assert!(parse_adb(b"List of devices attached\nABC\n").is_err());
        assert!(parse_adb(b"List of devices attached\n").is_ok());
    }

    #[test]
    fn checks_windows_image_structure_without_executing_it() {
        let mut bytes = vec![0; 88];
        bytes[..2].copy_from_slice(b"MZ");
        bytes[60..64].copy_from_slice(&64u32.to_le_bytes());
        bytes[64..68].copy_from_slice(b"PE\0\0");
        bytes[86..88].copy_from_slice(&2u16.to_le_bytes());
        assert!(is_pe(&mut std::io::Cursor::new(&bytes)).unwrap());
        bytes[86] = 0;
        assert!(!is_pe(&mut std::io::Cursor::new(&bytes)).unwrap());
    }
}
