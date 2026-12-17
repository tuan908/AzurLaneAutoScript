#!/usr/bin/env bash
# Repackage a tested portable ZIP using the Windows Inno Setup compiler.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

compiler="${INNO_ISCC:?Set INNO_ISCC to the WSL path of ISCC.exe}"
archive="$(realpath -e -- "${1:-/mnt/d/alas-modernize/alas-portable-windows-x64.zip}")"
output_dir="$(dirname -- "$archive")"
work="$(mktemp -d -- "$output_dir/.alas-setup-XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
mkdir -- "$work/bundle"

tar.exe -xf "$(wslpath -w "$archive")" -C "$(wslpath -w "$work/bundle")"
"$compiler" "/DBundleDir=$(wslpath -w "$work/bundle")" "/O$(wslpath -w "$work")" "$(wslpath -w "$PWD/setup.iss")"
output="$output_dir/ALAS-Modernize-Setup-x64.exe"
mv -T -- "$work/ALAS-Modernize-Setup-x64.exe" "$output"
printf 'Built %s\n' "$output"
