# GameOpt WireGuard pilot

This is an **opt-in IPv4 split tunnel** for one Android app, one client and an
operator-owned Linux relay. GameOpt renders configuration; the official Android
app owns the VPN, and official WireGuard and nftables tools run on the relay.
ALAS does not start, persist, or recover this tunnel. Keep the direct connection
as the baseline. Do not apply this procedure to a shared gateway.

## Prepare the keys and public plan

1. Use a dedicated, operator-owned relay running WireGuard, nftables and approved
   IPv4 forwarding. Reserve an unused interface name, UDP listener and tunnel
   addresses. Identify the actual outbound interface (`ip route get <destination>`);
   keep the management interface and existing firewall configuration untouched.
2. On the relay, generate its key locally in a private Linux directory. For
   example, after `mkdir -m 700 "$HOME/gameopt-wg"`:

   ```sh
   cd "$HOME/gameopt-wg"
   (umask 077; set -C; wg genkey > relay.key && wg pubkey < relay.key > relay.pub)
   ```

   Prefer generating the Android key **inside the official WireGuard app**:
   create a new tunnel from scratch, then copy only its public key for the plan.
   Leave the tunnel off. The optional import path below requires explicit export
   or generation of a client private key in a private Linux/WSL directory. Never
   send private keys or complete configs in chat, tickets or Git.
3. Copy [plan.example.json](plan.example.json), replace every placeholder, and
   validate with `gameopt tunnel plan plan.json`. Specify the **exact installed
   package** for your Azur Lane region. Choose only destination IPv4 addresses
   verified for your intended route; do not guess ranges, capture game packets,
   or rely on an example address. Confirm no address collides with your networks.
   The profile deliberately does not capture DNS, IPv6, other destinations, or
   other apps. DNS changes or CDN address rotation require a fresh plan.
4. Compare public keys with `wg pubkey < relay.key` and the WireGuard Android
   interface's displayed public key. GameOpt validates key syntax only, not key
   pairing. The public endpoint UDP port may differ from the relay's listen port
   only if you explicitly configured that mapping.

## Prepare and enable the relay

Commands below assume the validated plan is `plan.json`, the reserved interface
is `alas-relay`, and the **verified** egress interface is `eth0`. Replace
`eth0` if needed. Run from the private directory on the relay:

```sh
gameopt tunnel render relay plan.json relay.key alas-relay.conf
gameopt tunnel firewall plan.json alas-relay eth0 > alas-relay.nft
sudo nft -c -f alas-relay.nft
```

Review the generated dedicated `ip gameopt_wg` table. It drops input from the
tunnel interface and allows only the declared client and destinations through
that interface, with tracked return traffic and scoped source NAT. It does not
flush the existing firewall or open the WireGuard's UDP port. Before the next
commands, use your existing firewall and cloud security group to explicitly
allow the selected WireGuard UDP ingress and narrow forwarding. Other base
chains can still drop authorized traffic. Confirm that forwarding is already
approved and enabled on this dedicated relay (`sysctl net.ipv4.ip_forward`).
Stop if `gameopt_wg` already exists, interface name is in use, or any of those
prerequisites are unclear. Do not start the interface until the scoped firewall
is installed.

```sh
sudo nft -f alas-relay.nft
sudo wg-quick up "$PWD/alas-relay.conf"
sudo wg show alas-relay latest-handshakes
sudo wg show alas-relay transfer
```

If startup fails, confirm whether the dedicated interface exists. Tear it down if
needed; delete only the table this attempt created. Do not flush nftables.

## Enable on Android

Use the official WireGuard app's standard Android userspace VPN backend,
not a rooted/kernel backend. Do not enable Always-on VPN, Block connections
without VPN, or remote-control intents for this pilot.

- **Preferred: no exported Android secret.** Open the disabled tunnel created
  earlier. Set interface `Address` to the Android tunnel IPv4 address with
  `/32`; leave DNS empty. Set the app inclusion list to exactly the verified
  Azur Lane package. Add one peer with the relay public key, UDP endpoint,
  comma-separated `/32` routes from `gameopt tunnel plan`, and optional
  25-second persistent keepalive.
- **Optional import:** in your own mode-0700 directory **on the Linux/WSL
  filesystem**, run
  `gameopt tunnel render android plan.json android.key alas-android.conf`.
  Render is disabled on native Windows rather than relying on an inherited
  ACL. Both the input key and freshly created config must be private, and
  existing files are never overwritten. Import the config with the official
  app's **Import from file** picker using a trusted local transfer. Remove
  transfer copies immediately; handle the retained config as a credential.
  Keep only one copy of the tunnel in the app.

In either case, review **included apps**, peer key and exact routes in the app
before toggling on. Android must present normal VPN consent on first use; do
not bypass it. Before benchmarking, check handshake time and transfer counts
on your own relay. Exercise the intended Azur Lane action, then verify another
app still uses its prior route. If no traffic crosses the relay, the game may
not use the supplied destination. Host TCP probes do not measure this per-app
guest path. Do not claim network acceleration from a handshake.

## Return to direct

Toggle the tunnel **off** in the official Android app, confirm VPN status is
off, and rerun the same game action directly. This reconnects existing
sessions when necessary; it is not seamless failover. If the relay is no
longer needed, from the relay's private directory:

```sh
sudo wg-quick down "$PWD/alas-relay.conf"
sudo nft delete table ip gameopt_wg
```

Remove only the ingress/forwarding allowances you introduced, using your prior
firewall process. Never delete an existing management rule or globally disable
forwarding. Revoke the abandoned peer if the client or private key is lost.

The official Android remote-control receiver is intentionally not called:
it requires the app's remote-control opt-in **and** the Android
`CONTROL_TUNNELS` permission on the sender. Broadcasting as a stock ADB
shell is not a supported replacement for those conditions and does not
prove tunnel state.

References: [WireGuard quick start](https://www.wireguard.com/quickstart/),
[wg-quick manual](https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg-quick.8),
[released Android interface parser](https://git.zx2c4.com/wireguard-android/tree/tunnel/src/main/java/com/wireguard/config/Interface.java?h=1.0.20250523&id=0350b801b6bfe2d910ee25a7af3bc465dbcea14a),
[Android userspace VPN backend](https://github.com/WireGuard/wireguard-android/blob/master/tunnel/src/main/java/com/wireguard/android/backend/GoBackend.java),
[remote-control settings and actions](https://git.zx2c4.com/wireguard-android/tree/ui/src/main/java/com/wireguard/android/model/TunnelManager.kt?h=1.0.20260102&id=3b6ab660a94ef563be25e50804951feda26bc30a)
and [receiver permission](https://github.com/WireGuard/wireguard-android/blob/master/ui/src/main/AndroidManifest.xml).

The optional [GameOpt Kotlin companion](../../android/README.md) can import the same Android profile instead of the official app. Do not enable both VPNs at once.
