#!/usr/bin/env python3
"""Machine-checked PARITY_LEDGER gate per docs/REPLICATION_STANDARD.md."""
import json
import sys
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
LEDGER_PATH = APP / "docs/PARITY_LEDGER.json"
ALLOWED = {"VERBATIM", "ADAPTED", "PORTED", "RN_HOST_ONLY", "BLOCKED"}

def main() -> int:
    if not LEDGER_PATH.exists():
        print(f"FAIL: missing {LEDGER_PATH}", file=sys.stderr)
        return 1
    data = json.loads(LEDGER_PATH.read_text(encoding="utf-8"))
    entries = data.get("entries", [])
    by_ref = {}
    errors = []
    counts = {}

    for e in entries:
        ref = e.get("ref", "")
        st = e.get("status", "")
        target = e.get("target", "")
        if not ref or ref in by_ref:
            errors.append(f"Duplicate or empty ref entry: {ref!r}")
        by_ref[ref] = e
        if st not in ALLOWED:
            errors.append(f"Invalid status {st!r} for {ref}")
        counts[st] = counts.get(st, 0) + 1
        if not target or not (APP / target).exists():
            errors.append(f"Target path missing on disk: {target!r} (for {ref})")
        if st == "BLOCKED" and not e.get("note"):
            errors.append(f"BLOCKED entry missing reason: {ref}")

    ref_root = Path(data.get("refRepoPath", "/opt/fresnica/ref-mobile"))
    if (ref_root / "src").is_dir():
        actual = sorted(
            str(p.relative_to(ref_root))
            for p in (ref_root / "src").rglob("*")
            if p.is_file()
            and p.suffix in (".ts", ".tsx")
            and "__tests__" not in p.parts
            and not p.name.endswith(".test.ts")
            and not p.name.endswith(".test.tsx")
        )
        missing = [f for f in actual if f not in by_ref]
        if missing:
            errors.append(f"{len(missing)} unregistered ref-mobile files (first 10): {missing[:10]}")
    else:
        print(f"NOTE: ref repo not mounted at {ref_root}; verified ledger integrity and targets only.")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        return 1

    blocked = counts.get("BLOCKED", 0)
    print(
        f"PARITY_LEDGER OK: total={len(entries)} "
        + " ".join(f"{k}={v}" for k, v in sorted(counts.items()))
        + (f" (RELEASE_BLOCKED={blocked})" if blocked else " (RELEASE_BLOCKED=0)")
    )
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
