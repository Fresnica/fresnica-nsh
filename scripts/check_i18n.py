#!/usr/bin/env python3
"""Zero-tail i18n verifier for fresnica-app.

Checks:
1. Ref-mobile verbatim packs (en.json, zh.json, zh-TW.json) share identical keys,
   non-empty strings, and double-brace placeholder syntax.
2. src/i18n.ts DICT has identical keys across en, zh, zh-TW, non-empty values,
   matching interpolation placeholders, and no accidental untranslated English in
   zh / zh-TW outside an explicit proper-noun allowlist.
3. Every static t("..."), tRef("..."), tFmt("..."), tPlural("...") key across
   App.tsx and src/ exists in DICT.en or ref-mobile en.json.
4. No hardcoded English UI strings remain in App.tsx, src/screens/*.tsx,
   src/ui/components.tsx, src/ui/QrScannerSheet.tsx, or user-facing banners,
   biometric prompts, and thrown UI errors in src/state/wallet.ts.
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REF_DIR = os.path.join(ROOT, "src/core/ref/locale/translations")
I18N_PATH = os.path.join(ROOT, "src/i18n.ts")

PROPER_NOUN_ALLOWLIST = {
    "dApps",
    "dApp",
    "Stellar Lumens",
    "Soroban",
    "Horizon",
    "Fresnica",
    "Fresnica dApp",
    "FEX",
    "fex",
    "SDEX",
    "SDEX · Soroban · SEP-53",
    "XLM",
    "USDC",
    "XDR",
    "QR",
    "ID",
    "OK",
    "RPC",
    "HTTPS",
    "UTF-8",
    "SHA-256",
    "PIN",
    "Memo",
    "SEP-0007",
    "SEP-53",
    "SEP-6 / SEP-10 / SEP-24 stellar.toml",
    "CoinGecko",
    "Blend",
    "Cross Mesh",
    "Soroswap",
    "Freighter",
    "WalletConnect v2",
    "wc:...@2?relay-protocol=irn&symKey=...",
    "FLAG_SECURE",
    "IS_SENSITIVE",
    "English",
    "简体中文",
    "繁體中文",
    "USD",
    "EUR",
    "CNY",
    "JPY",
    "GBP",
    "HKD",
    "TWD",
    "Alice",
}

def extract_placeholders(s):
    dbl = set(re.findall(r"\{\{([A-Za-z0-9_]+)\}\}", s))
    sng = set(re.findall(r"(?<!\{)\{([A-Za-z0-9_]+)\}(?!\})", s))
    return dbl | sng

def check_ref_packs(violations):
    packs = {}
    for name in ("en.json", "zh.json", "zh-TW.json"):
        p = os.path.join(REF_DIR, name)
        with open(p) as f:
            packs[name] = json.load(f)
    base_keys = set(packs["en.json"].keys())
    for name, d in packs.items():
        ks = set(d.keys())
        if ks != base_keys:
            violations.append(f"[ref-pack] {name} key mismatch: missing={sorted(base_keys-ks)[:5]} extra={sorted(ks-base_keys)[:5]}")
        for k, v in d.items():
            if not isinstance(v, str) or not v.strip():
                violations.append(f"[ref-pack] {name}:{k} is empty or non-string")
            elif re.search(r"(?<!\{)\{[A-Za-z0-9_]+\}(?!\})", v):
                violations.append(f"[ref-pack] {name}:{k} uses single-brace placeholder")
    return packs["en.json"]

def parse_dict_blocks(src):
    m_en = re.search(r"\ben:\s*\{(.*?)\n  \},\n  zh:\s*\{", src, re.S)
    m_zh = re.search(r'\n  zh:\s*\{(.*?)\n  \},\n  "zh-TW":\s*\{', src, re.S)
    m_tw = re.search(r'\n  "zh-TW":\s*\{(.*?)\n  \},\n\} as const', src, re.S)
    if not (m_en and m_zh and m_tw):
        raise RuntimeError("Could not parse DICT blocks in src/i18n.ts")
    def parse_block(block):
        out = {}
        for m in re.finditer(r'"([^"]+)"\s*:\s*"((?:[^"\\]|\\.)*)"', block):
            out[m.group(1)] = json.loads('"' + m.group(2) + '"')
        return out
    return parse_block(m_en.group(1)), parse_block(m_zh.group(1)), parse_block(m_tw.group(1))

def check_app_dict(violations):
    with open(I18N_PATH) as f:
        src = f.read()
    en, zh, tw = parse_dict_blocks(src)
    en_k, zh_k, tw_k = set(en), set(zh), set(tw)
    if en_k != zh_k:
        violations.append(f"[DICT] en vs zh mismatch: missing_in_zh={sorted(en_k-zh_k)} extra_in_zh={sorted(zh_k-en_k)}")
    if en_k != tw_k:
        violations.append(f"[DICT] en vs zh-TW mismatch: missing_in_tw={sorted(en_k-tw_k)} extra_in_tw={sorted(tw_k-en_k)}")
    for loc_name, d in (("en", en), ("zh", zh), ("zh-TW", tw)):
        for k, v in d.items():
            if not v.strip():
                violations.append(f"[DICT] {loc_name}:{k} is empty")
            if loc_name != "en" and k in en:
                if extract_placeholders(v) != extract_placeholders(en[k]):
                    violations.append(f"[DICT] placeholder mismatch {loc_name}:{k}: {v!r} vs en={en[k]!r}")
                if v == en[k] and v not in PROPER_NOUN_ALLOWLIST and len(v) > 2:
                    if re.search(r"[A-Za-z]{2,}", re.sub(r"\{[A-Za-z0-9_]+\}", "", v)):
                        violations.append(f"[DICT] untranslated {loc_name}:{k} = {v!r}")
    return en

def collect_source_files():
    files = [os.path.join(ROOT, "App.tsx")]
    for sub in ("src/screens", "src/ui"):
        dp = os.path.join(ROOT, sub)
        for f in sorted(os.listdir(dp)):
            if f.endswith((".ts", ".tsx")) and f not in ("icons.tsx", "theme.ts", "brandAssets.ts"):
                files.append(os.path.join(dp, f))
    files.append(os.path.join(ROOT, "src/state/wallet.ts"))
    return files

def check_key_refs(app_en, ref_en, violations):
    all_files = []
    for root in (os.path.join(ROOT, "App.tsx"), os.path.join(ROOT, "src")):
        if os.path.isfile(root):
            all_files.append(root)
        else:
            for dp, dn, fn in os.walk(root):
                if "core/ref" in dp or "__tests__" in dp:
                    continue
                for f in sorted(fn):
                    if f.endswith((".ts", ".tsx")) and not f.endswith(".test.tsx"):
                        all_files.append(os.path.join(dp, f))
    for path in sorted(all_files):
        rel = os.path.relpath(path, ROOT)
        with open(path) as f:
            text = f.read()
        for m in re.finditer(r'\b(t|tRef|tFmt|tPlural)\s*\(\s*"([^"]+)"', text):
            fn, key = m.group(1), m.group(2)
            if fn == "tPlural":
                if f"{key}.other" not in ref_en:
                    violations.append(f"[missing-key] {rel}: tPlural({key!r}) missing {key}.other in ref en.json")
            elif fn == "tRef":
                if key not in ref_en:
                    violations.append(f"[missing-key] {rel}: tRef({key!r}) missing in ref en.json")
            else:
                if key not in app_en and key not in ref_en:
                    violations.append(f"[missing-key] {rel}: {fn}({key!r}) missing in DICT and ref en.json")

def strip_noise(line):
    s = re.sub(r'\b(?:t|tRef|tFmt|tPlural)\s*\(\s*["\'][^"\']*["\']', 'T_CALL(', line)
    s = re.sub(r'style=\{\{[^}]*\}\}', '', s)
    s = re.sub(r'\b(?:icon|variant|appearance|size|key|testID|keyboardType|returnKeyType|autoCapitalize|fontWeight|textAlign|flexDirection|alignItems|justifyContent|position|overflow|resizeMode|color|backgroundColor|borderColor)\s*=\s*"[^"]*"', '', s)
    s = re.sub(r'(?:===|!==|case)\s*"[^"]*"', '', s)
    s = re.sub(r'typeof\s+\S+\s*[!=]==\s*"[^"]*"', '', s)
    s = re.sub(r'logEvent\s*\(.*', '', s)
    return s

def check_hardcoded_ui(violations):
    for path in collect_source_files():
        rel = os.path.relpath(path, ROOT)
        with open(path) as f:
            lines = f.readlines()
        for i, line in enumerate(lines, 1):
            st = line.strip()
            if not st or st.startswith(("//", "*", "/*", "import ", "export type ", "type ", "interface ")):
                continue
            if rel == "src/state/wallet.ts":
                if not re.search(r'(statusBanner\.set|errorBanner\.set|localizedReason|releaseBiometricUnlockKey|throw new Error)', line):
                    continue
            cleaned = strip_noise(line)
            for m in re.finditer(r'\b(?:title|label|subtitle|placeholder|message|description|accessibilityLabel|text|value)\s*=\s*"([^"]+)"', cleaned):
                val = m.group(1).strip()
                if val in PROPER_NOUN_ALLOWLIST or val.startswith(("http", "data:", "web+stellar:", "G...", "S...", "C...", "0.19.0", "USDC:G", "10", "0", "1", "5")):
                    continue
                if re.search(r'[A-Za-z]{2,}', val):
                    violations.append(f"[hardcoded-prop] {rel}:{i}: {val!r}")
            m_jsx = re.search(r'>\s*([^<>{}]+?)\s*<', cleaned)
            if m_jsx:
                val = m_jsx.group(1).strip()
                if val and val not in PROPER_NOUN_ALLOWLIST and re.search(r'[A-Za-z]{2,}', val):
                    violations.append(f"[hardcoded-jsx] {rel}:{i}: {val!r}")
            if re.match(r'^\s*[A-Z][a-z]+(\s+[A-Za-z0-9\-/,:().?!\']+)+\s*$', cleaned) or re.match(r'^\s*[A-Z]{2,}(?:\s+[A-Z0-9\-/]+)+\s*$', cleaned):
                val = cleaned.strip()
                if val not in PROPER_NOUN_ALLOWLIST:
                    violations.append(f"[hardcoded-text] {rel}:{i}: {val!r}")
            for m in re.finditer(r'(?:statusBanner\.set|errorBanner\.set|sheetMsg\.set|claimError\.set|errMsg\.set|devMsg\.set|originError\.set|backupError\.set|signError\.set|unlockError\.set|bridgeStatus\.set|txPreflightNote\.set|localizedReason:|releaseBiometricUnlockKey\(|throw new Error\()\s*(["`])([^"`]+)\1', cleaned):
                val = m.group(2).strip()
                if re.search(r'[A-Za-z]{2,}', re.sub(r'\$\{[^}]*\}', '', val)):
                    violations.append(f"[hardcoded-msg] {rel}:{i}: {val!r}")
            for m in re.finditer(r'\b(?:title|label)\s*:\s*(["`])([^"`]+)\1', cleaned):
                val = m.group(2).strip()
                if val in PROPER_NOUN_ALLOWLIST or val.startswith(("http", "dapps.desc", "accent.")):
                    continue
                if re.search(r'[A-Za-z]{2,}', re.sub(r'\$\{[^}]*\}', '', val)):
                    violations.append(f"[hardcoded-obj] {rel}:{i}: {val!r}")
            for m in re.finditer(r'\{\s*"([^"]+)"\s*\}', cleaned):
                val = m.group(1).strip()
                if val not in PROPER_NOUN_ALLOWLIST and re.search(r'[A-Za-z]{2,}', val):
                    violations.append(f"[hardcoded-expr] {rel}:{i}: {val!r}")
            if rel != "src/state/wallet.ts":
                for m in re.finditer(r'(?:\?|:|\?\?|\|\|)\s*(["`])([^"`]+)\1', cleaned):
                    val = m.group(2).strip()
                    if val in PROPER_NOUN_ALLOWLIST or val == "All":
                        continue
                    if val.startswith(("http", "data:", "web+stellar:", "/", "#", "dapps.desc", "accent.", "G...", "S...", "C...", "0x", "wallet.", "settings.", "home.", "send.", "swap.", "markets.", "assets.", "claimable.", "activity.", "account.", "onboarding.", "receive.", "common.", "network.", "privacy.", "dapps.", "tab.", "app.", "security.")):
                        continue
                    if re.match(r'^[a-z0-9_.:/\-]+$', val) or val == "XLM · Stellar Lumens":
                        continue
                    if re.search(r'[A-Za-z]{2,}\s+[A-Za-z]{2,}', re.sub(r'\$\{[^}]*\}', ' ', val)) or re.match(r'^[A-Z][a-z]{2,}$', val):
                        violations.append(f"[hardcoded-ternary] {rel}:{i}: {val!r}")

def main():
    violations = []
    ref_en = check_ref_packs(violations)
    app_en = check_app_dict(violations)
    check_key_refs(app_en, ref_en, violations)
    check_hardcoded_ui(violations)
    if violations:
        print(f"i18n check FAILED ({len(violations)} violations):")
        for v in violations:
            print("  " + v)
        return 1
    print(f"i18n check PASSED: ref={len(ref_en)} keys, DICT={len(app_en)} keys x 3 locales, 0 violations.")
    return 0

if __name__ == "__main__":
    sys.exit(main())
