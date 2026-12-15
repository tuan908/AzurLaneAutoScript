#!/usr/bin/env bash
# Every check of the code this fork owns, in one command (doc/governance ADR 0004).
# CI runs it too (.github/workflows/check.yml). Exit code 0 means all passed.
#
#   dev_tools/check.sh            all checks
#   dev_tools/check.sh go py ui gameopt gameopt-contract   only some groups
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
export PATH="$HOME/.local/go/bin:$HOME/.local/bin:$HOME/.bun/bin:$PATH"

groups=("$@")
[[ $# -eq 0 ]] && groups=(go py ui gameopt gameopt-contract)

step() { printf '\n== %s\n' "$*"; }

for group in "${groups[@]}"; do
    case "$group" in
    go)
        step "alasd: gofmt, vet and golangci-lint (Linux and Windows), tests with the race detector"
        (
            cd alasd
            unformatted=$(gofmt -l .)
            if [[ -n "$unformatted" ]]; then
                printf 'Run gofmt -w on:\n%s\n' "$unformatted" >&2
                exit 1
            fi
            go vet ./...
            GOOS=windows go vet ./...
            # Rules in alasd/.golangci.yml; the version is pinned here, like ruff's. Built for
            # this machine once, then pointed at each target (GOOS=windows go run would build
            # a Windows binary of the linter itself).
            lint_bin="${XDG_CACHE_HOME:-$HOME/.cache}/alas-tools/golangci-lint-v2.15.0"
            [[ -x "$lint_bin/golangci-lint" ]] ||
                GOBIN="$lint_bin" go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.15.0
            "$lint_bin/golangci-lint" run ./...
            GOOS=windows "$lint_bin/golangci-lint" run ./...
            go test -race -count=1 ./...
        )
        ;;
    py)
        step "Python: lock and requirements.txt up to date, ruff on owned code, strict types on added files, tests"
        uv lock --check
        if ! uv export -q --frozen --no-dev --no-hashes --no-annotate --no-header \
            | diff -u <(grep -v '^#' requirements.txt) - >&2; then
            echo "requirements.txt is stale: regenerate it with the command at its top" >&2
            exit 1
        fi
        uvx ruff@0.17.6 check .
        # Strict pyright on the files this fork added, against a shrinking baseline (ADR 0005)
        uv run python dev_tools/check_types.py
        # tests/island*: need the screenshot collection, which is not in the repository
        uv run pytest -q -p no:cacheprovider tests/control tests/ocr tests/device tests/os \
            tests/shop_event tests/equipment tests/meowfficer tests/testing tests/dev_tools tests/dorm tests/campaign \
            tests/test_performance_paths.py
        ;;
    ui)
        step "dashboard: types, lint, format, unit, architecture and component tests, end-to-end tests"
        (
            cd dashboard
            bun install --frozen-lockfile >/dev/null
            generated=$(mktemp)
            trap 'rm -f -- "$generated"' EXIT
            bunx openapi-typescript openapi.json --output "$generated" >/dev/null
            if ! diff -q "$generated" src/api/generated.ts >/dev/null; then
                echo "src/api/generated.ts is stale: run bun run gen:api" >&2
                exit 1
            fi
            bun run check
            # Chromium for the component tests (Vitest browser mode) and the end-to-end tests
            bunx playwright install chromium >/dev/null
            bun run test
            # Against a disposable ALAS copy with fake workers (dev_tools/e2e_server.sh)
            bun run test:e2e
        )
        ;;
    gameopt)
        step "gameopt: formatting, Clippy, tests and release build"
        (
            cd gameopt
            cargo fmt --all --check
            cargo clippy --locked --all-targets -- -D warnings
            cargo test --locked
            cargo build --locked --release
        )
        ;;
    gameopt-contract)
        step "gameopt: test the native CLI against the authenticated alasd API"
        gameopt_bin="$PWD/gameopt/target/release/gameopt"
        if [[ ! -x "$gameopt_bin" ]]; then
            echo "Build GameOpt first: dev_tools/check.sh gameopt" >&2
            exit 1
        fi
        (cd alasd && ALAS_GAMEOPT_TEST_BINARY="$gameopt_bin" go test -count=1 ./internal/api -run '^TestGameOptRecoveryCLI$')
        ;;
    *)
        printf 'Unknown group %s (go, py, ui, gameopt, gameopt-contract)\n' "$group" >&2
        exit 2
        ;;
    esac
done
step "All checks passed"
