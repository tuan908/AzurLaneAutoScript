//! Explicit, one-shot priority changes on an identified Windows MuMu VM.
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    io::{self, Read, Write},
    path::Path,
};

#[cfg(windows)]
mod windows;

const USAGE: &str = "Usage: gameopt schedule inspect PID EXPECTED_IMAGE_PATH | schedule apply|restore PID EXPECTED_IMAGE_PATH CREATED_100NS CURRENT_PRIORITY TARGET_PRIORITY | schedule group-plan|group-apply MANIFEST.json";
#[cfg(not(windows))]
const UNSUPPORTED: &str = "live MuMu priority scheduling requires native Windows";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Priority {
    Idle,
    BelowNormal,
    Normal,
}

impl Priority {
    fn parse(arg: &OsString) -> io::Result<Self> {
        match arg.to_str() {
            Some("idle") => Ok(Self::Idle),
            Some("below-normal") => Ok(Self::BelowNormal),
            Some("normal") => Ok(Self::Normal),
            _ => Err(invalid("allowed priorities: idle, below-normal, normal")),
        }
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
struct Request<'a> {
    pid: u32,
    image: &'a Path,
    change: Option<Change>,
}

#[cfg_attr(not(windows), allow(dead_code))]
struct Change {
    action: &'static str,
    created_100ns: u64,
    current: Priority,
    target: Priority,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn nonzero<T: std::str::FromStr + Default + PartialEq>(value: &OsString) -> Option<T> {
    let parsed = value.to_str()?.parse().ok()?;
    (parsed != T::default()).then_some(parsed)
}

fn known_image(image: &Path) -> bool {
    image
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|name| {
            ["MuMuNxDevice.exe", "MuMuVMMHeadless.exe"]
                .iter()
                .any(|expected| name.eq_ignore_ascii_case(expected))
        })
}

fn request(args: &[OsString]) -> io::Result<Request<'_>> {
    let (pid, image, change) = match args {
        [command, pid, image] if command == "inspect" => (pid, image, None),
        [command, pid, image, created, current, target]
            if command == "apply" || command == "restore" =>
        {
            let current = Priority::parse(current)?;
            let target = Priority::parse(target)?;
            if current == target {
                return Err(invalid("current and target priority must be different"));
            }
            (
                pid,
                image,
                Some(Change {
                    action: if command == "apply" {
                        "apply"
                    } else {
                        "restore"
                    },
                    created_100ns: nonzero(created)
                        .ok_or_else(|| invalid("invalid creation time"))?,
                    current,
                    target,
                }),
            )
        }
        _ => return Err(invalid(USAGE)),
    };
    let image = Path::new(image);
    if !known_image(image) {
        return Err(invalid(
            "expected path must end in a supported MuMu VM image name",
        ));
    }
    Ok(Request {
        pid: nonzero(pid).ok_or_else(|| invalid("invalid PID"))?,
        image,
        change,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    schema_version: u8,
    entries: Vec<GroupEntry>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupEntry {
    pid: u32,
    image: std::path::PathBuf,
    created_100ns: u64,
    current: Priority,
    target: Priority,
}

fn parse_group(bytes: &[u8]) -> io::Result<Group> {
    let group: Group = serde_json::from_slice(bytes).map_err(io::Error::other)?;
    if group.schema_version != 1 || !(2..=16).contains(&group.entries.len()) {
        return Err(invalid("group requires schema version 1 and 2–16 entries"));
    }
    let mut seen = std::collections::BTreeSet::new();
    for item in &group.entries {
        if item.pid == 0
            || !seen.insert(item.pid)
            || item.created_100ns == 0
            || item.current == item.target
            || item.current == Priority::Idle
            || item.target == Priority::Idle
            || !known_image(&item.image)
        {
            return Err(invalid(
                "invalid or duplicate group process identity or priority",
            ));
        }
    }
    Ok(group)
}

fn read_group(path: &Path) -> io::Result<Group> {
    const LIMIT: u64 = 64 * 1024;
    if !path.symlink_metadata()?.is_file() {
        return Err(invalid("group manifest must be a regular file"));
    }
    let file = std::fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid("group manifest must be a regular file"));
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(invalid("group manifest exceeds 64 KiB"));
    }
    parse_group(&bytes)
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    if let [command, path] = args {
        if command == "group-plan" || command == "group-apply" {
            let group = read_group(Path::new(path))?;
            #[cfg(windows)]
            return windows::group(group, command == "group-apply", out);
            #[cfg(not(windows))]
            {
                let _ = (group, out);
                return Err(io::Error::new(io::ErrorKind::Unsupported, UNSUPPORTED));
            }
        }
    }
    let request = request(args)?;
    #[cfg(windows)]
    return windows::execute(request, out);
    #[cfg(not(windows))]
    {
        let _ = (request, out);
        Err(io::Error::new(io::ErrorKind::Unsupported, UNSUPPORTED))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn mutation_requires_identity_and_safe_priority() {
        let command = args(&[
            "apply",
            "12",
            "MuMuNxDevice.exe",
            "42",
            "normal",
            "below-normal",
        ]);
        let change = request(&command).unwrap().change.unwrap();
        assert_eq!(change.created_100ns, 42);
        assert_eq!(change.target, Priority::BelowNormal);
        for bad in [
            args(&["apply", "12", "MuMuNxDevice.exe"]),
            args(&["apply", "12", "MuMuNxDevice.exe", "0", "normal", "idle"]),
            args(&[
                "apply",
                "12",
                "MuMuNxDevice.exe",
                "42",
                "normal",
                "realtime",
            ]),
            args(&["apply", "12", "MuMuNxDevice.exe", "42", "normal", "normal"]),
            args(&["inspect", "0", "MuMuNxDevice.exe"]),
            args(&["inspect", "12", "MuMuPlayer.exe"]),
        ] {
            assert!(request(&bad).is_err());
        }
    }

    #[test]
    fn group_rejects_duplicate_processes_and_unsafe_classes() {
        let mut manifest = serde_json::json!({"schema_version":1,"entries":[
            {"pid":1,"image":"MuMuNxDevice.exe","created_100ns":42,"current":"normal","target":"below-normal"},
            {"pid":2,"image":"MuMuVMMHeadless.exe","created_100ns":44,"current":"below-normal","target":"normal"}
        ]});
        let check = |value: &serde_json::Value| parse_group(&serde_json::to_vec(value).unwrap());
        assert!(check(&manifest).is_ok());
        manifest["entries"][1]["pid"] = 1.into();
        assert!(check(&manifest).is_err());
        manifest["entries"][1]["pid"] = 2.into();
        manifest["entries"][1]["target"] = "idle".into();
        assert!(check(&manifest).is_err());
    }

    #[cfg(not(windows))]
    #[test]
    fn non_windows_never_changes_priority() {
        let err = run(
            &args(&["inspect", "12", "MuMuNxDevice.exe"]),
            &mut Vec::new(),
        )
        .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::Unsupported);
    }
}
