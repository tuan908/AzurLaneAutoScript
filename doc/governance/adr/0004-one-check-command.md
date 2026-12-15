# 0004. One command runs every check

Status: accepted, 2026-11-28

## Decision

`dev_tools/check.sh` is the only entry point for verification, locally and in CI
(`.github/workflows/check.yml`, on this fork's own branches). It runs:

- `alasd`: `gofmt` (fails on unformatted files), `go vet` and `golangci-lint` (rules in
  `alasd/.golangci.yml`, version pinned in the script) for Linux and Windows, all tests
  with the race detector. The tests include the API contract (ADR 0002), the Python/Go
  protocol and the package rules (ADR 0003).
- Python: `ruff` on the owned paths listed in `pyproject.toml` (upstream code is excluded,
  ADR 0001), and the test suites that run without the screenshot collection.
- Dashboard: types, `oxlint`, `oxfmt`, unit tests in Node (including the architecture
  test), component tests in Chromium (Vitest browser mode), and the Playwright
  end-to-end tests against a disposable server (`dev_tools/e2e_server.sh`).

- GameOpt: Rust format, Clippy, tests and release build. A Windows job also runs the native
  platform fixtures via this same entry point. A Linux contract check exercises the compiled
  GameOpt recovery command against the authenticated ALAS API.

Groups can run alone: `dev_tools/check.sh go`, `py`, `ui`, `gameopt`, `gameopt-contract` (after building GameOpt).

## Consequences

A new kind of check is added to this script, not run by hand. Cross-language fixtures
(`tests/control/fixtures/`) are run from both sides' suites, so the one command covers them.
