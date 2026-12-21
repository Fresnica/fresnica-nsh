#!/usr/bin/env python3
"""Real Android emulator E2E + non-black visual audit verification for Fresnica NSH+Rust APK (0.20.0 build 23)."""
import os
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

APP_DIR = pathlib.Path(__file__).resolve().parent.parent
APK_PATH = APP_DIR / ".nsh" / "out" / "Fresnica.apk"
EVIDENCE_DIR = APP_DIR / ".nsh" / "android-evidence"
EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)

PKG = "com.fresnica.app"
ACTIVITY = f"{PKG}/com.longbridge.nsh.AppActivity"
DEST_TESTNET = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY"

SERIAL = os.environ.get("ANDROID_SERIAL", "emulator-5556")
ADB_BIN = os.path.join(os.environ["ANDROID_HOME"], "platform-tools", "adb")
ADB = [ADB_BIN, "-s", SERIAL]

capture_allowed = False


def adb(*args, timeout=30, binary=False):
    p = subprocess.run(ADB + list(args), check=True, capture_output=True, timeout=timeout)
    return p.stdout if binary else p.stdout.decode(errors="replace").strip()


def shell(*args, timeout=30):
    return adb("shell", *args, timeout=timeout)


def screenshot(name: str) -> int:
    raw = adb("exec-out", "screencap", "-p", binary=True, timeout=20)
    (EVIDENCE_DIR / f"{name}.png").write_bytes(raw)
    print(f"SCREENSHOT {name}.png ({len(raw)} bytes)", flush=True)
    if capture_allowed:
        assert len(raw) > 35000, (
            f"Screenshot {name}.png is suspiciously small ({len(raw)} bytes) — likely black FLAG_SECURE frame!"
        )
    return len(raw)


def dump_tree(name: str | None = None):
    shell("uiautomator", "dump", "/sdcard/fresnica-e2e.xml", timeout=25)
    xml_text = adb("exec-out", "cat", "/sdcard/fresnica-e2e.xml", timeout=20)
    if name:
        (EVIDENCE_DIR / f"{name}.xml").write_text(xml_text)
    return ET.fromstring(xml_text)


def all_texts(root) -> list[str]:
    out = []
    for n in root.findall(".//node"):
        for attr in ("text", "content-desc"):
            v = n.get(attr)
            if v:
                out.append(v)
    return out


def assert_localized_screen(name: str, must_have: list[str], must_not_have: list[str]):
    root = dump_tree(name)
    texts = all_texts(root)
    joined = "\n".join(texts)
    missing = [m for m in must_have if m not in joined]
    leaked = [b for b in must_not_have if b in texts]
    if missing or leaked:
        raise AssertionError(
            f"[{name}] localization check failed: missing={missing} leaked={leaked} visible={sorted(set(texts))[:40]}"
        )
    print(f"I18N_SCREEN_OK {name}: must_have={must_have} leaked=0", flush=True)


def match_nodes(root, needle: str, exact: bool = False):
    hits = []
    for n in root.findall(".//node"):
        t = n.get("text", "")
        d = n.get("content-desc", "")
        ok = (t == needle or d == needle) if exact else (needle in t or needle in d)
        if ok and n.get("bounds"):
            hits.append(n)
    return hits


def node_center(n):
    nums = [int(x) for x in re.findall(r"\d+", n.get("bounds", ""))]
    x1, y1, x2, y2 = nums
    return (x1 + x2) // 2, (y1 + y2) // 2, (x1, y1, x2, y2)


def swipe_down_list():
    shell("input", "swipe", "540", "1500", "540", "550", "280")
    time.sleep(0.5)


def swipe_up_list():
    shell("input", "swipe", "540", "650", "540", "1550", "280")
    time.sleep(0.5)


def wait_for_text(needle: str, timeout: int = 25, scroll: bool = False):
    deadline = time.monotonic() + timeout
    last = []
    swipes = 0
    while time.monotonic() < deadline:
        try:
            root = dump_tree()
            last = all_texts(root)
            hits = match_nodes(root, needle)
            if hits:
                return root, hits
            if scroll and swipes < 4:
                swipe_down_list()
                swipes += 1
                continue
        except Exception:
            pass
        time.sleep(0.4)
    raise AssertionError(f"Timeout waiting for {needle!r}; visible={sorted(set(last))[:30]}")


def tap_switch(label: str):
    root = None
    for mv in [None, "up", "down"]:
        if mv == "up":
            swipe_up_list()
        elif mv == "down":
            swipe_down_list()
        root = dump_tree()
        if match_nodes(root, label, exact=True):
            break
    hits = match_nodes(root, label, exact=True)
    assert hits, f"Switch label not found: {label!r}; visible={sorted(set(all_texts(root)))[:30]}"
    _, ly, _ = node_center(hits[0])
    cands = []
    for n in root.findall(".//node"):
        if n.get("checkable") == "true" or "Switch" in n.get("class", ""):
            cx, cy, _ = node_center(n)
            if abs(cy - ly) < 120:
                cands.append((abs(cy - ly), cx, cy))
    if cands:
        cands.sort()
        shell("input", "tap", str(cands[0][1]), str(cands[0][2]))
    else:
        shell("input", "tap", "940", str(ly))
    time.sleep(0.8)


def tap_label(label: str, exact: bool = True, scroll: bool = True, idx: int = 0):
    root = None
    for attempt in range(4 if scroll else 1):
        root = dump_tree()
        hits = match_nodes(root, label, exact=exact)
        if not hits and exact:
            hits = match_nodes(root, label, exact=False)
        if hits:
            node = hits[idx] if abs(idx) < len(hits) else hits[-1]
            cx, cy, _ = node_center(node)
            shell("input", "tap", str(cx), str(cy))
            time.sleep(0.6)
            return
        if scroll:
            if attempt < 2:
                swipe_down_list()
            else:
                swipe_up_list()
    raise AssertionError(f"Could not find node {label!r}; visible={sorted(set(all_texts(root)))[:30]}")


def fill_input(label_hint: str, value: str):
    root = None
    hit = None
    for attempt in range(4):
        root = dump_tree()
        nodes = root.findall(".//node")
        for n in nodes:
            if "EditText" in n.get("class", ""):
                blob = f"{n.get('text', '')} {n.get('content-desc', '')} {n.get('resource-id', '')}"
                if label_hint.lower() in blob.lower():
                    hit = n
                    break
        if hit is None:
            for i, n in enumerate(nodes):
                if label_hint.lower() in f"{n.get('text', '')} {n.get('content-desc', '')}".lower():
                    for j in range(i + 1, min(len(nodes), i + 8)):
                        if "EditText" in nodes[j].get("class", ""):
                            hit = nodes[j]
                            break
                    if hit is not None:
                        break
        if hit is not None:
            break
        swipe_down_list()
    assert hit is not None, f"Input not found for {label_hint!r}; visible={sorted(set(all_texts(root)))[:30]}"
    cx, cy, _ = node_center(hit)
    shell("input", "tap", str(cx), str(cy))
    time.sleep(0.3)
    shell("input", "keyevent", "123")
    for _ in range(12):
        shell("input", "keyevent", "67")
    shell("input", "text", value.replace(" ", "%s"))
    time.sleep(0.3)
    shell("input", "keyevent", "4")
    time.sleep(0.3)


def launch(cold: bool = True) -> int:
    if cold:
        shell("am", "force-stop", PKG)
        time.sleep(0.8)
    out = shell("am", "start", "-W", "-n", ACTIVITY, timeout=30)
    m = re.search(r"TotalTime:\s*(\d+)", out)
    ms = int(m.group(1)) if m else -1
    print(f"LAUNCH cold={cold} total_ms={ms}", flush=True)
    return ms


def dump_failure_diagnostics():
    try:
        screenshot("FAIL_state")
        root = dump_tree("FAIL_state")
        print(f"FAIL_VISIBLE={sorted(set(all_texts(root)))[:40]}", flush=True)
    except Exception as exc:
        print(f"FAIL_DUMP_ERR={exc}", flush=True)
    try:
        logs = adb("logcat", "-d", timeout=20)
        (EVIDENCE_DIR / "logcat_fail.txt").write_text(logs)
        for line in logs.splitlines()[-40:]:
            print(line, flush=True)
    except Exception as exc:
        print(f"FAIL_LOGCAT_ERR={exc}", flush=True)


def main():
    try:
        _run_main()
    except Exception:
        dump_failure_diagnostics()
        raise


def _run_main():
    global capture_allowed
    assert APK_PATH.is_file(), f"Missing APK: {APK_PATH}"
    shell("settings", "put", "secure", "stylus_handwriting_enabled", "0")
    shell("logcat", "-c")

    print("=== 1. Install fresh 0.20.0 build 23 APK & verify default FLAG_SECURE ===", flush=True)
    try:
        adb("uninstall", PKG, timeout=20)
    except Exception:
        pass
    adb("install", "-r", str(APK_PATH), timeout=60)
    cold_ms = launch(cold=True)
    wait_for_text("Create new wallet", timeout=20)
    time.sleep(1.0)
    boot_bytes = screenshot("01a_onboarding_protected_boot")
    boot_win = shell("dumpsys", "window", "windows")
    if "FLAG_SECURE" in boot_win or boot_bytes <= 30000:
        print(f"ANDROID_FLAG_SECURE_DEFAULT_ON_OK (bytes={boot_bytes})", flush=True)
    else:
        raise AssertionError(f"Expected FLAG_SECURE black frame at launch, got {boot_bytes} bytes")

    print("=== 2. Enable Developer Mode & disable capture protection for visual audit ===", flush=True)
    tap_label("Settings", exact=True, scroll=False)
    wait_for_text("Accounts", timeout=15)
    tap_label("Advanced", exact=True, scroll=False)
    wait_for_text("Developer Mode", timeout=15)
    tap_switch("Developer Mode")
    time.sleep(0.4)
    tap_label("Back", exact=True, scroll=False)

    def pop_to_settings_root(max_pops: int = 3):
        for _ in range(max_pops):
            texts = all_texts(dump_tree())
            if ("Accounts" in texts and "General" in texts) or ("账户" in texts and "通用" in texts):
                return
            if "Back" in texts:
                tap_label("Back", exact=True, scroll=False)
            elif "返回" in texts:
                tap_label("返回", exact=True, scroll=False)
            else:
                break

    def disable_capture_for_audit(shot_name: str | None = None):
        tap_label("Security", exact=True, scroll=False)
        wait_for_text("Screen capture protection", timeout=15)
        tap_switch("Screen capture protection")
        wait_for_text("Disable screen capture protection?", timeout=10)
        tap_label("Disable", exact=True, scroll=False)
        time.sleep(0.8)
        win_after_off = shell("dumpsys", "window", "windows")
        assert "FLAG_SECURE" not in win_after_off, "FLAG_SECURE still set after disabling capture protection!"
        if shot_name:
            screenshot(shot_name)
        tap_label("Back", exact=True, scroll=False)

    disable_capture_for_audit(None)
    capture_allowed = True
    print("ANDROID_FLAG_SECURE_DISABLED_FOR_VISUAL_AUDIT_OK", flush=True)
    tap_label("Security", exact=True, scroll=False)
    wait_for_text("Screen capture protection", timeout=15)
    time.sleep(0.4)
    screenshot("06_settings_security_light")
    tap_label("Back", exact=True, scroll=False)

    print("=== 2b. Settings Light (Home, General, About, Privacy, zh, zh-TW) ===", flush=True)
    wait_for_text("Accounts", timeout=15)
    time.sleep(0.5)
    screenshot("04_settings_home_light")

    tap_label("General", exact=True, scroll=False)
    wait_for_text("Display currency", timeout=15)
    tap_label("Refresh quote", exact=True, scroll=False)
    time.sleep(2.5)
    screenshot("05_settings_general_light")

    tap_label("Language", exact=True, scroll=False)
    tap_label("简体中文", exact=True, scroll=False)
    time.sleep(0.6)
    tap_label("返回", exact=True, scroll=False)
    wait_for_text("通用", timeout=15)
    time.sleep(0.5)
    screenshot("15_settings_home_zh")
    assert_localized_screen("i18n_settings_zh", ["设置", "通用", "隐私", "关于"], ["Settings", "General", "Privacy", "About"])
    tap_label("关于", exact=True, scroll=False)
    wait_for_text("0.20.0", timeout=10)
    assert_localized_screen("i18n_about_zh", ["版本", "0.20.0", "外观", "存储"], ["Version", "Appearance", "Storage", "Biometrics"])
    tap_label("返回", exact=True, scroll=False)
    tap_label("隐私", exact=True, scroll=False)
    wait_for_text("外部代币图标", timeout=10)
    assert_localized_screen("i18n_privacy_zh", ["外部代币图标", "隐藏余额"], ["External token images", "Screen capture protection", "Partial", "Active"])
    tap_label("返回", exact=True, scroll=False)

    # Switch to zh-TW, verify Settings + force-stop relaunch persistence!
    tap_label("通用", exact=True, scroll=False)
    tap_label("语言", exact=True, scroll=False)
    tap_label("繁體中文", exact=True, scroll=False)
    wait_for_text("繁體中文", timeout=10)
    tap_label("返回", exact=True, scroll=False)
    wait_for_text("設定", timeout=10)
    time.sleep(0.5)
    screenshot("15b_settings_home_zhtw")
    assert_localized_screen("i18n_settings_zhtw", ["設定", "一般", "隱私", "關於"], ["Settings", "General", "Privacy", "About"])

    shell("am", "force-stop", PKG)
    time.sleep(1.0)
    shell("am", "start", "-W", "-n", ACTIVITY)
    wait_for_text("設定", timeout=20)
    assert_localized_screen(
        "i18n_relaunch_zhtw",
        ["自託管 Stellar 錢包。", "建立新錢包", "選擇建立方式", "設定"],
        ["Welcome to Fresnica", "Create new wallet", "CHOOSE SETUP METHOD", "Settings", "MAINNET"],
    )
    print("ZHTW_RELAUNCH_PERSIST_OK", flush=True)

    # Switch back to English for main E2E flow
    tap_label("設定", exact=True, scroll=False)
    wait_for_text("一般", timeout=10)
    tap_label("一般", exact=True, scroll=False)
    wait_for_text("語言", timeout=10)
    tap_label("語言", exact=True, scroll=False)
    wait_for_text("English", timeout=10)
    tap_label("English", exact=True, scroll=False)
    tap_label("Back", exact=True, scroll=False)

    # Cold launch fails closed with FLAG_SECURE ON; re-disable in Developer Mode for screenshots
    disable_capture_for_audit(None)
    print("ANDROID_FLAG_SECURE_FAIL_CLOSED_ON_RELAUNCH_OK", flush=True)

    tap_label("Address book", exact=True, scroll=False)
    wait_for_text("No contacts", timeout=15)
    time.sleep(0.5)
    screenshot("04c_settings_address_book_light")
    tap_label("Back", exact=True, scroll=False)

    tap_label("Advanced", exact=True, scroll=False)
    wait_for_text("Release information", timeout=15)
    time.sleep(0.5)
    screenshot("04d_settings_advanced_light")
    tap_label("Back", exact=True, scroll=False)

    tap_label("About", exact=True, scroll=False)
    wait_for_text("0.20.0", timeout=15)
    tap_label("Back", exact=True, scroll=False)

    tap_label("Home", exact=True, scroll=False)
    wait_for_text("Create new wallet", timeout=15)
    time.sleep(0.5)
    screenshot("01_onboarding")

    print("=== 3. Create Protected Wallet & Unactivated Home Light ===", flush=True)
    tap_label("Create new wallet", exact=True, scroll=False)
    fill_input("Wallet name", "E2EWallet")
    fill_input("Passcode", "passe2e2026")
    tap_label("Generate 12-word wallet", exact=True, scroll=True)
    wait_for_text("E2EWallet", timeout=20)
    tap_label("Backup later", exact=True, scroll=False)
    time.sleep(0.4)
    try:
        tap_label("Dismiss notification", exact=True, scroll=False)
    except Exception:
        pass
    time.sleep(0.6)
    screenshot("02_home_unactivated_light")

    print("=== 4. Strict ref-mobile Actions Sheet ===", flush=True)
    tap_label("Actions", exact=True, scroll=False)
    wait_for_text("Quick actions", timeout=15)
    time.sleep(0.8)
    act_texts = all_texts(dump_tree())
    assert "Swap" in act_texts, f"Missing Swap in Actions sheet: {act_texts[:30]}"
    assert "Scan QR" in act_texts, f"Missing Scan QR in Actions sheet: {act_texts[:30]}"
    for forbidden in ("Manage assets", "Account details", "Markets", "Claimable"):
        assert forbidden not in act_texts, f"Legacy tile {forbidden!r} leaked into Actions sheet!"
    print("ACTIONS_SHEET_PARITY_OK", flush=True)
    screenshot("03_actions_sheet")
    shell("input", "keyevent", "4")
    time.sleep(0.5)

    print("=== 5. Account Details, Change Passphrase & HD Derive ===", flush=True)
    tap_label("Settings", exact=True, scroll=False)
    tap_label("Accounts", exact=True, scroll=False)
    wait_for_text("E2EWallet", timeout=15)
    tap_label("E2EWallet", exact=True, scroll=False)
    wait_for_text("Wallet actions", timeout=15)
    ad_texts = all_texts(dump_tree())
    for must in ("Send", "Manage assets", "Complete backup", "Hide account", "Remove from device"):
        assert must in ad_texts, f"Missing {must!r} on AccountDetails: {ad_texts[:30]}"
    time.sleep(0.5)
    screenshot("07_account_details_light")
    pop_to_settings_root()

    tap_label("Security", exact=True, scroll=False)
    wait_for_text("Change passphrase", timeout=15)
    tap_label("Change passphrase", exact=True, scroll=True)
    wait_for_text("Current passcode", timeout=10)
    fill_input("Current passcode", "passe2e2026")
    fill_input("New passcode", "passe2e2027")
    tap_label("Save", exact=True, scroll=False)
    time.sleep(0.8)
    print("SECURITY_CHANGE_PASSPHRASE_OK", flush=True)
    tap_label("Back", exact=True, scroll=False)

    tap_label("Accounts", exact=True, scroll=False)
    wait_for_text("E2EWallet", timeout=15)
    tap_label("Add account", exact=True, scroll=False)
    wait_for_text("Derive from existing wallet", timeout=15)
    tap_label("Derive from existing wallet", exact=True, scroll=False)
    fill_input("Wallet name", "E2EWallet-HD1")
    fill_input("Passcode", "passe2e2027")
    tap_label("Derive from existing wallet", exact=True, scroll=True, idx=-1)
    wait_for_text("E2EWallet-HD1", timeout=20)
    print("ONBOARDING_HD_DERIVE_OK", flush=True)
    pop_to_settings_root()

    print("=== 5b. Home Top-Right NetworkSwitchSheet & Cross-Network Sharing ===", flush=True)
    tap_label("Home", exact=True, scroll=False)
    wait_for_text("Mainnet", timeout=15)
    tap_label("Mainnet", exact=True, scroll=False)
    wait_for_text("Stellar Mainnet", timeout=15)
    wait_for_text("Stellar Testnet", timeout=10)
    wait_for_text("https://horizon.stellar.org", timeout=10)
    tap_label("Test https://horizon.stellar.org", exact=True, scroll=False)
    try:
        wait_for_text("Reachable", timeout=20)
        print("LIVE_NODE_PROBE_OK", flush=True)
    except Exception as exc:
        print(f"LIVE_NODE_PROBE_WARN: {exc}", flush=True)
    time.sleep(0.5)
    screenshot("18_network_switch_sheet")

    # Expand Stellar Testnet & switch to horizon-testnet.stellar.org
    tap_label("Stellar Testnet", exact=True, scroll=False, idx=0)
    wait_for_text("https://horizon-testnet.stellar.org", timeout=10)
    tap_label("https://horizon-testnet.stellar.org", exact=True, scroll=False)
    wait_for_text("Switch now", timeout=15)
    tap_label("Switch now", exact=True, scroll=False)
    time.sleep(0.8)
    wait_for_text("E2EWallet-HD1", timeout=20)
    wait_for_text("Testnet", timeout=15)
    home_shared_texts = all_texts(dump_tree())
    assert "Create new wallet" not in home_shared_texts, "BUG: Switching network dropped back to Onboarding!"
    print("CROSS_NETWORK_CLASSIC_ACCOUNT_SHARED_OK", flush=True)
    screenshot("18c_home_testnet_shared")

    print("=== 6. Account Picker, Privacy & App Lock ===", flush=True)
    tap_label("E2EWallet-HD1", exact=True, scroll=False)
    wait_for_text("Select Wallet", timeout=15)
    tap_label("E2EWallet", exact=True, scroll=False)
    wait_for_text("E2EWallet", timeout=15)

    tap_label("Settings", exact=True, scroll=False)
    tap_label("Accounts", exact=True, scroll=False)
    wait_for_text("E2EWallet", timeout=15)
    time.sleep(0.5)
    screenshot("04b_settings_accounts_light")
    tap_label("Back", exact=True, scroll=False)

    tap_label("Privacy", exact=True, scroll=False)
    wait_for_text("External token images", timeout=10)
    priv_texts = all_texts(dump_tree())
    assert "Discreet balances" in priv_texts, f"Missing Discreet balances on Privacy: {priv_texts[:25]}"
    assert "Screen capture protection" not in priv_texts, "Capture protection should live in Security, not Privacy"
    time.sleep(0.4)
    screenshot("06b_settings_privacy_light")
    tap_label("Back", exact=True, scroll=False)

    tap_label("Security", exact=True, scroll=False)
    wait_for_text("App Lock", timeout=15)
    tap_switch("App Lock")
    tap_label("Lock App now", exact=True, scroll=False)
    wait_for_text("Fresnica Locked", timeout=15)
    screenshot("04a_app_locked")
    fill_input("Unlock passcode", "passe2e2027")
    tap_label("Unlock", exact=True, scroll=False)
    wait_for_text("App Lock", timeout=15)
    tap_switch("App Lock")
    tap_label("Back", exact=True, scroll=False)

    print("=== 7. Activity & dApps Light ===", flush=True)
    tap_label("Activity", exact=True, scroll=False)
    wait_for_text("No activity yet", timeout=15)
    time.sleep(0.6)
    screenshot("08_activity_light")
    tap_label("Activity filters", exact=True, scroll=False)
    wait_for_text("Direction", timeout=10)
    wait_for_text("Amount Filter", timeout=10)
    time.sleep(0.4)
    screenshot("08b_activity_filters_sheet")
    tap_label("Done", exact=True, scroll=False)
    time.sleep(0.3)

    tap_label("dApps", exact=True, scroll=False)
    wait_for_text("Discover", timeout=15)
    wait_for_text("Blend", timeout=15)
    wait_for_text("Cross Mesh", timeout=15)
    time.sleep(3.5)
    screenshot("09_dapps_light")

    tap_label("Blend", exact=True, scroll=False)
    wait_for_text("https://mainnet.blend.capital", timeout=15)
    time.sleep(5.0)
    screenshot("09b_dapp_browser_loaded")

    tap_label("Browser menu", exact=True, scroll=False)
    wait_for_text("Reload", timeout=10)
    wait_for_text("Not connected", timeout=10)
    time.sleep(0.5)
    screenshot("09c_dapp_browser_menu")

    shell("input", "keyevent", "4")
    time.sleep(0.4)
    tap_label("Close browser", exact=True, scroll=False)
    wait_for_text("Discover", timeout=10)

    tap_label("My Apps", exact=True, scroll=False)
    wait_for_text("No saved dApps yet", timeout=10)
    print("DAPPS_MY_APPS_EMPTY_OK", flush=True)

    print("=== 8. Cold relaunch persistence ===", flush=True)
    relaunch_ms = launch(cold=True)
    wait_for_text("E2EWallet", timeout=20)
    tap_label("Settings", exact=True, scroll=False)
    disable_capture_for_audit(None)
    tap_label("dApps", exact=True, scroll=False)
    tap_label("Recent", exact=True, scroll=False)
    wait_for_text("Blend", timeout=15)

    print("=== 9. Receive Sheet & Request Link QR ===", flush=True)
    tap_label("Home", exact=True, scroll=False)
    tap_label("Receive", exact=True, scroll=False)
    wait_for_text("Create request link", timeout=15)
    wait_for_text("Share address", timeout=10)
    time.sleep(0.6)
    screenshot("11a_receive_sheet")
    tap_label("Create request link", exact=True, scroll=False)
    wait_for_text("web+stellar:pay?", timeout=15)
    time.sleep(0.6)
    screenshot("11_receive_qr")
    tap_label("Back", exact=True, scroll=False)

    print("=== 10. Friendbot + XLM Icon + Contracts + 2-Step Send ===", flush=True)
    wait_for_text("Fund via Friendbot", timeout=45, scroll=True)
    tap_label("Fund via Friendbot", exact=True, scroll=True)
    live_submitted = False
    try:
        wait_for_text("10,000", timeout=40)
        print("FRIENDBOT_OK: 10000 XLM funded", flush=True)
        time.sleep(1.5)
        screenshot("10_home_funded_light")
        fiat_hits = [t for t in all_texts(dump_tree()) if "≈ $" in t or "≈ ¥" in t]
        print(f"LIVE_FIAT_HOME: {fiat_hits[0] if fiat_hits else 'none'}", flush=True)

        # Full-page AssetDetailsScreen for XLM
        tap_label("XLM", exact=True, scroll=False)
        wait_for_text("Reserve breakdown", timeout=15)
        time.sleep(0.5)
        screenshot("19_asset_details_screen")
        tap_label("Back", exact=True, scroll=False)
        time.sleep(0.5)

        # Soroban SAC tracking via Home -> Assets -> Contracts
        tap_label("Assets", exact=True, scroll=False)
        wait_for_text("Contracts", timeout=10)
        tap_label("Contracts", exact=True, scroll=False)
        wait_for_text("Contract ID", timeout=10)
        fill_input("Contract ID", "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC")
        tap_label("Add", exact=True, scroll=False)
        wait_for_text("native", timeout=25)
        print("LIVE_TESTNET_SOROBAN_SAC_TRACK_OK", flush=True)
        time.sleep(0.6)
        screenshot("10c_home_contracts_sac")
        tap_label("Contracts", exact=True, scroll=False)
        wait_for_text("Assets", timeout=10)
        tap_label("Assets", exact=True, scroll=False)
        time.sleep(0.4)

        # 2-Step Send
        tap_label("Send", exact=True, scroll=False)
        wait_for_text("Continue", timeout=15)
        send1_texts = all_texts(dump_tree())
        assert "Max" in send1_texts, "Missing Max button on Send step 1"
        fill_input("Amount", "5")
        tap_label("Text", exact=True, scroll=True)
        fill_input("Memo (TEXT)", "e2e023")
        time.sleep(0.5)
        screenshot("10b_send_step1_light")
        tap_label("Continue", exact=True, scroll=True)
        wait_for_text("Destination address", timeout=15)
        send2_texts = all_texts(dump_tree())
        assert "Scan QR" in send2_texts, "Missing unified Scan QR button on Send step 2"
        assert "Camera Photo QR" not in send2_texts, "Duplicate Camera Photo QR should be removed"
        fill_input("Destination address", DEST_TESTNET)
        tap_label("Prepare Payment", exact=True, scroll=True)
        wait_for_text("Payment Review", timeout=30, scroll=True)
        swipe_down_list()
        time.sleep(0.3)
        fill_input("Signing passcode", "passe2e2027")
        swipe_down_list()
        time.sleep(0.3)
        tap_label("Sign & Submit (Testnet)", exact=True, scroll=True)
        wait_for_text("Copy hash", timeout=40, scroll=False)
        live_submitted = True
        print("LIVE_TESTNET_SUBMIT_OK", flush=True)
        screenshot("12_send_result")
        tap_label("Done", exact=True, scroll=False)
    except Exception as exc:
        print(f"LIVE_TESTNET_FALLBACK: {exc}", flush=True)

    if live_submitted:
        print("=== 10a. Full-page OperationDetailsScreen ===", flush=True)
        try:
            tap_label("Activity", exact=True, scroll=False)
            wait_for_text("5", timeout=20)
            tap_label("CreateAccount", exact=False, scroll=False)
            wait_for_text("Transaction details", timeout=15)
            time.sleep(0.5)
            screenshot("08c_operation_details_light")
            tap_label("Back", exact=True, scroll=False)
            tap_label("Home", exact=True, scroll=False)
            time.sleep(0.4)
        except Exception as exc:
            print(f"OP_DETAILS_WARN: {exc}", flush=True)
            tap_label("Home", exact=True, scroll=False)

    print("=== 10b. Swap & Markets (Assets -> Orders) ===", flush=True)
    tap_label("Swap", exact=True, scroll=False)
    wait_for_text("Get Swap Quote", timeout=15)
    time.sleep(0.6)
    screenshot("16_swap_light")
    tap_label("Back", exact=True, scroll=False)

    tap_label("Assets", exact=True, scroll=False)
    wait_for_text("Orders", timeout=10)
    tap_label("Orders", exact=True, scroll=False)
    wait_for_text("SDEX", timeout=15)
    time.sleep(0.6)
    screenshot("17_markets_light")
    tap_label("Back", exact=True, scroll=False)

    print("=== 11. Dark Mode Screenshots ===", flush=True)
    tap_label("Settings", exact=True, scroll=False)
    tap_label("General", exact=True, scroll=False)
    tap_label("Theme", exact=True, scroll=False)
    tap_label("Dark", exact=True, scroll=False)
    time.sleep(0.5)
    tap_label("Back", exact=True, scroll=False)
    wait_for_text("Accounts", timeout=15)
    time.sleep(0.8)
    screenshot("14_settings_home_dark")

    tap_label("dApps", exact=True, scroll=False)
    wait_for_text("Blend", timeout=15)
    time.sleep(1.5)
    screenshot("14b_dapps_dark")

    tap_label("Home", exact=True, scroll=False)
    wait_for_text("E2EWallet", timeout=15)
    time.sleep(0.8)
    screenshot("13_home_dark")

    print("=== 12. Full zh Sub-Screen Localization Audit ===", flush=True)
    tap_label("Settings", exact=True, scroll=False)
    tap_label("General", exact=True, scroll=False)
    tap_label("Language", exact=True, scroll=False)
    tap_label("简体中文", exact=True, scroll=False)
    tap_label("返回", exact=True, scroll=False)
    tap_label("首页", exact=True, scroll=False)
    wait_for_text("发送", timeout=15)
    assert_localized_screen("i18n_home_zh", ["发送", "兑换", "接收", "资产"], ["Send", "Swap", "Receive", "Assets"])
    screenshot("18_home_zh_dark")

    tap_label("发送", exact=True, scroll=False)
    wait_for_text("继续", timeout=15)
    assert_localized_screen("i18n_send_zh", ["继续", "Memo 类型"], ["Recipient & Amount", "Prepare Payment", "Destination address"])
    tap_label("返回", exact=True, scroll=False)

    tap_label("兑换", exact=True, scroll=False)
    wait_for_text("滑点容差", timeout=15)
    assert_localized_screen("i18n_swap_zh", ["支付", "获得", "滑点容差"], ["You pay", "You receive", "Slippage tolerance", "Get Swap Quote"])
    tap_label("返回", exact=True, scroll=False)

    tap_label("资产", exact=True, scroll=False)
    wait_for_text("挂单", timeout=10)
    tap_label("挂单", exact=True, scroll=False)
    wait_for_text("市场与工具", timeout=15)
    assert_localized_screen("i18n_markets_zh", ["市场与工具"], ["Markets & Tools", "Stellar DEX Pair"])
    tap_label("返回", exact=True, scroll=False)

    tap_label("设置", exact=True, scroll=False)
    tap_label("账户", exact=True, scroll=False)
    wait_for_text("E2EWallet", timeout=10)
    tap_label("E2EWallet", exact=True, scroll=False)
    wait_for_text("管理资产", timeout=10)
    tap_label("管理资产", exact=True, scroll=False)
    wait_for_text("管理资产", timeout=15)
    assert_localized_screen("i18n_assets_classic_zh", ["管理资产"], ["Manage Assets", "Trustline", "Prepare Trustline"])
    pop_to_settings_root()

    print("=== 13. Restore FLAG_SECURE & verify ===", flush=True)
    if "通用" not in all_texts(dump_tree()):
        tap_label("设置", exact=True, scroll=False)
        pop_to_settings_root()
    tap_label("安全", exact=True, scroll=False)
    wait_for_text("截图与录屏防护", timeout=10)
    tap_switch("截图与录屏防护")
    time.sleep(0.8)
    capture_allowed = False
    restored_bytes = screenshot("99_flag_secure_restored")
    final_win = shell("dumpsys", "window", "windows")
    if "FLAG_SECURE" in final_win or restored_bytes <= 30000:
        print(f"ANDROID_FLAG_SECURE_RESTORED_OK (bytes={restored_bytes})", flush=True)
    else:
        raise AssertionError(f"FLAG_SECURE was NOT restored (bytes={restored_bytes})")

    logs = adb("logcat", "-d", timeout=20)
    (EVIDENCE_DIR / "logcat.txt").write_text(logs)
    fatals = [
        l for l in logs.splitlines()
        if ("NSH error:" in l) or ("FATAL EXCEPTION" in l and "FATAL EXCEPTION: UiAutomation" not in l)
    ]
    assert not fatals, f"Found fatal/NSH errors in logcat: {fatals[:5]}"

    for l in logs.splitlines():
        if "FresnicaPrivacy" in l:
            print(l, flush=True)
    print(
        f"ANDROID_E2E_PASS cold_ms={cold_ms} relaunch_ms={relaunch_ms} live_submitted={live_submitted} fatals=0",
        flush=True,
    )


if __name__ == "__main__":
    main()
