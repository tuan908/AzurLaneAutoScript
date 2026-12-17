# Portable ALAS for Windows x64

If you have `ALAS-Modernize-Setup-x64.exe`, run it and leave **Open ALAS
dashboard** checked when you click Finish. To open it again, choose **ALAS
Modernize** from the Start menu.

Extract the ZIP to a writable directory and open `alasd.exe`. Open
`http://127.0.0.1:22267/dashboard/` after the server starts. The executable
serves the bundled dashboard and uses the private Python and ADB under
`toolkit/`. The emulator runs separately in the Windows user session.

Use Ctrl+C in the server window for a graceful shutdown. To upgrade, stop the
server, extract the new ZIP into a fresh folder, and copy your profile JSON
files and any `deploy.yaml` or `control.yaml` from the previous `config/`.
Copy `log/` if you want to keep the old logs. If you customized absolute
executable paths in `deploy.yaml`, update them for the new folder.

## Build from WSL

Run `bash deploy/Windows/build-portable.sh` from the checkout. The default
output is `/mnt/d/alas-modernize/alas-portable-windows-x64.zip`. Pass a
different output path on a Windows drive if needed. The build uses Go, Bun,
uv, curl, rsync, zip, and unzip. Set `WINDOWS_UV` to the WSL path of a
Windows `uv.exe` if it lives outside the default installation.

To include the optional native screenshot accelerator, run `native/build.sh`
first. The builder includes the resulting `alas_native.pyd` when present.

To build the installer from the ZIP, set `INNO_ISCC` to the WSL path of
Inno Setup's `ISCC.exe`, then run `bash deploy/Windows/build-setup.sh`.
