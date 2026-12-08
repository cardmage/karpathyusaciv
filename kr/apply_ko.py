"""Apply the Korean UI translation patches (kr/patches/ko/*.json) to a site folder, and check them.

Each patch file is a JSON list of {"file": "js/ui/cityPanel.js", "old": "...", "new": "...", "all": false}.
`old` must occur exactly once in the file as it stands when the patch is applied (or at least once with "all": true,
which replaces every occurrence). Patches apply in file-name order, then list order. Every changed .js file must
still parse (node --check).

  python kr/apply_ko.py --check [group ...]   apply onto a temp copy of data/build/site_base, report problems
  (kr/build.py calls apply(site_dir) for the real build)
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATCH_DIR = ROOT / "kr" / "patches" / "ko"
BASE = ROOT / "data" / "build" / "site_base"


def load(groups=None):
    files = sorted(PATCH_DIR.glob("*.json"))
    if groups:
        files = [f for f in files if f.stem in groups]
    out = []
    for f in files:
        for k, p in enumerate(json.load(open(f, encoding="utf-8"))):
            out.append((f"{f.name}#{k}", p))
    return out


def apply(site: Path, groups=None, strict=True) -> list[str]:
    problems, changed = [], set()
    cache: dict[str, str] = {}
    for where, p in load(groups):
        path = site / p["file"]
        if p["file"] not in cache:
            if not path.exists():
                problems.append(f"{where}: no such file {p['file']}")
                continue
            cache[p["file"]] = path.read_text(encoding="utf-8")
        t = cache[p["file"]]
        n = t.count(p["old"])
        if n == 0 or (n > 1 and not p.get("all")):
            problems.append(f"{where}: {p['file']}: old text found {n} times: {p['old'][:90]!r}")
            continue
        cache[p["file"]] = t.replace(p["old"], p["new"])
        changed.add(p["file"])
    for f, t in cache.items():
        (site / f).write_text(t, encoding="utf-8")
    for f in sorted(changed):
        if f.endswith(".js"):
            r = subprocess.run(["node", "--check", str(site / f)], capture_output=True, text=True, encoding="utf-8")
            if r.returncode:
                problems.append(f"syntax error after patching {f}:\n{r.stderr.strip()[:800]}")
    if problems and strict:
        raise SystemExit("Korean UI patches failed:\n  " + "\n  ".join(problems))
    return problems


def main():
    args = sys.argv[1:]
    if not args or args[0] != "--check":
        raise SystemExit(__doc__)
    groups = args[1:] or None
    if not BASE.exists():
        raise SystemExit(f"{BASE} is missing: run kr/build.py once first")
    sys.stdout.reconfigure(encoding="utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        site = Path(tmp) / "site"
        shutil.copytree(BASE, site)
        problems = apply(site, groups, strict=False)
    n = len(load(groups))
    if problems:
        print(f"{len(problems)} problem(s) in {n} patches:")
        for p in problems:
            print("  " + p)
        sys.exit(1)
    print(f"OK: {n} patches apply cleanly and every patched .js file parses")


if __name__ == "__main__":
    main()
