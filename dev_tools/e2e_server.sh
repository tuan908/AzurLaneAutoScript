#!/usr/bin/env bash
# Serves a disposable copy of ALAS for the dashboard end-to-end tests:
# dashboard/playwright.config.ts starts it and stops it with SIGTERM.
#
#   dev_tools/e2e_server.sh [port]     default 22368
#
# The copy has the tracked files the server needs (module, config templates, deploy,
# dev_tools), a fresh dashboard build and alasd, so the tests can create profiles and edit
# configs without touching this checkout. No local config comes along: no deploy.yaml
# (password), no profiles. Workers are dev_tools/fake_worker.py; the config sidecar is real.
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
port=${1:-22368}
export PATH="$HOME/.local/go/bin:$HOME/.bun/bin:$PATH"

root=$(mktemp -d "${TMPDIR:-/tmp}/alas-e2e.XXXXXX")
cleanup() { rm -rf -- "$root"; }
trap cleanup EXIT

python="$repo/.venv/bin/python"
[[ -x "$python" ]] || python="$repo/.venv/Scripts/python.exe"
[[ -x "$python" ]] || { echo "No Python in $repo/.venv: run uv sync" >&2; exit 1; }

# Tracked files only, from the working tree, so uncommitted changes are what gets tested
git -C "$repo" ls-files -z -- module config deploy dev_tools ':(glob)*.py' |
    (cd "$repo" && xargs -0 cp --parents -t "$root")
mkdir -p "$root/dashboard"
cp "$repo/dashboard/openapi.json" "$root/dashboard/"

echo "Building alasd and the dashboard into $root" >&2
(cd "$repo/alasd" && go build -o "$root/alasd" ./cmd/alasd)
(cd "$repo/dashboard" && node_modules/.bin/vite build --logLevel warn --outDir "$root/dashboard/dist" --emptyOutDir)

# Not exec: the EXIT trap removes the copy after alasd stops
"$root/alasd" --port "$port" --root "$root" --python "$python" --fake-workers &
server=$!
trap 'kill -TERM "$server" 2>/dev/null' TERM INT
wait "$server" || true
wait "$server" 2>/dev/null || true
