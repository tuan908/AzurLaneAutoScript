# 0005. Strict types on every changed Python line

Status: accepted, 2026-12-06

## Decision

Every Python line this fork adds or edits must pass pyright in strict mode, the same
checker and rules as Pylance strict in the editor. `dev_tools/check_types.py` runs pyright
(version pinned in the script, settings in `dev_tools/pyright_strict.json`) on each file
that differs from the upstream ALAS commit the branch is based on
(`git merge-base HEAD upstream/master`), and counts only the errors that start on a changed
line. Untouched upstream lines are not checked, so upstream code keeps its style (ADR 0001).

Lines changed before this rule carry errors, recorded per file and rule in
`dev_tools/pyright_baseline.json`. The check fails when a file has more errors of a rule
than its baseline. Files not in the baseline, every new file among them, must have none.

## How to comply

- Annotate the parameters and return type of every function you add or change.
- When a changed line calls untyped upstream code and gets an `Unknown` type, annotate the
  signature of that upstream function (only its `def` line becomes a changed line), or put
  the logic in a small typed module, as `module/ocr/letters.py`.
- In files with `from module.base.utils import *`, pyright reads `np` as `Unknown`; use
  `NDArray[Any]` in annotations there, or move numpy code to a module that imports numpy
  itself.
- After fixing errors in a file, record the smaller baseline:
  `uv run python dev_tools/check_types.py --update-baseline`. Never raise it to pass.

## Consequences

The baseline only shrinks. `dev_tools/check.sh py` runs the check; CI needs the full history
(`fetch-depth: 0`) to find the merge base, and fetches upstream master when there is no
`upstream` remote.
