"""
Strict type check of the Python lines this fork changed (doc/governance ADR 0005).

Runs pyright, the checker behind Pylance, in strict mode on every Python file that differs
from the upstream ALAS commit this branch is based on. Only diagnostics that start on a
changed line count, so upstream lines are left alone and merges stay clean.

Lines changed before this check existed carry errors, recorded per file and rule in
dev_tools/pyright_baseline.json. The check fails when a file has more errors of a rule than
its baseline, so new code must type check and the baseline only shrinks. Files not in the
baseline, which includes every new file, must have none.

    uv run python dev_tools/check_types.py                    check
    uv run python dev_tools/check_types.py --list             also print every counted error
    uv run python dev_tools/check_types.py --update-baseline  record the current counts, after fixing errors

The upstream base is `git merge-base HEAD upstream/master`. Without an `upstream` remote, as
in CI, upstream master is fetched from GitHub first.
"""

import argparse
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, cast

ROOT = Path(__file__).resolve().parent.parent
PYRIGHT = 'pyright==1.1.414'
CONFIG = ROOT / 'dev_tools' / 'pyright_strict.json'
BASELINE = ROOT / 'dev_tools' / 'pyright_baseline.json'
UPSTREAM_URL = 'https://github.com/LmeSzinc/AzurLaneAutoScript.git'
HUNK = re.compile(r'^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@')


def git(*args: str) -> str:
    return subprocess.run(['git', *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def upstream_base() -> str:
    try:
        return git('merge-base', 'HEAD', 'upstream/master').strip()
    except subprocess.CalledProcessError:
        git('fetch', '--quiet', '--no-tags', UPSTREAM_URL, 'master')
        return git('merge-base', 'HEAD', 'FETCH_HEAD').strip()


def changed_lines(base: str) -> dict[str, set[int]]:
    """
    Returns:
        Path relative to the repository -> 1-based line numbers added or edited since base,
        for existing Python files. Untracked files count as all changed.
    """
    lines: dict[str, set[int]] = defaultdict(set)
    path = ''
    for line in git('diff', '-U0', '--no-color', '--diff-filter=AMR', base, '--', '*.py').splitlines():
        if line.startswith('+++ '):
            path = line[6:] if line.startswith('+++ b/') else ''
            continue
        match = HUNK.match(line)
        if match and path:
            start, count = int(match.group(1)), int(match.group(2) or 1)
            lines[path].update(range(start, start + count))
    for path in git('ls-files', '--others', '--exclude-standard', '--', '*.py').splitlines():
        count = len((ROOT / path).read_text(encoding='utf-8').splitlines())
        lines[path].update(range(1, count + 1))
    return {p: n for p, n in lines.items() if n and (ROOT / p).is_file()}


def pyright(files: list[str]) -> list[dict[str, Any]]:
    command = ['uvx', '--quiet', PYRIGHT, '--outputjson', '-p', str(CONFIG), *files]
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
    try:
        output = cast(dict[str, Any], json.loads(result.stdout))
        return cast(list[dict[str, Any]], output['generalDiagnostics'])
    except (json.JSONDecodeError, KeyError):
        sys.stderr.write(result.stdout + result.stderr)
        raise SystemExit('pyright did not run') from None


def errors_on_changed_lines(changed: dict[str, set[int]]) -> list[tuple[str, int, str, str]]:
    """
    Returns:
        (path, line, rule, message) of each error that starts on a changed line.
    """
    errors: list[tuple[str, int, str, str]] = []
    for diagnostic in pyright(sorted(changed)):
        if diagnostic['severity'] != 'error':
            continue
        path = Path(str(diagnostic['file'])).resolve().relative_to(ROOT).as_posix()
        line = int(diagnostic['range']['start']['line']) + 1
        if line not in changed.get(path, set()):
            continue
        rule = str(diagnostic.get('rule', 'error'))
        message = str(diagnostic['message']).splitlines()[0]
        errors.append((path, line, rule, message))
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--list', action='store_true', help='print every error on a changed line')
    parser.add_argument('--update-baseline', action='store_true', help='record the current error counts')
    args = parser.parse_args()

    changed = changed_lines(upstream_base())
    errors = errors_on_changed_lines(changed) if changed else []
    counts = Counter((path, rule) for path, _, rule, _ in errors)

    if args.update_baseline:
        baseline: dict[str, dict[str, int]] = defaultdict(dict)
        for (path, rule), count in sorted(counts.items()):
            baseline[path][rule] = count
        BASELINE.write_text(json.dumps(baseline, indent=2, sort_keys=True) + '\n', encoding='utf-8')
        print(f'Baseline: {len(errors)} errors in {len(baseline)} files')
        return 0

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
    print(f'{len(errors)} type errors on changed lines of {len(changed)} files, {len(over)} over the baseline')
    return 1 if over else 0


if __name__ == '__main__':
    sys.exit(main())
