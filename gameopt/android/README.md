# GameOpt Android companion (Kotlin)

An optional Android app for a MuMu guest. It imports the Android profile from
`gameopt tunnel render android` and starts or stops **one** WireGuard tunnel using
the upstream [WireGuard tunnel library](https://github.com/WireGuard/wireguard-android).
It is an alternative to the official app, not a replacement for the Rust controller
or Linux relay. There is no custom VPN protocol, remote toggle, or always-on startup.

## Build

Install JDK 17, Gradle 8.13 and Android SDK Platform 36. From the repository root:

```sh
gradle --no-daemon -p gameopt/android testDebugUnitTest assembleDebug
```

Use `connectedDebugAndroidTest` with an Android test device to check the upstream
parser against the Rust renderer’s profile shape. CI compiles the device test but
does not start an emulator.

The `gameopt-android-debug` CI artifact contains a debug APK with its checksum
and source revision, not a signed production release. The minimum Android
version is 8.0 (API 26). Verify the APK's checksum before manual installation.

## Run in a MuMu test guest

1. Prepare and confirm your own relay and scoped Android profile with
   the [WireGuard operator guide](../deploy/wireguard/README.md). Install the
   intended game package in the guest. Do not import a full-device VPN profile.
2. Disconnect any other VPN in the guest. Open **GameOpt**, select **Import local
   WireGuard profile**, and verify the exact app ID, relay address and route count.
   The input requires one included app, one relay with a literal IPv4 endpoint,
   one private local IPv4 /32, and 1–32 IPv4 /32 destinations. IPv6, exclusions,
   default routes and custom DNS are rejected. Cancel is available while the file is being read.
   Imports time out after 15 seconds; a cancelled or expired read cannot replace
   the currently loaded profile; the last successful import remains available. A file provider may ignore cancellation, so
   use a locally stored file if the app reports that its bounded readers are busy.
3. Select **Connect relay** and grant Android's system VPN consent. **Relay
   enabled** means the VPN interface was brought up, not that a handshake succeeded.
   Check handshake and transfer on your relay and confirm an untargeted app
   stays off the tunnel. Test the intended in-game flow and measure direct and
   relayed runs independently.
4. Select **Disconnect relay** and confirm the Android VPN indicator disappears
   and the game can connect directly. Then **Clear imported profile**.
   Never run both GameOpt and the official WireGuard app as active VPNs.
   GameOpt keeps the imported configuration in process memory; your source file
   still contains a private key and remains your responsibility. Do not email,
   log or commit it.

## Source map

- `domain/ProfileScope.kt`: pure app/destination scope policy and safe display summary.
- `wireguard/Profiles.kt`: capped local file import through the upstream parser;
  no raw parser diagnostics or configuration shown.
- `wireguard/Session.kt`: serialized tunnel commands and process-local state.
- `MainActivity.kt`: platform file picker, Android VPN consent, and operator actions.

APK build and static validation do not establish real MuMu compatibility, handshake,
IPv6 handling outside the tunnel, or improvements in game latency or memory usage.
