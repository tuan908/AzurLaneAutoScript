#!/usr/bin/env bash
# Build under WSL using Windows uv to install the locked dependencies.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

output="$(realpath -m -- "${1:-/mnt/d/alas-modernize/alas-portable-windows-x64.zip}")"
windows_uv="${WINDOWS_UV:-/mnt/d/alas-modernize/toolkit/uv/uv.exe}"
test -f "$windows_uv"
work="$(mktemp -d -- "$(dirname -- "$output")/.alas-portable-XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
bundle="$work/bundle"
runtime="$bundle/toolkit"
mkdir -p -- "$runtime" "$work/alasd"

python_version=3.15.2
python_zip="$work/python.zip"
curl --fail --silent --show-error --location --output "$python_zip" \
    "https://www.python.org/ftp/python/$python_version/python-$python_version-embed-amd64.zip"
printf '%s  %s\n' d012f3aa29cf07436dae8aea1fec0fd195c2612a0b059b1f915ae0afb9ad1f62 "$python_zip" | sha256sum --check
unzip -q "$python_zip" -d "$runtime"
# Resolve the ALAS modules and wheel .pth files relative to the private interpreter.
printf '%s\n' python315.zip . .. 'Lib\site-packages' 'import site' > "$runtime/python315._pth"
uv export --locked --no-dev --no-annotate --no-header --output-file "$work/requirements.txt" >/dev/null
"$windows_uv" pip sync --require-hashes --link-mode copy \
    --python "$(wslpath -w "$runtime/python.exe")" \
    --target "$(wslpath -w "$runtime/Lib/site-packages")" \
    "$(wslpath -w "$work/requirements.txt")"

git ls-files -z -- LICENSE alas.py assets bin campaign deploy module submodule \
    dashboard/openapi.json dev_tools/fake_worker.py 'config/template*.json' 'config/deploy.template*.yaml' \
    | rsync -a --from0 --files-from=- -- ./ "$bundle/"
if [[ -f alas_native.pyd ]]; then
    cp -- alas_native.pyd "$bundle/"
fi
cp -- doc/modernization/portable-windows.md "$bundle/"

(
    cd dashboard
    bun install --frozen-lockfile
    bun run build
)
cp -R -- alasd/cmd alasd/internal alasd/go.mod alasd/go.sum "$work/alasd/"
cp -R -- dashboard/dist "$work/alasd/cmd/alasd/dashboard-dist"
(
    cd "$work/alasd"
    CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w" \
        -tags portable -o "$bundle/alasd.exe" ./cmd/alasd
)
(
    cd "$bundle"
    ./toolkit/python.exe -c 'import av, cv2, scipy, win32api, win32com.client; import module.control.sidecar'
    ./toolkit/Lib/site-packages/adbutils/binaries/adb.exe version
    zip -q -r "$work/portable.zip" .
)
mv -T -- "$work/portable.zip" "$output"
printf 'Built %s\n' "$output"
