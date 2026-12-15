//! Opt-in WireGuard artifacts for an installed Android app and an operator-owned relay.
//! GameOpt never changes a route, invokes a shell, or handles game payloads.
use serde::Deserialize;
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddrV4},
    path::Path,
};

const USAGE: &str = "tunnel plan PLAN.json | tunnel render android|relay PLAN.json PRIVATE_KEY_FILE OUTPUT.conf | tunnel firewall PLAN.json WG_INTERFACE UPLINK_INTERFACE";
const MAX_PLAN_BYTES: u64 = 16 * 1024;
const MAX_DESTINATIONS: usize = 32;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    schema_version: u8,
    package: String,
    relay_endpoint: SocketAddrV4,
    relay_listen_port: u16,
    android_tunnel_ip: Ipv4Addr,
    relay_tunnel_ip: Ipv4Addr,
    android_public_key: String,
    relay_public_key: String,
    destinations: Vec<Ipv4Addr>,
}

#[derive(Clone, Copy)]
enum Role {
    Android,
    Relay,
}

pub(crate) fn run(args: &[OsString], out: &mut impl Write) -> io::Result<()> {
    match args {
        [mode, plan] if mode == "plan" => {
            let plan = read_plan(Path::new(plan))?;
            serde_json::to_writer(
                &mut *out,
                &serde_json::json!({
                    "schema_version": 1,
                    "applied": false,
                    "android_package": plan.package,
                    "android_split_routes": plan.routes(),
                    "relay_peer_source": format!("{}/32", plan.android_tunnel_ip),
                    "relay_udp_endpoint": plan.relay_endpoint,
                    "ip_family": "ipv4",
                    "client_enable": "Import and toggle on in the official WireGuard app",
                    "client_rollback": "Toggle off in the official WireGuard app and verify direct connectivity"
                }),
            )
            .map_err(io::Error::other)?;
            writeln!(out)
        }
        [mode, side, plan, private_path, output_path] if mode == "render" => {
            let role = match side.to_str() {
                Some("android") => Role::Android,
                Some("relay") => Role::Relay,
                _ => return Err(invalid("render role must be android or relay")),
            };
            let plan = read_plan(Path::new(plan))?;
            render(&plan, role, Path::new(private_path), Path::new(output_path))?;
            writeln!(
                out,
                "Wrote a private configuration file. Nothing was applied."
            )
        }
        [mode, plan, wg_name, uplink] if mode == "firewall" => firewall(
            &read_plan(Path::new(plan))?,
            interface_name(wg_name.to_str())?,
            interface_name(uplink.to_str())?,
            out,
        ),
        _ => Err(invalid(USAGE)),
    }
}

fn invalid(detail: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, detail)
}

fn read_plan(path: &Path) -> io::Result<Plan> {
    if !path.symlink_metadata()?.is_file() {
        return Err(invalid("tunnel plan must be a regular file"));
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_PLAN_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PLAN_BYTES {
        return Err(invalid("tunnel plan exceeds 16 KiB"));
    }
    // Do not echo parse details: a mistyped filename may refer to a secret file.
    let mut p: Plan = serde_json::from_slice(&bytes)
        .map_err(|_| invalid("invalid version-1 tunnel plan JSON"))?;
    if p.schema_version != 1 || !valid_package(&p.package) {
        return Err(invalid(
            "need schema version 1 and one exact Android package ID",
        ));
    }
    if !valid_ip(*p.relay_endpoint.ip()) || p.relay_endpoint.port() == 0 || p.relay_listen_port == 0
    {
        return Err(invalid(
            "need a literal unicast IPv4 relay endpoint and nonzero UDP ports",
        ));
    }
    if !p.android_tunnel_ip.is_private()
        || !p.relay_tunnel_ip.is_private()
        || p.android_tunnel_ip == p.relay_tunnel_ip
        || [p.android_tunnel_ip, p.relay_tunnel_ip].contains(p.relay_endpoint.ip())
    {
        return Err(invalid(
            "need two distinct private tunnel IPs different from the relay endpoint",
        ));
    }
    if !valid_key(&p.android_public_key)
        || !valid_key(&p.relay_public_key)
        || p.android_public_key == p.relay_public_key
    {
        return Err(invalid("need two distinct canonical WireGuard public keys"));
    }
    if !(1..=MAX_DESTINATIONS).contains(&p.destinations.len())
        || p.destinations.iter().any(|ip| {
            !valid_ip(*ip)
                || [
                    p.relay_tunnel_ip,
                    p.android_tunnel_ip,
                    *p.relay_endpoint.ip(),
                ]
                .contains(ip)
        })
    {
        return Err(invalid(
            "need 1–32 explicit IPv4 destinations, excluding tunnel and relay addresses",
        ));
    }
    p.destinations.sort_unstable();
    if p.destinations.windows(2).any(|w| w[0] == w[1]) {
        return Err(invalid("duplicate tunnel destination"));
    }
    Ok(p)
}

impl Plan {
    fn routes(&self) -> Vec<String> {
        self.destinations
            .iter()
            .map(|ip| format!("{ip}/32"))
            .collect()
    }
}

fn valid_package(s: &str) -> bool {
    s.len() <= 255
        && s.contains('.')
        && s.split('.').all(|segment| {
            segment
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic)
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_')
        })
}

fn valid_ip(ip: Ipv4Addr) -> bool {
    let first = ip.octets()[0];
    first != 0 && first < 224 && !ip.is_loopback() && !ip.is_link_local()
}

// WireGuard keys are 32 bytes in canonical padded Base64. No key generation,
// derivation or cryptography in GameOpt: use official wg genkey/wg pubkey.
#[cfg_attr(not(unix), allow(dead_code))]
fn valid_key(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 44
        && bytes[43] == b'='
        && b"AEIMQUYcgkosw048".contains(&bytes[42])
        && bytes[..42]
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || *c == b'+' || *c == b'/')
        && bytes[..43].iter().any(|c| *c != b'A')
}

fn interface_name(s: Option<&str>) -> io::Result<&str> {
    s.filter(|name| {
        (1..=15).contains(&name.len())
            && *name != "."
            && *name != ".."
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-.=".contains(&c))
    })
    .ok_or_else(|| invalid("invalid Linux interface name"))
}

fn firewall(plan: &Plan, wg_name: &str, uplink: &str, out: &mut impl Write) -> io::Result<()> {
    if wg_name == uplink {
        return Err(invalid(
            "the WireGuard interface must differ from the uplink",
        ));
    }
    let client_ip = plan.android_tunnel_ip;
    let destinations = plan
        .destinations
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(", ");
    // IPv4 forwarding is restricted to the declared source/destination pair, with
    // stateful returns. This fragment does not alter existing ingress policy.
    writeln!(
        out,
        r#"create table ip gameopt_wg
add set ip gameopt_wg game_ips {{ type ipv4_addr; }}
add element ip gameopt_wg game_ips {{ {destinations} }}
add chain ip gameopt_wg guard_input {{ type filter hook input priority -5; policy accept; }}
add rule ip gameopt_wg guard_input iifname "{wg_name}" drop
add chain ip gameopt_wg guard_forward {{ type filter hook forward priority -5; policy accept; }}
add rule ip gameopt_wg guard_forward iifname "{wg_name}" oifname "{uplink}" ip saddr {client_ip} ip daddr @game_ips accept
add rule ip gameopt_wg guard_forward iifname "{wg_name}" drop
add rule ip gameopt_wg guard_forward iifname "{uplink}" oifname "{wg_name}" ip daddr {client_ip} ct state established,related accept
add rule ip gameopt_wg guard_forward oifname "{wg_name}" drop
add chain ip gameopt_wg game_nat {{ type nat hook postrouting priority srcnat; policy accept; }}
add rule ip gameopt_wg game_nat iifname "{wg_name}" oifname "{uplink}" ip saddr {client_ip} ip daddr @game_ips masquerade"#,
    )
}

#[cfg(not(unix))]
fn render(_: &Plan, _: Role, _: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "render requires Linux/WSL or another Unix system with private file permissions; use a private Linux directory, not a Windows-mounted checkout",
    ))
}

#[cfg(unix)]
fn render(plan: &Plan, role: Role, private_path: &Path, output_path: &Path) -> io::Result<()> {
    use std::{
        fs::OpenOptions,
        os::unix::fs::{OpenOptionsExt, PermissionsExt},
    };

    if !private_path.symlink_metadata()?.is_file() {
        return Err(invalid("private key must be a regular file"));
    }
    let private = File::open(private_path)?;
    let metadata = private.metadata()?;
    if !metadata.is_file() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "private key must have no group/other permissions",
        ));
    }
    let mut raw_key = String::new();
    private.take(65).read_to_string(&mut raw_key)?;
    let key = raw_key.trim_end_matches(['\r', '\n']);
    if raw_key.len() > 64
        || !valid_key(key)
        || key == plan.android_public_key
        || key == plan.relay_public_key
    {
        return Err(invalid(
            "invalid private key; provide a separate official wg genkey file",
        ));
    }
    if output_path.extension().and_then(|s| s.to_str()) != Some("conf") {
        return Err(invalid("output filename must end in .conf"));
    }
    interface_name(output_path.file_stem().and_then(|s| s.to_str()))?;
    let dir = output_path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let metadata = dir.symlink_metadata()?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "output directory must be a real directory with no group/other permissions",
        ));
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(output_path)?;
    let written = write_config(&mut file, plan, role, key).and_then(|()| file.sync_all());
    drop(file);
    if written.is_err() {
        let _ = std::fs::remove_file(output_path);
    }
    written
}

#[cfg(unix)]
fn write_config(out: &mut impl Write, plan: &Plan, role: Role, key: &str) -> io::Result<()> {
    match role {
        Role::Android => writeln!(
            out,
            "[Interface]\nPrivateKey = {key}\nAddress = {}/32\nIncludedApplications = {}\n\n[Peer]\nPublicKey = {}\nAllowedIPs = {}\nEndpoint = {}\nPersistentKeepalive = 25",
            plan.android_tunnel_ip,
            plan.package,
            plan.relay_public_key,
            plan.routes().join(", "),
            plan.relay_endpoint,
        ),
        Role::Relay => writeln!(
            out,
            "[Interface]\nPrivateKey = {key}\nAddress = {}/32\nListenPort = {}\n\n[Peer]\nPublicKey = {}\nAllowedIPs = {}/32",
            plan.relay_tunnel_ip,
            plan.relay_listen_port,
            plan.android_public_key,
            plan.android_tunnel_ip,
        ),
    }
}
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::{
        fs,
        os::unix::fs::{DirBuilderExt, PermissionsExt},
        path::{Path, PathBuf},
    };

    // Synthetic syntax fixtures; never used to establish a tunnel.
    const CLIENT_PRIVATE: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE=";
    const RELAY_PRIVATE: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAI=";
    const CLIENT_PUBLIC: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM=";
    const RELAY_PUBLIC: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ=";

    struct Fixture(PathBuf);
    impl Fixture {
        fn new(edit: impl FnOnce(&mut Value)) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "gameopt-wg-{}-{:?}",
                std::process::id(),
                std::thread::current().id()
            ));
            fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
            let mut spec = json!({
                "schema_version": 1, "package":"com.example.game",
                "relay_endpoint":"203.0.113.1:51820", "relay_listen_port":51820,
                "android_tunnel_ip":"10.66.0.2", "relay_tunnel_ip":"10.66.0.1",
                "android_public_key": CLIENT_PUBLIC, "relay_public_key": RELAY_PUBLIC,
                "destinations":["198.51.100.22", "192.0.2.17"]
            });
            edit(&mut spec);
            fs::write(dir.join("plan.json"), spec.to_string()).unwrap();
            for (name, key) in [("client.key", CLIENT_PRIVATE), ("relay.key", RELAY_PRIVATE)] {
                let path = dir.join(name);
                fs::write(&path, format!("{key}\n")).unwrap();
                fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
            }
            Self(dir)
        }
        fn call(&self, prefix: &[&str], paths: &[&str]) -> io::Result<String> {
            let mut args: Vec<OsString> = prefix.iter().map(OsString::from).collect();
            args.extend(paths.iter().map(|name| self.0.join(name).into_os_string()));
            invoke(&args)
        }
        fn read(&self, name: &str) -> String {
            fs::read_to_string(self.0.join(name)).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn invoke(args: &[OsString]) -> io::Result<String> {
        let mut out = Vec::new();
        run(args, &mut out)?;
        String::from_utf8(out).map_err(io::Error::other)
    }

    #[test]
    fn plan_is_public_only_without_applied_claim() {
        let f = Fixture::new(|_| {});
        let out = f.call(&["plan"], &["plan.json"]).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["applied"], false);
        assert_eq!(
            v["android_split_routes"],
            json!(["192.0.2.17/32", "198.51.100.22/32"])
        );
        assert!(!out.contains(CLIENT_PRIVATE));
        assert!(!f.0.join("alas-android.conf").exists());
    }

    #[test]
    fn renders_scoped_android_and_relay_configs_without_printing_secrets() {
        let f = Fixture::new(|_| {});
        let out = f
            .call(
                &["render", "android"],
                &["plan.json", "client.key", "alas-android.conf"],
            )
            .unwrap();
        assert!(!out.contains(CLIENT_PRIVATE));
        let android = f.read("alas-android.conf");
        assert!(android.contains(&format!("PrivateKey = {CLIENT_PRIVATE}")));
        assert!(android.contains(&format!("PublicKey = {RELAY_PUBLIC}")));
        assert!(android.contains("IncludedApplications = com.example.game"));
        assert!(android.contains("AllowedIPs = 192.0.2.17/32, 198.51.100.22/32"));
        assert!(!android.contains("0.0.0.0/0"));
        let out = f
            .call(
                &["render", "relay"],
                &["plan.json", "relay.key", "alas-relay.conf"],
            )
            .unwrap();
        assert!(!out.contains(RELAY_PRIVATE));
        let relay = f.read("alas-relay.conf");
        assert!(relay.contains(&format!("PrivateKey = {RELAY_PRIVATE}")));
        assert!(relay.contains(&format!("PublicKey = {CLIENT_PUBLIC}")));
        assert!(relay.contains("AllowedIPs = 10.66.0.2/32"));
        assert!(!relay.contains("IncludedApplications"));
        assert!(!relay.contains("PostUp"));
        assert_eq!(
            fs::metadata(f.0.join("alas-relay.conf"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        assert_eq!(
            f.call(
                &["render", "relay"],
                &["plan.json", "relay.key", "alas-relay.conf"]
            )
            .unwrap_err()
            .kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(f.read("alas-relay.conf"), relay);
    }

    #[test]
    fn firewall_fragment_has_no_default_route_or_secret() {
        let f = Fixture::new(|_| {});
        let out = invoke(&[
            OsString::from("firewall"),
            f.0.join("plan.json").into(),
            "alas-relay".into(),
            "eth0".into(),
        ])
        .unwrap();
        assert!(out.contains("table ip gameopt_wg"));
        assert!(out.contains("iifname \"alas-relay\" oifname \"eth0\" ip saddr 10.66.0.2 ip daddr @game_ips masquerade"));
        assert!(out.contains("iifname \"alas-relay\" drop"));
        assert!(!out.contains(CLIENT_PRIVATE));
    }

    #[test]
    fn rejects_route_injection_and_unprotected_secret_files() {
        let f = Fixture::new(|spec| spec["package"] = json!("com.example.game\nDNS = 1.1.1.1"));
        assert_eq!(
            f.call(&["plan"], &["plan.json"]).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        drop(f);
        let f = Fixture::new(|spec| spec["destinations"] = json!(["203.0.113.1"]));
        assert_eq!(
            f.call(&["plan"], &["plan.json"]).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        drop(f);
        let f = Fixture::new(|_| {});
        assert!(f
            .call(
                &["render", "relay"],
                &["plan.json", "relay.key", "../public.conf"]
            )
            .is_err());
        assert!(!f.0.parent().unwrap().join("public.conf").exists());
        fs::set_permissions(f.0.join("relay.key"), fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            f.call(
                &["render", "relay"],
                &["plan.json", "relay.key", "alas-relay.conf"]
            )
            .unwrap_err()
            .kind(),
            io::ErrorKind::PermissionDenied
        );
        assert!(!Path::new(&f.0.join("alas-relay.conf")).exists());
    }
}
