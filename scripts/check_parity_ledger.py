#!/usr/bin/env python3
"""Hard-gated v2 PARITY_LEDGER generator and anti-laziness validator.

Enforces docs/REPLICATION_STANDARD.md:
1. All non-test ref-mobile/src/**/*.{ts,tsx} files must be registered.
2. Unaudited files default to auditStatus="UNAUDITED" (never auto-passed).
3. Real git blob SHA verification on both ref-mobile source and NSH target files
   (any drift triggers STALE failure).
4. Real symbol and line-range existence checks inside target NSH files.
5. Real test-file and test-name existence checks inside l2_tests.refs.
6. Anti-template-copy check: forbids repeating identical l1_source.note across >3 VERIFIED entries.
7. --strict fails if UNAUDITED, DIFF_FOUND, BLOCKED, or STALE > 0 (supports --module filter for per-batch external audit).
"""
import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
LEDGER_PATH = APP / "docs/PARITY_LEDGER.json"
DEFAULT_REF = Path("/opt/fresnica/ref-mobile")

AUDIT_STATUSES = {"UNAUDITED", "DIFF_FOUND", "VERIFIED", "RN_HOST_ONLY", "BLOCKED"}
PORT_KINDS = {"UNASSIGNED", "VERBATIM", "ADAPTED", "PORTED", "RN_HOST_ONLY", "BLOCKED"}
LAYER_STATUSES = {"PENDING", "PASS", "FAIL", "N/A", "PENDING_HARDWARE"}

EXPORT_PATTERNS = [
    re.compile(r"^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)", re.M),
    re.compile(r"^\s*export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)", re.M),
]
REEXPORT_BLOCK = re.compile(r"^\s*export\s+(?:type\s+)?\{([^}]+)\}", re.M)
LINE_RANGE_RE = re.compile(r"^L(\d+)-L(\d+)$")


def git_blob_sha(path: Path) -> str:
    data = path.read_bytes()
    header = f"blob {len(data)}\0".encode("utf-8")
    return hashlib.sha1(header + data).hexdigest()


def extract_ts_exports(text: str) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for pat in EXPORT_PATTERNS:
        for m in pat.finditer(text):
            name = m.group(1)
            if name not in seen:
                seen.add(name)
                found.append(name)
    for m in REEXPORT_BLOCK.finditer(text):
        for raw in m.group(1).split(","):
            tok = raw.strip()
            if not tok:
                continue
            if tok.startswith("type "):
                tok = tok[5:].strip()
            if " as " in tok:
                tok = tok.split(" as ", 1)[1].strip()
            if re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", tok) and tok not in seen:
                seen.add(tok)
                found.append(tok)
    if re.search(r"^\s*export\s+default\b", text, re.M) and "default" not in seen:
        found.append("default")
    return found


def module_of(rel: str) -> str:
    parts = Path(rel).parts
    if len(parts) >= 4:
        return "/".join(parts[1:3])
    if len(parts) >= 2:
        return parts[1]
    return "root"


def discover_ref_files(ref_root: Path) -> list[str]:
    return sorted(
        str(p.relative_to(ref_root))
        for p in (ref_root / "src").rglob("*")
        if p.is_file()
        and p.suffix in (".ts", ".tsx")
        and "__tests__" not in p.parts
        and not p.name.endswith(".test.ts")
        and not p.name.endswith(".test.tsx")
    )


def reset_ledger(ref_root: Path) -> int:
    import subprocess
    commit = subprocess.check_output(["git", "-C", str(ref_root), "rev-parse", "HEAD"], text=True).strip()
    files = discover_ref_files(ref_root)
    entries = []
    for rel in files:
        full = ref_root / rel
        text = full.read_text(encoding="utf-8", errors="replace")
        entries.append({
            "ref": rel,
            "module": module_of(rel),
            "refBlobSha": git_blob_sha(full),
            "refLines": text.count("\n") + (0 if text.endswith("\n") else 1),
            "refExports": extract_ts_exports(text),
            "auditStatus": "UNAUDITED",
            "portKind": "UNASSIGNED",
            "targets": [],
            "layers": {
                "l1_source": {"status": "PENDING", "note": ""},
                "l2_tests": {"status": "PENDING", "refs": []},
                "l3_integration": {"status": "PENDING", "note": ""},
                "l4_ux_i18n": {"status": "PENDING", "note": ""},
                "l5_device": {"status": "PENDING", "apkSha256": "", "note": ""},
            },
        })
    doc = {
        "schemaVersion": 2,
        "refRepoPath": str(ref_root),
        "refBaselineCommit": commit,
        "totalRefFiles": len(entries),
        "entries": entries,
    }
    LEDGER_PATH.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"RESET PARITY_LEDGER v2: total={len(entries)} UNAUDITED={len(entries)} baseline={commit[:7]}")
    return 0


RN_PREFIXES = (
    "react", "react-native", "expo", "@react-navigation", "@expo", "@shopify",
    "fresnica-ui-native", "lucide-react-native", "@gorhom", "react-i18next",
)
NATIVE_HINTS = (
    "expo-", "react-native-", "keystore", "biometric", "secure-store", "camera",
    "webview", "clipboard", "haptics", "mmkv", "sqlite", "realm", "fresnica-core",
)
IMPORT_SPEC_RE = re.compile(r"""(?:from|import)\s+["']([^"']+)["']""")


def is_pure_ts_ref_file(ref_path: Path) -> bool:
    if not ref_path.is_file():
        return False
    text = ref_path.read_text(encoding="utf-8", errors="replace")
    for spec in IMPORT_SPEC_RE.findall(text):
        if spec.startswith("."):
            continue
        if any(spec == p or spec.startswith(p + "/") or spec.startswith(p + "-") for p in RN_PREFIXES):
            return False
        if any(k in spec for k in NATIVE_HINTS):
            return False
    return True


def _resolve_ts_import(importer: Path, spec: str) -> str | None:
    if not spec.startswith("."):
        return None
    base = (importer.parent / spec).resolve()
    candidates = [
        base,
        base.with_suffix(".ts"),
        base.with_suffix(".tsx"),
        base / "index.ts",
        base / "index.tsx",
    ]
    for cand in candidates:
        if cand.is_file():
            try:
                return str(cand.relative_to(APP))
            except ValueError:
                return None
    return None


def collect_runtime_imported_files() -> set[str]:
    """Static import graph of all non-test runtime files under App.tsx and src/."""
    def is_non_test(p: Path) -> bool:
        parts = set(p.parts)
        if "__tests__" in parts or "__fixtures__" in parts or "node_modules" in parts or ".nsh" in parts:
            return False
        if p.name.endswith((".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx")):
            return False
        return True

    roots: list[Path] = []
    app_entry = APP / "App.tsx"
    if app_entry.is_file():
        roots.append(app_entry)
    for p in (APP / "src").rglob("*"):
        if p.is_file() and p.suffix in (".ts", ".tsx") and is_non_test(p):
            roots.append(p)

    # Map every non-test runtime file to files it imports directly
    imported_by: dict[str, set[str]] = {}
    for p in roots:
        rel = str(p.relative_to(APP))
        text = p.read_text(encoding="utf-8", errors="replace")
        for spec in IMPORT_SPEC_RE.findall(text):
            resolved = _resolve_ts_import(p, spec)
            if resolved and resolved != rel:
                imported_by.setdefault(resolved, set()).add(rel)

    # Compute reachability from non-ref runtime files (or App.tsx) so dead files inside
    # src/core/ref/ that only reference each other do not count as runtime-used.
    live_roots = [
        str(p.relative_to(APP))
        for p in roots
        if not str(p.relative_to(APP)).startswith("src/core/ref/")
    ]
    edges: dict[str, set[str]] = {}
    for p in roots:
        rel = str(p.relative_to(APP))
        text = p.read_text(encoding="utf-8", errors="replace")
        outs = set()
        for spec in IMPORT_SPEC_RE.findall(text):
            resolved = _resolve_ts_import(p, spec)
            if resolved and resolved != rel:
                outs.add(resolved)
        edges[rel] = outs

    reachable: set[str] = set()
    stack = list(live_roots)
    while stack:
        cur = stack.pop()
        if cur in reachable:
            continue
        reachable.add(cur)
        for nxt in edges.get(cur, ()):
            if nxt not in reachable:
                stack.append(nxt)
    return reachable


def validate_target_item(ref: str, t: dict, errors: list[str], stale: list[str]) -> None:
    if not isinstance(t, dict):
        errors.append(f"{ref}: target entry must be object")
        return
    f = t.get("file", "")
    if not f:
        errors.append(f"{ref}: target missing file")
        return
    full = APP / f
    if not full.is_file():
        errors.append(f"{ref}: target file missing on disk: {f}")
        return
    actual_sha = git_blob_sha(full)
    recorded_sha = t.get("blobSha", "")
    if recorded_sha != actual_sha:
        stale.append(f"{ref}: target {f} blobSha mismatch (recorded={recorded_sha[:10]} actual={actual_sha[:10]})")
    text = full.read_text(encoding="utf-8", errors="replace")
    file_lines = text.splitlines()
    total_lines = len(file_lines)

    lines_spec = t.get("lines", "")
    m = LINE_RANGE_RE.match(lines_spec)
    slice_text = None
    if not m:
        errors.append(f"{ref}: target {f} invalid lines format {lines_spec!r} (expected L<start>-L<end>)")
    else:
        s_ln, e_ln = int(m.group(1)), int(m.group(2))
        if s_ln < 1 or e_ln < s_ln or e_ln > total_lines:
            errors.append(f"{ref}: target {f} lines {lines_spec} out of bounds (file has {total_lines} lines)")
        else:
            slice_text = "\n".join(file_lines[s_ln - 1 : e_ln])

    symbols = t.get("symbols", [])
    if not isinstance(symbols, list) or not symbols:
        errors.append(f"{ref}: target {f} must list at least one concrete symbol")
    else:
        search_area = slice_text if slice_text is not None else text
        for sym in symbols:
            if not isinstance(sym, str) or not sym.strip() or sym not in search_area:
                errors.append(f"{ref}: symbol {sym!r} not found in {f}:{lines_spec}")


def validate(args: argparse.Namespace) -> int:
    if not LEDGER_PATH.exists():
        print(f"FAIL: missing {LEDGER_PATH}", file=sys.stderr)
        return 1
    data = json.loads(LEDGER_PATH.read_text(encoding="utf-8"))
    if data.get("schemaVersion") != 2:
        print(f"FAIL: expected schemaVersion 2, got {data.get("schemaVersion")}", file=sys.stderr)
        return 1

    entries = data.get("entries", [])
    ref_root = Path(data.get("refRepoPath", str(DEFAULT_REF)))
    ref_mounted = (ref_root / "src").is_dir()

    selected_modules = None
    if args.module:
        selected_modules = {m.strip() for m in args.module.split(",") if m.strip()}

    by_ref: dict[str, dict] = {}
    errors: list[str] = []
    stale: list[str] = []
    counts: Counter[str] = Counter()
    verified_notes: Counter[str] = Counter()
    rn_notes: Counter[str] = Counter()
    runtime_reachable = collect_runtime_imported_files()
    rewrite_exceptions = 0

    for e in entries:
        ref = e.get("ref", "")
        if not ref or ref in by_ref:
            errors.append(f"Duplicate or empty ref: {ref!r}")
            continue
        by_ref[ref] = e

    # Full-repo ref completeness check (always enforced when ref_root mounted)
    if ref_mounted:
        actual_refs = discover_ref_files(ref_root)
        missing = [r for r in actual_refs if r not in by_ref]
        extra = [r for r in by_ref if r not in set(actual_refs)]
        if missing:
            errors.append(f"{len(missing)} unregistered ref-mobile files (first 10): {missing[:10]}")
        if extra:
            errors.append(f"{len(extra)} ledger entries absent from ref-mobile (first 10): {extra[:10]}")

    scoped = [
        e for e in entries
        if selected_modules is None or e.get("module") in selected_modules
    ]
    if selected_modules is not None and not scoped:
        print(f"FAIL: no ledger entries matched --module={args.module}", file=sys.stderr)
        return 1

    for e in scoped:
        ref = e["ref"]
        ast = e.get("auditStatus", "")
        pk = e.get("portKind", "")
        if ast not in AUDIT_STATUSES:
            errors.append(f"{ref}: invalid auditStatus {ast!r}")
            continue
        if pk not in PORT_KINDS:
            errors.append(f"{ref}: invalid portKind {pk!r}")
            continue
        counts[ast] += 1

        # Verify refBlobSha against real ref-mobile file whenever mounted
        if ref_mounted:
            ref_file = ref_root / ref
            if ref_file.is_file():
                actual_ref_sha = git_blob_sha(ref_file)
                if e.get("refBlobSha") != actual_ref_sha:
                    stale.append(f"{ref}: refBlobSha changed (recorded={str(e.get("refBlobSha"))[:10]} actual={actual_ref_sha[:10]})")

        layers = e.get("layers", {})
        for lname in ("l1_source", "l2_tests", "l3_integration", "l4_ux_i18n", "l5_device"):
            if lname not in layers or layers[lname].get("status") not in LAYER_STATUSES:
                errors.append(f"{ref}: invalid or missing layer {lname}")

        if ast == "VERIFIED":
            if pk not in {"VERBATIM", "ADAPTED", "PORTED"}:
                errors.append(f"{ref}: VERIFIED entry must have portKind VERBATIM/ADAPTED/PORTED (got {pk})")
            targets = e.get("targets", [])
            if not isinstance(targets, list) or not targets:
                errors.append(f"{ref}: VERIFIED entry must have non-empty targets")
            else:
                for t in targets:
                    validate_target_item(ref, t, errors, stale)

            l1 = layers["l1_source"]
            if l1.get("status") != "PASS" or len(l1.get("note", "").strip()) < 20:
                errors.append(f"{ref}: VERIFIED requires l1_source PASS with specific note (>=20 chars)")
            else:
                verified_notes[l1["note"].strip()] += 1

            l2 = layers["l2_tests"]
            if l2.get("status") not in {"PASS", "N/A"}:
                errors.append(f"{ref}: VERIFIED requires l2_tests PASS or N/A (for pure type-only files)")
            if l2.get("status") == "PASS":
                refs = l2.get("refs", [])
                if not isinstance(refs, list) or not refs:
                    errors.append(f"{ref}: l2_tests PASS requires non-empty refs")
                for tr in refs:
                    tf = tr.get("file", "")
                    tn = tr.get("test", "")
                    tpath = APP / tf
                    if not tf or not tpath.is_file():
                        errors.append(f"{ref}: test file missing: {tf!r}")
                    elif not tn or tn not in tpath.read_text(encoding="utf-8", errors="replace"):
                        errors.append(f"{ref}: test {tn!r} not found in {tf}")

            if layers["l3_integration"].get("status") not in {"PASS", "N/A"}:
                errors.append(f"{ref}: VERIFIED requires l3_integration PASS or N/A")
            if layers["l4_ux_i18n"].get("status") not in {"PASS", "N/A"}:
                errors.append(f"{ref}: VERIFIED requires l4_ux_i18n PASS or N/A")
            l5 = layers["l5_device"]
            if l5.get("status") not in {"PASS", "PENDING_HARDWARE", "N/A"}:
                errors.append(f"{ref}: VERIFIED requires l5_device PASS, PENDING_HARDWARE, or N/A")
            elif l5.get("status") == "PASS":
                sha = str(l5.get("apkSha256", ""))
                if not re.match(r"^[a-f0-9]{64}$", sha):
                    errors.append(f"{ref}: l5_device PASS requires 64-hex apkSha256 (got {sha!r})")

        elif ast == "RN_HOST_ONLY":
            if pk != "RN_HOST_ONLY":
                errors.append(f"{ref}: RN_HOST_ONLY auditStatus requires portKind RN_HOST_ONLY")
            l1 = layers["l1_source"]
            if len(l1.get("note", "").strip()) < 20:
                errors.append(f"{ref}: RN_HOST_ONLY requires specific l1_source.note (>=20 chars)")
            else:
                rn_notes[l1["note"].strip()] += 1
            targets = e.get("targets", [])
            if not targets and not e.get("replacement"):
                errors.append(f"{ref}: RN_HOST_ONLY requires concrete targets or replacement field")
            for t in targets:
                validate_target_item(ref, t, errors, stale)
            if ast == "VERIFIED" and is_pure_ts_ref_file(ref_file):
                if pk == "VERBATIM":
                    verbatim_targets = [t for t in targets if t.get("blobSha") == e.get("refBlobSha")]
                    if not verbatim_targets:
                        errors.append(
                            f"{ref}: pure-TS VERBATIM requires at least one target with blobSha == refBlobSha ({e.get('refBlobSha')})"
                        )
                    elif not any(t.get("file", "") in runtime_reachable for t in verbatim_targets):
                        errors.append(
                            f"DEAD COPY: {ref} VERBATIM target(s) {[t.get('file') for t in verbatim_targets]} "
                            f"are never statically imported by non-test runtime code"
                        )
                else:
                    just = str(e.get("rewriteJustification", "")).strip()
                    if len(just) < 40:
                        errors.append(
                            f"{ref}: pure-TS ref-mobile file marked {pk} (not VERBATIM) requires "
                            f"rewriteJustification (>=40 chars explaining NSH/Rust blocker + user approval)"
                        )
                    else:
                        rewrite_exceptions += 1

        elif ast in {"DIFF_FOUND", "BLOCKED"}:
            if len(layers["l1_source"].get("note", "").strip()) < 15:
                errors.append(f"{ref}: {ast} requires explicit discrepancy/blocker note")

    # Anti-template-copy enforcement
    for note, n in verified_notes.items():
        if n > 3:
            errors.append(f"ANTI-TEMPLATE FAIL: identical l1_source.note repeated across {n} VERIFIED files: {note[:80]!r}")
    for note, n in rn_notes.items():
        if n > 5:
            errors.append(f"ANTI-TEMPLATE FAIL: identical l1_source.note repeated across {n} RN_HOST_ONLY files: {note[:80]!r}")

    scope_label = f"module={args.module}" if args.module else "ALL"
    summary = " ".join(f"{k}={counts[k]}" for k in ("VERIFIED", "RN_HOST_ONLY", "DIFF_FOUND", "BLOCKED", "UNAUDITED"))
    print(f"PARITY_LEDGER v2 [{scope_label}]: scoped={len(scoped)}/{len(entries)} {summary} STALE={len(stale)} REWRITE_EXCEPTIONS={rewrite_exceptions}")

    if stale:
        for s in stale[:20]:
            print(f"STALE: {s}", file=sys.stderr)
    if errors:
        for err in errors[:30]:
            print(f"FAIL: {err}", file=sys.stderr)
        return 1
    if stale:
        return 1
    if args.strict:
        incomplete = counts["UNAUDITED"] + counts["DIFF_FOUND"] + counts["BLOCKED"]
        if incomplete > 0:
            print(
                f"STRICT FAIL [{scope_label}]: incomplete={incomplete} "
                f"(UNAUDITED={counts['UNAUDITED']} DIFF_FOUND={counts['DIFF_FOUND']} BLOCKED={counts['BLOCKED']})",
                file=sys.stderr,
            )
            return 1
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--reset-from-ref", action="store_true", help="Rebuild v2 ledger with all ref-mobile files set to UNAUDITED")
    ap.add_argument("--strict", action="store_true", help="Fail if any scoped entry is UNAUDITED, DIFF_FOUND, BLOCKED, or STALE")
    ap.add_argument("--module", type=str, default="", help="Comma-separated module filter (e.g. capabilities/application-security,features/security)")
    args = ap.parse_args()
    if args.reset_from_ref:
        return reset_ledger(DEFAULT_REF)
    return validate(args)


if __name__ == "__main__":
    raise SystemExit(main())
