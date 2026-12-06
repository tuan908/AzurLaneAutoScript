"""
Strict type check of the Python files this fork added (doc/governance ADR 0005).

The settings live in `[tool.pyright]` of pyproject.toml, so Pylance shows the same errors in
the editor: files listed in `strict` are checked in strict mode, upstream ALAS code in basic
mode. This script runs pyright, the checker behind Pylance, on the strict files and:

- fails when a Python file added since the upstream base is not covered by `strict`;
- fails when a strict file has more errors of a rule than dev_tools/pyright_baseline.json
  records. The baseline holds the errors of files written before this check; it only
  shrinks, and a file not in it must have none.

Unresolved imports are not counted: optional native and Windows-only modules are missing on
some machines.

    uv run python dev_tools/check_types.py                    check
    uv run python dev_tools/check_types.py --list             also print every counted error
    uv run python dev_tools/check_types.py --update-baseline  record the current counts, after fixing errors

The upstream base is `git merge-base HEAD upstream/master`. Without an `upstream` remote, as
in CI, upstream master is fetched from GitHub first.
"""

import argparse
import json
import subprocess
import sys
import tomllib
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, cast

ROOT = Path(__file__).resolve().parent.parent
PYRIGHT = 'pyright==1.1.414'
BASELINE = ROOT / 'dev_tools' / 'pyright_baseline.json'
UPSTREAM_URL = 'https://github.com/LmeSzinc/AzurLaneAutoScript.git'
# Depend on the machine, see the module docstring
IGNORED_RULES = {'reportMissingImports', 'reportMissingModuleSource', 'reportMissingTypeStubs'}


def git(*args: str) -> str:
    return subprocess.run(['git', *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def upstream_base() -> str:
    try:
        return git('merge-base', 'HEAD', 'upstream/master').strip()
    except subprocess.CalledProcessError:
        git('fetch', '--quiet', '--no-tags', UPSTREAM_URL, 'master')
        return git('merge-base', 'HEAD', 'FETCH_HEAD').strip()


def added_files(base: str) -> list[str]:
    """
    Returns:
        Tracked Python files that do not exist in the upstream base.
    """
    output = git('diff', '--name-only', '--diff-filter=A', base, '--', '*.py')
    return [path for path in output.splitlines() if (ROOT / path).is_file()]


def strict_entries() -> list[str]:
    pyproject = tomllib.loads((ROOT / 'pyproject.toml').read_text(encoding='utf-8'))
    return [str(entry).rstrip('/') for entry in pyproject['tool']['pyright']['strict']]


def is_strict(path: str, entries: list[str]) -> bool:
    return any(path == entry or path.startswith(entry + '/') for entry in entries)


def pyright(paths: list[str]) -> list[dict[str, Any]]:
    command = ['uvx', '--quiet', PYRIGHT, '--outputjson', *paths]
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
    try:
        output = cast(dict[str, Any], json.loads(result.stdout))
        return cast(list[dict[str, Any]], output['generalDiagnostics'])
    except (json.JSONDecodeError, KeyError):
        sys.stderr.write(result.stdout + result.stderr)
        raise SystemExit('pyright did not run') from None


def strict_errors(entries: list[str]) -> list[tuple[str, int, str, str]]:
    """
    Returns:
        (path, line, rule, message) of each counted error in the strict files.
    """
    errors: list[tuple[str, int, str, str]] = []
    for diagnostic in pyright(entries):
        rule = str(diagnostic.get('rule', 'error'))
        if diagnostic['severity'] != 'error' or rule in IGNORED_RULES:
            continue
        path = Path(str(diagnostic['file'])).resolve().relative_to(ROOT).as_posix()
        line = int(diagnostic['range']['start']['line']) + 1
        message = str(diagnostic['message']).splitlines()[0]
        errors.append((path, line, rule, message))
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--list', action='store_true', help='print every counted error')
    parser.add_argument('--update-baseline', action='store_true', help='record the current error counts')
    args = parser.parse_args()

    entries = strict_entries()
    missing = [path for path in added_files(upstream_base()) if not is_strict(path, entries)]
    for path in missing:
        print(f'{path}: added by this fork but not in [tool.pyright] strict of pyproject.toml', file=sys.stderr)

    errors = strict_errors(entries)
    counts = Counter((path, rule) for path, _, rule, _ in errors)

    if args.update_baseline:
        baseline: dict[str, dict[str, int]] = defaultdict(dict)
        for (path, rule), count in sorted(counts.items()):
            baseline[path][rule] = count
        BASELINE.write_text(json.dumps(baseline, indent=2, sort_keys=True) + '\n', encoding='utf-8')
        print(f'Baseline: {len(errors)} errors in {len(baseline)} files')
        return 1 if missing else 0

    recorded = cast(dict[str, dict[str, int]], json.loads(BASELINE.read_text(encoding='utf-8')))
    over = {key for key, count in counts.items() if count > recorded.get(key[0], {}).get(key[1], 0)}
    shrunk = sum(
        count - counts[(path, rule)]
        for path, rules in recorded.items()
        for rule, count in rules.items()
        if counts[(path, rule)] < count
    )

    for path, line, rule, message in errors:
        if args.list or (path, rule) in over:
            print(f'{path}:{line}: {message} ({rule})')
    for path, rule in sorted(over):
        allowed = recorded.get(path, {}).get(rule, 0)
        print(f'{path}: {counts[(path, rule)]} {rule}, baseline allows {allowed}', file=sys.stderr)
    if shrunk:
        print(f'{shrunk} errors fewer than the baseline, record it with --update-baseline')
    print(f'{len(errors)} strict type errors, {len(over)} over the baseline, {len(missing)} files not strict')
    return 1 if over or missing else 0


if __name__ == '__main__':
    sys.exit(main())
