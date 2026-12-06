# 0005. Strict types on the Python files this fork adds

Status: accepted, 2026-12-06

## Decision

Python files this fork adds are type checked in strict mode, the same checker and rules as
Pylance strict. Upstream ALAS code is checked in basic mode and is never edited only to add
types, so upstream merges stay clean (ADR 0001).

The settings are `[tool.pyright]` in `pyproject.toml`, which Pylance reads, so the editor
and the check agree. Its `strict` list names the added files and directories.
`dev_tools/check_types.py` runs pyright (version pinned in the script) and:

- fails when a Python file added since the upstream base (`git merge-base HEAD
  upstream/master`) is not covered by `strict`;
- fails when a strict file has more errors of a rule than `dev_tools/pyright_baseline.json`
  records. The baseline holds the errors of files written before this rule and only
  shrinks; a file not in it must have none. Unresolved imports are not counted, since
  optional native and Windows-only modules are missing on some machines.

## How to comply

- Add each new Python file, or its new directory, to `strict` in the same commit.
- Annotate every function in it.
- Do not annotate upstream code to silence errors. Put new logic in a typed module, as
  `module/ocr/letters.py`, and keep the edit to the upstream file small and untyped.
- A strict file that has to call untyped upstream code, as tests of upstream classes do,
  turns off the three `reportUnknown*` rules it cannot satisfy with a
  `# pyright: reportUnknownMemberType=false, ...` comment at the top, with the reason.
- After fixing errors, record the smaller baseline:
  `uv run python dev_tools/check_types.py --update-baseline`. Never raise it to pass.

## Consequences

`dev_tools/check.sh py` runs the check. CI needs the full history (`fetch-depth: 0`) to find
the merge base, and fetches upstream master when there is no `upstream` remote.
