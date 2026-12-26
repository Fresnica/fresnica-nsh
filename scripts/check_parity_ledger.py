#!/usr/bin/env python3
"""Hard-gated v2 PARITY_LEDGER generator and anti-laziness validator.

Enforces docs/REPLICATION_STANDARD.md (Round 9):
NOTE: Static regex reachability CANNOT prove runtime return-value dependence (a called-but-ignored
return value still passes static checks). Structural gates are therefore paired with mandatory
`kind: "consumer-output-dependence"` runtime test refs outside `src/core/ref/__tests__/` for every
pure-TS VERBATIM entry.
1. All non-test ref-mobile/src/**/*.{ts,tsx} files must be registered.
2. Unaudited files default to auditStatus="UNAUDITED" (never auto-passed).
3. Real git blob SHA verification on both ref-mobile source and NSH target files
   (any drift triggers STALE failure).
4. Real symbol and line-range existence checks inside target NSH files.
5. Real test-file and test-name existence checks inside l2_tests.refs.
6. Anti-template-copy check: forbids repeating identical l1_source.note across >3 VERIFIED entries.
7. Single-root value-only reachability strictly from App.tsx (excluding `import type`,
   `export type`, and type-only specifier clauses) — dead ref copies and dead zero-caller
   wrappers in non-root files fail validation.
8. Reverse RN_HOST_ONLY check: pure-TS ref-mobile files (no direct or transitive
   React/RN/Expo/native value dependency) marked RN_HOST_ONLY fail validation.
9. Honest exception accounting: pure-TS ref-mobile files marked ADAPTED/PORTED require
   rewriteJustification (>=40 chars) and live App.tsx-reachable TS targets; reported as
   REWRITE_EXCEPTIONS without penalizing approved native boundaries.
10. --strict fails if UNAUDITED, DIFF_FOUND, BLOCKED, or STALE > 0.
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

AUDIT_STATUSES = {"UNAUDITED", "DIFF_FOUND", "VERIFIED", "RN_HOST_ONLY", "UPSTREAM_UNREACHABLE", "BLOCKED"}
PORT_KINDS = {"UNASSIGNED", "VERBATIM", "ADAPTED", "PORTED", "RN_HOST_ONLY", "UPSTREAM_UNREACHABLE", "BLOCKED"}
LAYER_STATUSES = {"PENDING", "PASS", "FAIL", "N/A", "PENDING_HARDWARE"}

EXPORT_PATTERNS = [
    re.compile(r"^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)", re.M),
    re.compile(r"^\s*export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)", re.M),
]
REEXPORT_BLOCK = re.compile(r"^\s*export\s+(?:type\s+)?\{([^}]+)\}", re.M)
LINE_RANGE_RE = re.compile(r"^L(\d+)-L(\d+)$")

RN_PREFIXES = (
    "react", "react-native", "expo", "@react-navigation", "@expo", "@shopify",
    "fresnica-ui-native", "lucide-react-native", "@gorhom", "react-i18next",
)
NATIVE_HINTS = (
    "expo-", "react-native-", "keystore", "biometric", "secure-store", "camera",
    "webview", "clipboard", "haptics", "mmkv", "sqlite", "realm", "fresnica-core",
)

# Value-only import/export statement matcher (supports multiline `{ ... }`).
# Explicitly skips `import type` / `export type` headers.
IMPORT_STMT_RE = re.compile(
    r"""(?ms)^\s*(import|export)\s+(?!type\b)(?:([^;'"]+?)\s+from\s+)?['"]([^'"\n]+)['"]"""
)
COMMENT_BLOCK_RE = re.compile(r"/\*.*?\*/", re.S)
COMMENT_LINE_RE = re.compile(r"(^|\s)//[^\n]*", re.M)


def strip_ts_comments(text: str) -> str:
    text = COMMENT_BLOCK_RE.sub("", text)
    return COMMENT_LINE_RE.sub(r"\1", text)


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


def _parse_value_imports(text: str) -> list[tuple[str, str, list[tuple[str, str]]]]:
    """Return (kind, spec, [(orig_name, local_name), ...]) for value-level imports/re-exports.

    Type-only headers (`import type ...`, `export type ...`) and type-only specifiers
    (`{ type Foo }`) are excluded.
    """
    clean = strip_ts_comments(text)
    out: list[tuple[str, str, list[tuple[str, str]]]] = []
    for m in IMPORT_STMT_RE.finditer(clean):
        kind = m.group(1)
        clause = (m.group(2) or "").strip()
        spec = m.group(3).strip()
        if not clause:
            if kind == "import":
                out.append((kind, spec, [("*", "*")]))
            continue
        if clause.startswith("*"):
            local = clause.split(" as ", 1)[1].strip() if " as " in clause else "*"
            out.append((kind, spec, [("*", local)]))
            continue
        names: list[tuple[str, str]] = []
        brace_idx = clause.find("{")
        if brace_idx == -1:
            def_name = clause.strip().rstrip(",").strip()
            if def_name and re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", def_name):
                names.append(("default", def_name))
        else:
            prefix = clause[:brace_idx].strip().rstrip(",").strip()
            if prefix and re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", prefix):
                names.append(("default", prefix))
            close_idx = clause.rfind("}")
            inner = clause[brace_idx + 1 : close_idx if close_idx != -1 else len(clause)]
            for raw in inner.split(","):
                tok = raw.strip()
                if not tok:
                    continue
                if re.match(r"^type\s+", tok):
                    continue
                if " as " in tok:
                    orig, local = tok.split(" as ", 1)
                    orig, local = orig.strip(), local.strip()
                else:
                    orig = local = tok
                if re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", orig):
                    names.append((orig, local))
        if names:
            out.append((kind, spec, names))
    return out


TYPE_IMPORT_STMT_RE = re.compile(
    r"""(?ms)^\s*(import|export)\s+(?:type\s+)?([^;'"]+?)\s+from\s+['"]([^'"\n]+)['"]"""
)
RUNTIME_DECL_RE = re.compile(
    r"""(?m)^\s*(?:export\s+)?(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|enum)\s+"""
)
TYPE_DECL_RE = re.compile(
    r"""(?m)^\s*export\s+(?:interface|type)\s+[A-Za-z_$][A-Za-z0-9_$]*"""
)


def is_type_only_ts_file(path: Path) -> bool:
    """Return True iff path contains type/interface exports and zero runtime value declarations/exports."""
    if not path.is_file():
        return False
    clean = strip_ts_comments(path.read_text(encoding="utf-8", errors="replace"))
    if RUNTIME_DECL_RE.search(clean):
        return False
    if re.search(r"""(?m)^\s*export\s+default\b""", clean):
        return False
    if re.search(r"""(?m)^\s*export\s*\*\s*(?!as\b)from\b""", clean):
        return False
    for m in re.finditer(r"""(?ms)^\s*export\s+(?!type\s*\{)\{([^}]+)\}""", clean):
        for raw in m.group(1).split(","):
            tok = raw.strip()
            if tok and not re.match(r"""^type\s+""", tok):
                return False
    has_type_export = bool(TYPE_DECL_RE.search(clean)) or bool(
        re.search(r"""(?ms)^\s*export\s+type\s*\{""", clean)
    )
    return has_type_export


def _parse_all_imports(text: str) -> list[tuple[str, str, list[tuple[str, str]]]]:
    """Return (kind, spec, [(orig_name, local_name), ...]) including `import type` and `{ type Foo }`."""
    clean = strip_ts_comments(text)
    out: list[tuple[str, str, list[tuple[str, str]]]] = []
    for m in TYPE_IMPORT_STMT_RE.finditer(clean):
        kind = m.group(1)
        clause = (m.group(2) or "").strip()
        spec = m.group(3).strip()
        if clause.startswith("*"):
            local = clause.split(" as ", 1)[1].strip() if " as " in clause else "*"
            out.append((kind, spec, [("*", local)]))
            continue
        names: list[tuple[str, str]] = []
        brace_idx = clause.find("{")
        if brace_idx == -1:
            def_name = clause.strip().rstrip(",").strip()
            if def_name and re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", def_name):
                names.append(("default", def_name))
        else:
            prefix = clause[:brace_idx].strip().rstrip(",").strip()
            if prefix and re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", prefix):
                names.append(("default", prefix))
            close_idx = clause.rfind("}")
            inner = clause[brace_idx + 1 : close_idx if close_idx != -1 else len(clause)]
            for raw in inner.split(","):
                tok = raw.strip()
                if not tok:
                    continue
                if re.match(r"^type\s+", tok):
                    tok = re.sub(r"^type\s+", "", tok).strip()
                if " as " in tok:
                    orig, local = tok.split(" as ", 1)
                    orig, local = orig.strip(), local.strip()
                else:
                    orig = local = tok
                if re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", orig):
                    names.append((orig, local))
        if names:
            out.append((kind, spec, names))
    return out


def collect_type_consumers(
    reachable: set[str],
) -> tuple[dict[str, list[tuple[str, str, str]]], dict[str, str]]:
    """For every App.tsx value-reachable runtime file, record type-level imports/re-exports."""
    type_consumers: dict[str, list[tuple[str, str, str]]] = {}
    body_without_all_imports: dict[str, str] = {}
    for rel in reachable:
        cur = APP / rel
        if not cur.is_file():
            continue
        clean = strip_ts_comments(cur.read_text(encoding="utf-8", errors="replace"))
        body_without_all_imports[rel] = TYPE_IMPORT_STMT_RE.sub("", IMPORT_STMT_RE.sub("", clean))
        for kind, spec, names in _parse_all_imports(clean):
            if not spec.startswith("."):
                continue
            resolved = _resolve_relative_ts(APP, cur, spec)
            if resolved is None:
                continue
            target_rel = str(resolved.relative_to(APP))
            if target_rel == rel:
                continue
            if kind == "import":
                for orig, local in names:
                    type_consumers.setdefault(target_rel, []).append((rel, orig, local))
            elif kind == "export":
                type_consumers.setdefault(target_rel, []).append((rel, "__reexport__", names[0][0]))
    return type_consumers, body_without_all_imports


def _is_type_verbatim_live_from_app(
    verbatim_rel: str,
    expected_symbols: list[str],
    reachable: set[str],
    type_consumers: dict[str, list[tuple[str, str, str]]],
    body_without_all_imports: dict[str, str],
) -> tuple[bool, str]:
    """Verify a pure-type VERBATIM file is imported and referenced by at least one App.tsx-reachable file."""
    consumers = type_consumers.get(verbatim_rel, [])
    sym_set = set(expected_symbols) if expected_symbols else None
    for importer_rel, orig, local in consumers:
        if importer_rel not in reachable:
            continue
        if orig == "__reexport__":
            continue
        if orig == "*":
            return True, importer_rel
        if sym_set is not None and orig not in sym_set:
            continue
        if _symbol_used_in_body(local, body_without_all_imports.get(importer_rel, "")):
            return True, f"{importer_rel}:{orig}"
    return False, f"{verbatim_rel} has no App.tsx-reachable type consumer referencing any of {expected_symbols}"


def _resolve_relative_ts(root: Path, importer: Path, spec: str) -> Path | None:
    if not spec.startswith("."):
        return None
    base = (importer.parent / spec).resolve()
    candidates = [
        base,
        Path(str(base) + ".ts"),
        Path(str(base) + ".tsx"),
        base / "index.ts",
        base / "index.tsx",
    ]
    for cand in candidates:
        if cand.is_file():
            try:
                cand.relative_to(root)
                return cand
            except ValueError:
                return None
    return None


def _is_rn_or_native_spec(spec: str) -> bool:
    if any(spec == p or spec.startswith(p + "/") or spec.startswith(p + "-") for p in RN_PREFIXES):
        return True
    if any(k in spec for k in NATIVE_HINTS):
        return True
    return False


def _resolve_ref_alias(ref_root: Path, importer: Path, spec: str) -> Path | None:
    if spec.startswith("."):
        return _resolve_relative_ts(ref_root, importer, spec)
    if spec.startswith("@ui/"):
        return _resolve_relative_ts(ref_root, ref_root / "src/ui/_anchor.ts", "./" + spec[4:])
    if spec.startswith("@/"):
        return _resolve_relative_ts(ref_root, ref_root / "src/_anchor.ts", "./" + spec[2:])
    return None


def is_pure_ts_ref_file(ref_path: Path, ref_root: Path | None = None) -> bool:
    """Return True if ref_path has NO direct or transitive React/RN/Expo/native value dependency."""
    if not ref_path.is_file():
        return False
    root = ref_root.resolve() if ref_root is not None else ref_path.resolve().parent
    seen: set[Path] = set()
    stack: list[Path] = [ref_path.resolve()]
    while stack:
        cur = stack.pop()
        if cur in seen or not cur.is_file():
            continue
        seen.add(cur)
        text = cur.read_text(encoding="utf-8", errors="replace")
        for _kind, spec, _names in _parse_value_imports(text):
            if spec.startswith(".") or spec.startswith("@ui/") or spec.startswith("@/"):
                nxt = _resolve_ref_alias(root, cur, spec)
                if nxt is not None and nxt not in seen:
                    stack.append(nxt)
            elif _is_rn_or_native_spec(spec):
                return False
    return True


def collect_app_value_graph() -> tuple[set[str], dict[str, list[tuple[str, str, str]]], dict[str, str], dict[str, set[str]]]:
    """Build value-only import graph rooted strictly at App.tsx."""
    def is_non_test(p: Path) -> bool:
        parts = set(p.parts)
        if "__tests__" in parts or "__fixtures__" in parts or "node_modules" in parts or ".nsh" in parts:
            return False
        if p.name.endswith((".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx")):
            return False
        return True

    app_entry = (APP / "App.tsx").resolve()
    if not app_entry.is_file():
        return set(), {}, {}, {}

    value_consumers: dict[str, list[tuple[str, str, str]]] = {}
    body_without_imports: dict[str, str] = {}
    imported_locals: dict[str, set[str]] = {}
    visited: set[Path] = set()
    stack: list[Path] = [app_entry]

    while stack:
        cur = stack.pop()
        if cur in visited or not is_non_test(cur):
            continue
        visited.add(cur)
        rel = str(cur.relative_to(APP))
        text = cur.read_text(encoding="utf-8", errors="replace")
        clean = strip_ts_comments(text)
        body_without_imports[rel] = IMPORT_STMT_RE.sub("", clean)
        for kind, spec, names in _parse_value_imports(text):
            if kind == "import":
                for _orig, local in names:
                    if local != "*":
                        imported_locals.setdefault(rel, set()).add(local)
            if not spec.startswith("."):
                continue
            resolved = _resolve_relative_ts(APP, cur, spec)
            if resolved is None or not is_non_test(resolved):
                continue
            target_rel = str(resolved.relative_to(APP))
            if target_rel == rel:
                continue
            if kind == "import":
                for orig, local in names:
                    value_consumers.setdefault(target_rel, []).append((rel, orig, local))
            elif kind == "export":
                value_consumers.setdefault(target_rel, []).append((rel, "__reexport__", names[0][0]))
            if resolved not in visited:
                stack.append(resolved)

    reachable = {str(p.relative_to(APP)) for p in visited}
    return reachable, value_consumers, body_without_imports, imported_locals


def _symbol_used_in_body(sym: str, body: str) -> bool:
    if not sym or not re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", sym):
        return False
    return re.search(rf"\b{re.escape(sym)}\b", body) is not None


def _is_verbatim_live_from_app(
    verbatim_rel: str,
    expected_symbols: list[str],
    reachable: set[str],
    value_consumers: dict[str, list[tuple[str, str, str]]],
    body_without_imports: dict[str, str],
) -> tuple[bool, str]:
    """Verify a VERBATIM file is value-reachable from App.tsx AND at least one cited value
    symbol is imported and referenced by a live App.tsx-reachable non-reexport caller."""
    if verbatim_rel not in reachable:
        return False, f"{verbatim_rel} is not value-reachable from App.tsx"
    consumers = value_consumers.get(verbatim_rel, [])
    sym_set = set(expected_symbols) if expected_symbols else None
    for importer_rel, orig, local in consumers:
        if importer_rel not in reachable:
            continue
        if orig == "__reexport__":
            continue
        if orig == "*":
            return True, importer_rel
        if sym_set is not None and orig not in sym_set:
            continue
        if _symbol_used_in_body(local, body_without_imports.get(importer_rel, "")):
            return True, f"{importer_rel}:{orig}"
    return False, f"{verbatim_rel} has no App.tsx-reachable caller invoking any of {expected_symbols}"


def _is_target_symbol_live_from_app(
    target_rel: str,
    sym: str,
    reachable: set[str],
    value_consumers: dict[str, list[tuple[str, str, str]]],
    body_without_imports: dict[str, str],
    imported_locals: dict[str, set[str]],
) -> bool:
    """Check that a non-ref TS target symbol is genuinely live from App.tsx:
    - If imported into target_rel: must be referenced >=1 time in target_rel body.
    - If declared in target_rel: must be imported & used by another reachable module,
      OR referenced >=2 times in target_rel body (declaration + internal call/reference).
    """
    if target_rel not in reachable:
        return False
    for importer_rel, orig, local in value_consumers.get(target_rel, []):
        if importer_rel not in reachable or orig == "__reexport__":
            continue
        if orig == sym and _symbol_used_in_body(local, body_without_imports.get(importer_rel, "")):
            return True
        if orig == "*" and _symbol_used_in_body(sym, body_without_imports.get(importer_rel, "")):
            return True
    body = body_without_imports.get(target_rel, "")
    if sym in imported_locals.get(target_rel, set()):
        return _symbol_used_in_body(sym, body)
    matches = re.findall(rf"\b{re.escape(sym)}\b", body)
    return len(matches) >= 2


def collect_ref_non_test_importers(ref_root: Path) -> dict[str, set[str]]:
    """Map each ref-mobile src file (relative to ref_root) to non-test files that import it."""
    importers: dict[str, set[str]] = {}
    if not (ref_root / "src").is_dir():
        return importers

    def resolve_any(importer: Path, spec: str) -> Path | None:
        if spec.startswith("."):
            return _resolve_relative_ts(ref_root, importer, spec)
        for prefix, sub in (
            ("@ui/", "src/ui/"),
            ("@capabilities/", "src/capabilities/"),
            ("@features/", "src/features/"),
            ("@platform/", "src/platform/"),
            ("@/", "src/"),
        ):
            if spec.startswith(prefix):
                return _resolve_relative_ts(ref_root, ref_root / sub / "_anchor.ts", "./" + spec[len(prefix):])
        return None

    import_any_re = re.compile(r"""(?:from|import)\s+['"]([^'"\n]+)['"]""")
    for f in (ref_root / "src").rglob("*"):
        if not f.is_file() or f.suffix not in (".ts", ".tsx"):
            continue
        if "__tests__" in f.parts or f.name.endswith((".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx")):
            continue
        rel_importer = str(f.relative_to(ref_root))
        txt = strip_ts_comments(f.read_text(encoding="utf-8", errors="replace"))
        for m in import_any_re.finditer(txt):
            target = resolve_any(f, m.group(1).strip())
            if target is not None and target != f:
                rel_target = str(target.relative_to(ref_root))
                importers.setdefault(rel_target, set()).add(rel_importer)
    return importers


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
        print(f"FAIL: expected schemaVersion 2, got {data.get('schemaVersion')}", file=sys.stderr)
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
    reachable, value_consumers, body_without_imports, imported_locals = collect_app_value_graph()
    type_consumers, body_without_all_imports = collect_type_consumers(reachable)
    rewrite_exceptions = 0
    ref_importers = collect_ref_non_test_importers(ref_root) if ref_mounted else {}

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
        ref_file = ref_root / ref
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
        if ref_mounted and ref_file.is_file():
            actual_ref_sha = git_blob_sha(ref_file)
            if e.get("refBlobSha") != actual_ref_sha:
                stale.append(f"{ref}: refBlobSha changed (recorded={str(e.get('refBlobSha'))[:10]} actual={actual_ref_sha[:10]})")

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

            # Pure-TS reuse / App.tsx value reachability / honest-exception checks
            if ref_mounted and is_pure_ts_ref_file(ref_file, ref_root):
                if pk == "VERBATIM":
                    is_type_only = is_type_only_ts_file(ref_file)
                    verbatim_targets = [t for t in targets if t.get("blobSha") == e.get("refBlobSha")]
                    if not verbatim_targets:
                        errors.append(
                            f"{ref}: pure-TS VERBATIM requires at least one target with blobSha == refBlobSha ({e.get('refBlobSha')})"
                        )
                    elif is_type_only:
                        live_ok = False
                        reasons: list[str] = []
                        for vt in verbatim_targets:
                            ok, reason = _is_type_verbatim_live_from_app(
                                vt.get("file", ""),
                                vt.get("symbols", []),
                                reachable,
                                type_consumers,
                                body_without_all_imports,
                            )
                            if ok:
                                live_ok = True
                                break
                            reasons.append(reason)
                        if not live_ok:
                            errors.append(f"DEAD TYPE COPY: {ref}: {'; '.join(reasons)}")
                    else:
                        live_ok = False
                        reasons: list[str] = []
                        for vt in verbatim_targets:
                            ok, reason = _is_verbatim_live_from_app(
                                vt.get("file", ""),
                                vt.get("symbols", []),
                                reachable,
                                value_consumers,
                                body_without_imports,
                            )
                            if ok:
                                live_ok = True
                                break
                            reasons.append(reason)
                        if not live_ok:
                            errors.append(f"DEAD COPY: {ref}: {'; '.join(reasons)}")
                    # Require at least one bound runtime consumer-output-dependence test ref
                    # outside src/core/ref/__tests__/ for value-exporting pure-TS VERBATIM files.
                    if is_type_only:
                        dep_ok = True
                    else:
                        dep_ok = False
                        l2_refs = layers["l2_tests"].get("refs", [])
                        for tr in l2_refs:
                            if tr.get("kind") != "consumer-output-dependence":
                                continue
                            tf = tr.get("file", "")
                            if not tf or tf.startswith("src/core/ref/__tests__/"):
                                continue
                            tpath = APP / tf
                            if not tpath.is_file():
                                continue
                            ttext = tpath.read_text(encoding="utf-8", errors="replace")
                            if tr.get("test", "") not in ttext:
                                continue
                            has_consumer = False
                            for _k, spec, _names in _parse_value_imports(ttext):
                                if spec.startswith("."):
                                    resolved = _resolve_relative_ts(APP, tpath, spec)
                                    if resolved is not None:
                                        rrel = str(resolved.relative_to(APP))
                                        if rrel == "App.tsx" or (rrel.startswith("src/") and not rrel.startswith("src/core/ref/")):
                                            has_consumer = True
                                            break
                            if not has_consumer and re.search(r"""open\(\s*["'][^"']*(App\.tsx|__fixtures__/[^"']+)["']\s*\)""", ttext):
                                has_consumer = True
                            if has_consumer:
                                dep_ok = True
                                break
                    if not dep_ok:
                        errors.append(
                            f"MISSING RUNTIME OUTPUT-DEPENDENCE: {ref}: pure-TS VERBATIM requires at least one "
                            f"l2_tests.refs entry with kind='consumer-output-dependence' outside src/core/ref/__tests__/ "
                            f"exercising an NSH consumer"
                        )
                else:
                    just = str(e.get("rewriteJustification", "")).strip()
                    if len(just) < 40:
                        errors.append(
                            f"{ref}: pure-TS ref-mobile file marked {pk} (not VERBATIM) requires "
                            f"rewriteJustification (>=40 chars explaining NSH/Rust boundary + approval)"
                        )
                    else:
                        rewrite_exceptions += 1

            # Verify every cited TS target file under src/ or App.tsx is App.tsx value-reachable
            # and every cited non-ref symbol is live (anti-dead-wrapper).
            for t in targets:
                tf = t.get("file", "")
                if tf.endswith((".ts", ".tsx")) and (tf == "App.tsx" or tf.startswith("src/")):
                    if tf not in reachable:
                        if tf.startswith("src/core/ref/") and is_type_only_ts_file(APP / tf):
                            ok_t, reason_t = _is_type_verbatim_live_from_app(
                                tf, t.get("symbols", []), reachable, type_consumers, body_without_all_imports
                            )
                            if not ok_t:
                                errors.append(f"UNREACHABLE TYPE TARGET: {ref}: {reason_t}")
                        else:
                            errors.append(f"UNREACHABLE TARGET: {ref}: {tf} is not value-reachable from App.tsx")
                    elif not tf.startswith("src/core/ref/"):
                        for sym in t.get("symbols", []):
                            if not _is_target_symbol_live_from_app(
                                tf, sym, reachable, value_consumers, body_without_imports, imported_locals
                            ):
                                errors.append(f"DEAD WRAPPER: {ref}: symbol {sym!r} in {tf} has no live App.tsx-reachable caller")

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
            if ref_mounted and is_pure_ts_ref_file(ref_file, ref_root):
                errors.append(
                    f"MISCLASSIFIED RN_HOST_ONLY: {ref} is pure TS with no React/RN/Expo/native value dependency"
                )

        elif ast == "UPSTREAM_UNREACHABLE":
            if pk != "UPSTREAM_UNREACHABLE":
                errors.append(f"{ref}: UPSTREAM_UNREACHABLE auditStatus requires portKind UPSTREAM_UNREACHABLE")
            if e.get("targets", []):
                errors.append(f"{ref}: UPSTREAM_UNREACHABLE must have empty targets (do not fabricate fake routes or disguise other files)")
            l1 = layers["l1_source"]
            if l1.get("status") != "PASS" or len(l1.get("note", "").strip()) < 20:
                errors.append(f"{ref}: UPSTREAM_UNREACHABLE requires l1_source PASS with specific note (>=20 chars)")
            for lname in ("l2_tests", "l3_integration", "l4_ux_i18n", "l5_device"):
                if layers[lname].get("status") != "N/A":
                    errors.append(f"{ref}: UPSTREAM_UNREACHABLE requires {lname} status N/A (got {layers[lname].get('status')!r})")
            if ref_mounted:
                live_importers = sorted(ref_importers.get(ref, set()))
                if live_importers:
                    errors.append(f"MISCLASSIFIED UPSTREAM_UNREACHABLE: {ref} is imported by non-test ref-mobile files: {live_importers[:5]}")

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
    summary = " ".join(f"{k}={counts[k]}" for k in ("VERIFIED", "RN_HOST_ONLY", "UPSTREAM_UNREACHABLE", "DIFF_FOUND", "BLOCKED", "UNAUDITED"))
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
