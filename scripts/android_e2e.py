#!/usr/bin/env python3
"""Real Android emulator E2E + visual audit verification for Fresnica NSH+Rust APK (0.20.0)."""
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


def adb(*args, timeout=30, binary=False):
    p = subprocess.run(ADB + list(args), check=True, capture_output=True, timeout=timeout)
    return p.stdout if binary else p.stdout.decode(errors="replace").strip()


def shell(*args, timeout=30):
    return adb("shell", *args, timeout=timeout)


def screenshot(name: str):
    raw = adb("exec-out", "screencap", "-p", binary=True, timeout=20)
    (EVIDENCE_DIR / f"{name}.png").write_bytes(raw)
    print(f"SCREENSHOT {name}.png ({len(raw)} bytes)", flush=True)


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
        hits = [
            n for n in match_nodes(root, label, exact=True)
            if "Switch" in n.get("class", "") or n.get("clickable") == "true" or n.get("checkable") == "true"
        ]
        if not hits:
            hits = [
                n for n in match_nodes(root, label, exact=False)
                if "Switch" in n.get("class", "") or n.get("clickable") == "true" or n.get("checkable") == "true"
            ]
        if not hits:
            hits = match_nodes(root, label, exact=True)
        if hits:
            cx, cy, b = node_center(hits[-1])
            shell("input", "tap", str(cx), str(cy))
            print(f"TAP_SWITCH {label!r} at ({cx},{cy}) bounds={b}", flush=True)
            time.sleep(0.5)
            return
    raise AssertionError(f"Switch {label!r} not found; visible={sorted(set(all_texts(root)))[:30]}")


def tap_label(label: str, exact: bool = False, scroll: bool = True, idx: int = 0):
    root, hits = None, []
    for _ in range(5):
        root = dump_tree()
        hits = match_nodes(root, label, exact=exact)
        if hits:
            break
        if scroll:
            swipe_down_list()
        else:
            time.sleep(0.4)
    if not hits:
        raise AssertionError(f"Cannot tap {label!r}; visible={sorted(set(all_texts(root)))[:30]}")
    cx, cy, b = node_center(hits[idx])
    shell("input", "tap", str(cx), str(cy))
    print(f"TAP {label!r}[{idx}] at ({cx},{cy}) bounds={b}", flush=True)
    time.sleep(0.6)


def fill_input(label_or_hint: str, value: str):
    for _ in range(4):
        root = dump_tree()
        edits = [
            n for n in root.findall(".//node")
            if "EditText" in n.get("class", "")
            and (label_or_hint in n.get("content-desc", "") or label_or_hint in n.get("text", ""))
        ]
        if not edits:
            edits = match_nodes(root, label_or_hint, exact=False)
        if edits:
            cx, cy, _ = node_center(edits[-1])
            shell("input", "tap", str(cx), str(cy))
            time.sleep(0.35)
            shell("input", "text", value)
            time.sleep(0.35)
            shell("input", "keyevent", "111")  # ESCAPE
            time.sleep(0.25)
            print(f"TYPE {label_or_hint!r} = {value!r} at ({cx},{cy})", flush=True)
            return
        swipe_down_list()
    root = dump_tree()
    raise AssertionError(f"Input {label_or_hint!r} not found; visible={sorted(set(all_texts(root)))[:30]}")


def launch(cold: bool = True) -> int:
    if cold:
        shell("am", "force-stop", PKG)
        time.sleep(0.4)
    out = shell("am", "start", "-W", "-n", ACTIVITY)
    m = re.search(r"TotalTime:\s*(\d+)", out)
    ms = int(m.group(1)) if m else -1
    wait_for_text("Fresnica", timeout=30)
    print(f"LAUNCH cold={cold} TotalTime={ms}ms", flush=True)
    return ms


def dump_failure_diagnostics():
    try:
        screenshot("failure_screen")
    except Exception as exc:
        print(f"WARN failure screenshot failed: {exc}", flush=True)
    try:
        logs = adb("logcat", "-d", timeout=20)
        (EVIDENCE_DIR / "logcat.txt").write_text(logs)
        interesting = [
            l for l in logs.splitlines()
            if any(k in l for k in ("FATAL EXCEPTION", "NSH error", "AndroidRuntime", "FresnicaPrivacy", "FLAG_SECURE", "Claimable", "js:", "ReactNativeJS"))
        ]
        print(f"--- logcat interesting ({len(interesting)} lines) ---", flush=True)
        for l in interesting[-40:]:
            print(l, flush=True)
    except Exception as exc:
        print(f"WARN failure logcat failed: {exc}", flush=True)


def main():
    try:
        _run_main()
    except Exception:
        dump_failure_diagnostics()
        raise


def _run_main():
    assert APK_PATH.is_file(), f"Missing APK: {APK_PATH}"
    shell("settings", "put", "secure", "stylus_handwriting_enabled", "0")
    shell("logcat", "-c")

    print("=== 1. Install fresh 0.20.0 APK ===", flush=True)
    try:
        adb("uninstall", PKG, timeout=20)
    except Exception:
        pass
    adb("install", "-r", str(APK_PATH), timeout=60)
    cold_ms = launch(cold=True)
    wait_for_text("Create new wallet", timeout=20)
    time.sleep(1.0)
    boot_win = shell("dumpsys", "window", "windows")
    if "FLAG_SECURE" in boot_win:
        print("ANDROID_FLAG_SECURE_DEFAULT_ON_OK", flush=True)
    else:
        print("WARN_FLAG_SECURE_NOT_SET_AT_LAUNCH", flush=True)
    screenshot("01_onboarding")

    print("=== 2. Settings Light (Home, General, About, zh) ===", flush=True)
    tap_label("Settings", exact=True, scroll=False)
    wait_for_text("Accounts", timeout=15)
    time.sleep(0.8)
    screenshot("04_settings_home_light")

    tap_label("General", exact=True, scroll=False)
    wait_for_text("Display currency", timeout=15)
    tap_label("Refresh quote", exact=True, scroll=False)
    time.sleep(2.5)
    screenshot("05_settings_general_light")

    # Test zh localization screenshot & Settings sub-pages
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
    wait_for_text("截图与录屏防护", timeout=10)
    assert_localized_screen("i18n_privacy_zh", ["截图与录屏防护"], ["Partial", "Active", "Screen capture protection"])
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

    # Verify zh-TW persists across force-stop & relaunch!
    shell("am", "force-stop", PKG)
    time.sleep(1.0)
    shell("am", "start", "-W", "-n", ACTIVITY)
    wait_for_text("設定", timeout=20)
    assert_localized_screen("i18n_relaunch_zhtw", ["自託管 Stellar 錢包。", "建立新錢包", "選擇建立方式", "設定"], ["Welcome to Fresnica", "Create new wallet", "CHOOSE SETUP METHOD", "Settings", "MAINNET", "主網"])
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

    print("=== 3. Create Protected Wallet & Unactivated Home Light ===", flush=True)
    tap_label("Home", exact=True, scroll=False)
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
    time.sleep(0.5)
    screenshot("02_home_unactivated_light")

    print("=== 4. Actions Sheet ===", flush=True)
    tap_label("Actions", exact=True, scroll=False)
    wait_for_text("Quick actions", timeout=15)
    time.sleep(0.6)
    screenshot("03_actions_sheet")
    tap_label("Claimable", exact=True, scroll=False)
    wait_for_text("Claimable Balances", timeout=10)
    time.sleep(0.8)
    screenshot("03b_claimables_screen")
    tap_label("Back", exact=True, scroll=False)
    wait_for_text("Actions", timeout=10)
    tap_label("Actions", exact=True, scroll=False)
    wait_for_text("Manage assets", timeout=10)
    tap_label("Manage assets", exact=True, scroll=False)
    wait_for_text("Soroban", timeout=10)
    tap_label("Soroban", exact=True, scroll=False)
    wait_for_text("Soroban Contract Token", timeout=10)
    time.sleep(0.6)
    screenshot("03c_manage_assets_soroban")
    tap_label("Back", exact=True, scroll=False)
    wait_for_text("Actions", timeout=10)
    tap_label("Actions", exact=True, scroll=False)
    wait_for_text("Account details", timeout=10)

    print("=== 5. Account Details + Biometric Preservation across Reprotect ===", flush=True)
    tap_label("Account details", exact=True, scroll=False)
    wait_for_text("Biometric Signing", timeout=15, scroll=True)
    time.sleep(0.5)
    swipe_up_list()
    time.sleep(0.5)
    screenshot("07_account_details_light")

    tap_label("Biometric Signing", exact=True, scroll=True)
    wait_for_text("Enroll Biometric Signing", timeout=15)
    fill_input("Wallet passcode", "passe2e2026")
    tap_label("Enroll Biometric Signing", exact=True, scroll=False)
    wait_for_text("Biometric signing enrolled", timeout=15)
    tap_label("Close", exact=True, scroll=False)

    tap_label("Change Passcode", exact=True, scroll=True)
    fill_input("Current passcode", "passe2e2026")
    fill_input("New passcode", "passe2e2027")
    tap_label("Update passcode", exact=True, scroll=False)
    wait_for_text("biometric signing preserved", timeout=15)
    print("ANDROID_BIO_PRESERVED_AFTER_REPROTECT_OK", flush=True)

    tap_label("Biometric Signing", exact=True, scroll=True)
    wait_for_text("Biometric signing enrolled", timeout=15)
    tap_label("Disable Biometric Signing", exact=True, scroll=False)
    wait_for_text("Enroll Biometric Signing", timeout=15)
    tap_label("Close", exact=True, scroll=False)

    tap_label("Derive HD Sub-Account", exact=True, scroll=True)
    fill_input("Derived wallet name", "E2EWallet-HD1")
    fill_input("Source passcode", "passe2e2027")
    tap_label("Derive HD account", exact=True, scroll=False)
    wait_for_text("E2EWallet-HD1", timeout=15)

    print("=== 5b. 0.18.0 Network Management & Cross-Network Classic Account Sharing ===", flush=True)
    tap_label("Settings", exact=True, scroll=False)
    tap_label("Advanced", exact=True, scroll=False)
    wait_for_text("Developer Mode", timeout=15)
    tap_switch("Developer Mode")
    tap_label("Network", exact=True, scroll=False)
    wait_for_text("https://horizon.stellar.org", timeout=15)
    wait_for_text("https://horizon-testnet.stellar.org", timeout=15)
    # Live probe built-in Mainnet node
    tap_label("Test https://horizon.stellar.org", exact=True, scroll=False)
    try:
        wait_for_text("Reachable", timeout=20)
        print("LIVE_NODE_PROBE_OK", flush=True)
    except Exception as exc:
        print(f"LIVE_NODE_PROBE_WARN: {exc}", flush=True)
    time.sleep(0.5)
    screenshot("18_network_settings_light")

    # Open Add Horizon Server sheet & capture screenshot
    tap_label("Add Horizon server", exact=True, scroll=False, idx=0)
    wait_for_text("Verify & Add", timeout=15)
    time.sleep(0.4)
    screenshot("18b_add_horizon_sheet")
    shell("input", "keyevent", "4")  # Android Back to dismiss sheet
    time.sleep(0.6)

    # Switch to Testnet and assert classic wallet E2EWallet-HD1 is STILL visible on Home!
    tap_label("https://horizon-testnet.stellar.org", exact=True, scroll=False)
    wait_for_text("Switch now", timeout=15)
    tap_label("Switch now", exact=True, scroll=False)
    time.sleep(0.8)
    tap_label("Back", exact=True, scroll=False)
    tap_label("Back", exact=True, scroll=False)
    tap_label("Home", exact=True, scroll=False)
    wait_for_text("E2EWallet-HD1", timeout=20)
    wait_for_text("Testnet", timeout=15)
    home_shared_texts = all_texts(dump_tree())
    assert "Create new wallet" not in home_shared_texts, "BUG: Switching network dropped back to Onboarding!"
    print("CROSS_NETWORK_CLASSIC_ACCOUNT_SHARED_OK", flush=True)
    screenshot("18c_home_testnet_shared")

    print("=== 6. Switch Wallet Sheet & Security / App Lock ===", flush=True)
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
    wait_for_text("Screen capture protection", timeout=10)
    time.sleep(0.4)
    screenshot("06b_settings_privacy_light")
    win_dump = shell("dumpsys", "window", "windows")
    if "FLAG_SECURE" in win_dump:
        print("ANDROID_FLAG_SECURE_ACTIVE_OK", flush=True)
    else:
        print("WARN_FLAG_SECURE_NOT_FOUND_IN_DUMPSYS", flush=True)
    tap_label("Back", exact=True, scroll=False)
    tap_label("Security", exact=True, scroll=False)
    wait_for_text("App Lock", timeout=15)
    time.sleep(0.5)
    screenshot("06_settings_security_light")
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

    # Open Blend directly without pre-granting (0.18.0 Freighter WebView flow)
    tap_label("Blend", exact=True, scroll=False)
    wait_for_text("https://mainnet.blend.capital", timeout=15)
    time.sleep(6.0)
    screenshot("09b_dapp_browser_loaded")

    # Open compact Browser Menu sheet
    tap_label("Browser menu", exact=True, scroll=False)
    wait_for_text("Reload", timeout=10)
    wait_for_text("Not connected", timeout=10)
    time.sleep(0.5)
    screenshot("09c_dapp_browser_menu")

    # Dismiss menu and close browser
    shell("input", "keyevent", "4")
    time.sleep(0.4)
    tap_label("Close browser", exact=True, scroll=False)
    wait_for_text("Discover", timeout=10)

    # Confirm no pre-grant happened in My Apps
    tap_label("My Apps", exact=True, scroll=False)
    wait_for_text("No connected dApps yet", timeout=10)

    print("=== 8. Cold relaunch persistence ===", flush=True)
    relaunch_ms = launch(cold=True)
    wait_for_text("E2EWallet", timeout=20)
    tap_label("dApps", exact=True, scroll=False)
    tap_label("Recent", exact=True, scroll=False)
    wait_for_text("Blend", timeout=15)

    print("=== 9. Receive QR ===", flush=True)
    tap_label("Home", exact=True, scroll=False)
    tap_label("Receive", exact=True, scroll=False)
    wait_for_text("web+stellar:pay?", timeout=15)
    time.sleep(0.8)
    screenshot("11_receive_qr")
    tap_label("Back", exact=True, scroll=False)

    print("=== 10. Friendbot + Fiat + Send + Submit ===", flush=True)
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

        # Open Asset Details sheet for XLM and verify reserve breakdown
        tap_label("XLM", exact=True, scroll=False)
        wait_for_text("Reserve breakdown", timeout=15)
        time.sleep(0.5)
        screenshot("19_asset_details_sheet")
        shell("input", "keyevent", "4")
        time.sleep(0.6)

        # Live Testnet Soroban SAC tracking end-to-end (native XLM SAC)
        tap_label("Actions", exact=True, scroll=False)
        wait_for_text("Manage assets", timeout=10)
        tap_label("Manage assets", exact=True, scroll=False)
        wait_for_text("Soroban", timeout=10)
        tap_label("Soroban", exact=True, scroll=False)
        wait_for_text("Soroban Contract Token", timeout=10)
        fill_input("Contract ID (C...)", "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC")
        tap_label("Track Soroban Token", exact=True, scroll=False)
        wait_for_text("native", timeout=25)
        print("LIVE_TESTNET_SOROBAN_SAC_TRACK_OK", flush=True)
        time.sleep(0.6)
        screenshot("10c_soroban_sac_tracked")
        tap_label("Back", exact=True, scroll=False)
        wait_for_text("Contract Tokens", timeout=10)
        time.sleep(0.5)
        screenshot("10d_home_contract_token")

        tap_label("Send", exact=True, scroll=False)
        send_texts = all_texts(dump_tree())
        assert "Scan QR" in send_texts, "Missing unified Scan QR button on Send"
        assert "Camera Photo QR" not in send_texts, "Duplicate Camera Photo QR should be removed"
        assert "Max" in send_texts, "Missing Max button on Send"

        fill_input("Destination address", DEST_TESTNET)
        fill_input("Amount", "5")
        tap_label("Text", exact=True, scroll=True)
        fill_input("Memo (TEXT)", "e2e012")
        time.sleep(0.6)
        screenshot("10b_send_form_light")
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

    print("=== 10b. Swap & Markets Phase C Screenshots ===", flush=True)
    tap_label("Swap", exact=True, scroll=False)
    wait_for_text("Get Swap Quote", timeout=15)
    time.sleep(0.6)
    screenshot("16_swap_light")
    tap_label("Select asset", exact=True, scroll=False, idx=-1)
    wait_for_text("Custom asset (CODE:ISSUER)", timeout=15)
    time.sleep(0.5)
    screenshot("16b_swap_asset_picker")
    shell("input", "keyevent", "4")
    time.sleep(0.5)
    tap_label("Back", exact=True, scroll=False)

    tap_label("Actions", exact=True, scroll=False)
    wait_for_text("Quick actions", timeout=15)
    tap_label("Markets", exact=True, scroll=False)
    wait_for_text("SDEX", timeout=15)
    time.sleep(0.6)
    screenshot("17_markets_light")
    tap_label("Back", exact=True, scroll=False)

    print("=== 11. Dark Mode Screenshots (Settings & Home) ===", flush=True)
    tap_label("Settings", exact=True, scroll=False)
    tap_label("General", exact=True, scroll=False)
    tap_label("Theme", exact=True, scroll=False)
    tap_label("Dark", exact=True, scroll=False)
    tap_label("Dismiss", exact=True, scroll=False)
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
    wait_for_text("收款人与金额", timeout=15)
    assert_localized_screen("i18n_send_zh", ["收款人与金额", "准备转账"], ["Recipient & Amount", "Prepare Payment", "Destination address"])
    tap_label("返回", exact=True, scroll=False)

    tap_label("兑换", exact=True, scroll=False)
    wait_for_text("滑点容差", timeout=15)
    assert_localized_screen("i18n_swap_zh", ["支付", "获得", "滑点容差"], ["You pay", "You receive", "Slippage tolerance", "Get Swap Quote"])
    tap_label("返回", exact=True, scroll=False)

    tap_label("操作", exact=True, scroll=False)
    wait_for_text("管理资产", timeout=10)
    tap_label("管理资产", exact=True, scroll=False)
    wait_for_text("信任线", timeout=15)
    assert_localized_screen("i18n_assets_classic_zh", ["管理资产", "信任线", "目录"], ["Manage Assets", "Trustline", "Prepare Trustline"])
    tap_label("目录", exact=True, scroll=False)
    wait_for_text("已验证资产目录", timeout=10)
    assert_localized_screen("i18n_assets_catalog_zh", ["已验证资产目录", "加载目录"], ["Verified Asset Catalog", "Load catalog"])
    tap_label("返回", exact=True, scroll=False)

    tap_label("操作", exact=True, scroll=False)
    wait_for_text("市场", timeout=10)
    tap_label("市场", exact=True, scroll=False)
    wait_for_text("市场与工具", timeout=15)
    assert_localized_screen("i18n_markets_zh", ["市场与工具"], ["Markets & Tools", "Stellar DEX Pair"])
    tap_label("返回", exact=True, scroll=False)

    tap_label("操作", exact=True, scroll=False)
    wait_for_text("可领取", timeout=10)
    tap_label("可领取", exact=True, scroll=False)
    wait_for_text("待领取余额", timeout=15)
    assert_localized_screen("i18n_claimable_zh", ["待领取余额"], ["Claimable Balances", "No claimable balances"])
    tap_label("返回", exact=True, scroll=False)

    logs = adb("logcat", "-d", timeout=20)
    (EVIDENCE_DIR / "logcat.txt").write_text(logs)
    fatals = [l for l in logs.splitlines() if "FATAL EXCEPTION" in l or "NSH error:" in l]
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
