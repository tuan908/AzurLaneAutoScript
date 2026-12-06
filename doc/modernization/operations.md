# Run the control server on Windows

From the repository root in WSL, run the sync script with Git, Bun and rsync installed:

```sh
bash deploy/Windows/sync-from-wsl.sh
```

It builds the dashboard, records and stops running profiles, and syncs tracked source
files to `D:\alas-modernize`. It then starts the server with `start-control.vbs` and
resumes the same profiles. Automatic restart requires the installed Windows toolkit
and a local control API without a password.

Pass an alternate WSL path such as `/mnt/d/AnotherAlas` to update a different installation.
Pass the control port as the second argument if that installation uses a port other than
22267. Replaced files are backed up beside the installation. Local configuration, logs,
toolkit and Git metadata are preserved. Files deleted from source stay in the target.

For a manual launch, double-click `start-control.vbs` in File Explorer.
Startup output goes to `log/control-launch.log`.

Open [ALAS Control Center](http://127.0.0.1:22267/dashboard/). The batch file builds missing
dashboard assets if Bun is available. Run the sync script again after a code update.
For a visible diagnostic launch or to start
a specific profile, use `start-control.bat` with `--port 22367` or `--run profile-name` as needed.
Press Ctrl+C in a visible launcher window for a graceful shutdown. For a manual hidden launch,
stop any running profiles from the dashboard before ending the server in Task Manager. Closing the browser leaves the
worker running. The headless server honors the ALAS deploy password and startup profiles.
The API uses the password as a bearer token when configured. The launcher always binds to
127.0.0.1. The PyWebIO GUI (`gui.py`) and its updater are gone; the dashboard is the only UI.

The legacy Docker, Compose and Electron launchers are retired on this fork. Their
entry points direct users to the maintained Windows launcher. Use the upstream
installation if you depend on those legacy launchers.

`start-control.bat` runs `uv sync` and then `alasd\bin\alasd.exe`, the Go control server.
Build it in WSL with `alasd/build.sh`; `deploy/Windows/sync-from-wsl.sh` builds and copies it.

`native/build.sh` builds `alas_native` (Rust, PyO3) into the ALAS root as `alas_native.pyd`
for Windows (cross-built with zig) and `alas_native.abi3.so` for Linux. It is optional: every
caller falls back to Python. Today it only holds the LZ4 decoder of aScreenCap (3 ms instead of
43 ms per 720p frame); the profiling behind that choice is at the top of `native/src/lib.rs`.
Needs Rust with the `x86_64-pc-windows-gnu` target, `maturin` (`uv tool install maturin`) and zig.

## Optional Windows startup task

In the Windows user session that runs MuMu, run these commands from the installed ALAS folder.
Registration uses the hidden launcher with a logon trigger, retry on failure and an ignore-new policy. The first
run starts at the next login. To start sooner, use Run in Task Scheduler.

```powershell
.\deploy\Windows\register-control-task.ps1
.\deploy\Windows\register-control-task.ps1 -Unregister
```

To upgrade, stop the scheduled task, update the checkout and built dashboard, then start the
task again. Keep the working directory, profile configs and toolkit together.

## Diagnostics and soak

The server log (`log/control-launch.log` for the hidden launcher) has one line per event,
with its details as `key=value` attributes. Pass `--log-format json` for one JSON object per
line, and `--log-level debug` to also see every API call that succeeded; the default `info`
shows the failed ones, the writes and the slow reads. API lines carry `request_id`, the
`X-Request-Id` the dashboard sent: a failure in the browser console starts with the same ID.

Use the Health tab or `GET /api/v1/health/details` for the server, log queue, instance
state and counters. The rollout still needs the two original 72-hour baseline runs and a
72-hour run with MuMu on this build. Keep each probe CSV and record when the browser closes,
the renderer blanks, devices disconnect or a worker stops. The probe can sample HTTP status
and latency on an isolated no-password control server with:

```bat
.venv\Scripts\python.exe dev_tools\soak_probe.py --url http://127.0.0.1:22267/api/v1/health/details --out log\soak-final.csv --interval 60 --duration 259200
```

The probe includes the `alasd` process, its Python sidecar and its workers. On
Windows, Python subprocesses behind the virtual environment redirector appear
as descendant rows, and each worker is counted once.

## Fake-worker browser smoke

The browser tests are part of `dev_tools/check.sh` (and CI). Playwright starts
`dev_tools/e2e_server.sh`, which serves a disposable copy of this checkout: the tracked
module, config templates and deploy files, a fresh dashboard build and alasd with
`--fake-workers` (`dev_tools/fake_worker.py` instead of Alas; the config sidecar is the
real one). The tests create profiles in that copy, which is removed afterwards. No local
config comes along. From `dashboard/` in WSL:

```sh
bunx playwright install chromium
bun run test:e2e
```

To run them against a server of your own instead, set `ALAS_E2E_BASE`, e.g.
`ALAS_E2E_BASE=http://127.0.0.1:22368 bun run test:e2e`.
