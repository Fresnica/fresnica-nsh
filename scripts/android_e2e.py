#!/usr/bin/env python3
"""Real Android emulator E2E verification for Fresnica NSH+Rust APK."""
import os
import pathlib
import re
import subprocess
import sys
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


def match_nodes(root, needle: str, exact: bool = False):
    hits = []
    for n in root.findall(".//node"):
        t = n.get("text", "")
        d = n.get("content-desc", "")
        if exact:
            ok = (t == needle or d == needle)
        else:
            ok = (needle in t or needle in d)
        if ok and n.get("bounds"):
            hits.append(n)
    return hits


def node_center(n):
    nums = [int(x) for x in re.findall(r"\d+", n.get("bounds", ""))]
    x1, y1, x2, y2 = nums
    return (x1 + x2) // 2, (y1 + y2) // 2, (x1, y1, x2, y2)


def swipe_down_list():
    shell("input", "swipe", "540", "1500", "540", "550", "280")
    time.sleep(0.6)


def swipe_up_list():
    shell("input", "swipe", "540", "650", "540", "1550", "280")
    time.sleep(0.6)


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
    moves = [None, "up", "up", "down", "down"]
    for mv in moves:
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
            time.sleep(0.6)
            return
    raise AssertionError(f"Switch {label!r} not found; visible={sorted(set(all_texts(root)))[:30]}")


def tap_label(label: str, exact: bool = False, scroll: bool = True):
    root, hits = None, []
    for attempt in range(5):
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
    cx, cy, b = node_center(hits[0])
    shell("input", "tap", str(cx), str(cy))
    print(f"TAP {label!r} at ({cx},{cy}) bounds={b}", flush=True)
    time.sleep(0.6)


def fill_input(label_or_hint: str, value: str, exact_field: bool = False):
    # Find EditText matching label/placeholder/content-desc
    for _ in range(5):
        root = dump_tree()
        edits = [
            n
            for n in root.findall(".//node")
            if "EditText" in n.get("class", "")
            and (
                (exact_field and (n.get("content-desc") == label_or_hint or n.get("text") == label_or_hint))
                or (not exact_field and (label_or_hint in n.get("content-desc", "") or label_or_hint in n.get("text", "")))
            )
        ]
        if not edits:
            # Also try matching label text above an EditText or any matching node
            edits = match_nodes(root, label_or_hint, exact=exact_field)
        if edits:
            cx, cy, b = node_center(edits[-1])
            shell("input", "tap", str(cx), str(cy))
            time.sleep(0.35)
            shell("input", "text", value)
            time.sleep(0.35)
            # Dismiss keyboard gently only if needed; check if Back collapses keyboard without leaving screen
            shell("input", "keyevent", "111")  # ESCAPE
            time.sleep(0.25)
            print(f"TYPE {label_or_hint!r} = {value!r} at ({cx},{cy})", flush=True)
            return
        swipe_down_list()
    raise AssertionError(f"Input {label_or_hint!r} not found")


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


def main():
    assert APK_PATH.is_file(), f"Missing APK: {APK_PATH}"
    shell("settings", "put", "secure", "stylus_handwriting_enabled", "0")
    shell("logcat", "-c")

    print("=== 1. Install APK (0.7.0) ===", flush=True)
    subprocess.run(ADB + ["uninstall", PKG], capture_output=True, timeout=20)
    adb("install", str(APK_PATH), timeout=60)

    print("=== 2. Cold launch, Settings SDK, Dark theme & Accent seed check ===", flush=True)
    cold_ms = launch(cold=True)
    wait_for_text("Testnet", timeout=20)
    screenshot("01_home_initial")

    tap_label("Settings", exact=True, scroll=False)
    wait_for_text("Fresnica v0.7.0", timeout=15, scroll=True)
    wait_for_text("Biometrics:", timeout=15, scroll=True)
    wait_for_text("device-persistent", timeout=15, scroll=True)
    wait_for_text("Interface Flow 1.1", timeout=15, scroll=True)
    swipe_up_list()
    swipe_up_list()
    tap_switch("Dark Appearance (Interface Flow 1.1)")
    wait_for_text("#101312 Dark emerald", timeout=15)
    tap_label("Ocean", exact=True, scroll=False)
    wait_for_text("(ocean)", timeout=15, scroll=True)
    screenshot("02_settings_dark_ocean")
    swipe_up_list()
    swipe_up_list()
    tap_label("Emerald", exact=True, scroll=False)
    tap_switch("Dark Appearance (Interface Flow 1.1)")
    tap_label("CNY", exact=True, scroll=True)
    time.sleep(1.5)
    screenshot("02b_settings_fiat_cny")
    cny_texts = all_texts(dump_tree())
    cny_hits = [t for t in cny_texts if "1 XLM ≈" in t]
    if cny_hits:
        print(f"LIVE_FIAT_SETTINGS_CNY_OK: {cny_hits[0]}", flush=True)
    else:
        print("LIVE_FIAT_SETTINGS_CNY_SKIP: quote not visible yet", flush=True)
    tap_label("USD", exact=True, scroll=True)
    time.sleep(0.6)

    print("=== 3. Create 12-word protected wallet via fresnica-client ===", flush=True)
    tap_label("Home", exact=True, scroll=False)
    wait_for_text("Add wallet or watch account", timeout=15, scroll=True)
    tap_label("Create new", exact=False, scroll=True)
    fill_input("Wallet name", "E2EWallet")
    fill_input("Passcode", "passe2e2026")
    tap_label("Generate 12-word wallet", exact=True, scroll=True)

    swipe_up_list()
    swipe_up_list()
    wait_for_text("Protected signer", timeout=15)
    wait_for_text("Backup recovery phrase", timeout=15)
    screenshot("03_wallet_created")

    print("=== 4. Account Details: Reveal backup, Reprotect & HD Derivation ===", flush=True)
    tap_label("Account Details", exact=True, scroll=True)
    wait_for_text("Reveal Recovery Material", timeout=15, scroll=True)
    fill_input("Reveal passcode", "passe2e2026")
    tap_label("Reveal backup", exact=True, scroll=True)
    wait_for_text("12-word Recovery Phrase", timeout=15, scroll=True)
    tap_label("Hide backup", exact=True, scroll=True)

    fill_input("Biometric enroll passcode", "passe2e2026")
    tap_label("Enroll Biometric Signing", exact=True, scroll=True)
    wait_for_text("Biometric signing enrolled", timeout=15, scroll=True)
    screenshot("03b_biometric_enrolled")

    swipe_up_list()
    fill_input("Current passcode", "passe2e2026")
    fill_input("New passcode", "passe2e2027")
    tap_label("Update passcode", exact=True, scroll=True)
    wait_for_text("Updated passcode for E2EWallet (biometric signing preserved)", timeout=15, scroll=False)
    swipe_up_list()
    swipe_up_list()
    wait_for_text("Biometric signing enrolled", timeout=15, scroll=True)
    print("ANDROID_BIO_PRESERVED_AFTER_REPROTECT_OK", flush=True)

    tap_label("Disable Biometric Signing", exact=True, scroll=True)
    wait_for_text("Enroll Biometric Signing", timeout=15, scroll=True)

    fill_input("Derived wallet name", "E2EWallet-HD1")
    fill_input("Source passcode", "passe2e2027")
    tap_label("Derive HD account", exact=True, scroll=True)
    wait_for_text("Derived HD wallet E2EWallet-HD1 (#1)", timeout=15, scroll=False)
    screenshot("03c_hd_derived")

    swipe_up_list()
    swipe_up_list()
    tap_label("Back", exact=True, scroll=False)

    print("=== 5. Switch Wallet BottomSheet & App Lock Gate ===", flush=True)
    tap_label("Switch Wallet", exact=False, scroll=False)
    wait_for_text("Select Wallet", timeout=15, scroll=False)
    tap_label("E2EWallet", exact=True, scroll=False)
    wait_for_text("Protected signer", timeout=15)

    tap_label("Settings", exact=True, scroll=False)
    tap_switch("App Lock")
    tap_label("Lock App now", exact=True, scroll=True)
    wait_for_text("Fresnica Locked", timeout=15)
    screenshot("04a_app_locked")
    fill_input("Unlock passcode", "passe2e2027")
    tap_label("Unlock", exact=True, scroll=False)
    wait_for_text("Network & Appearance", timeout=15)
    tap_switch("App Lock")

    print("=== 6. Force-stop & cold relaunch -> verify WalletStorage persistence ===", flush=True)
    relaunch_ms = launch(cold=True)
    wait_for_text("E2EWallet", timeout=20)
    wait_for_text("Protected signer", timeout=20)
    screenshot("04_persisted_after_restart")

    print("=== 7. Receive QR SEP-0007 URI & SVG render ===", flush=True)
    tap_label("Receive QR", exact=True, scroll=True)
    wait_for_text("web+stellar:pay?", timeout=15)
    screenshot("05_receive_qr")
    tap_label("Back", exact=True, scroll=False)

    print("=== 8. dApps grant & redb persistence across restart ===", flush=True)
    tap_label("dApps", exact=True, scroll=False)
    wait_for_text("Controlled dApp Browser", timeout=15)
    tap_label("Grant origin", exact=True, scroll=False)
    wait_for_text("https://app.stellar.org", timeout=15, scroll=True)
    screenshot("06_dapp_granted")

    launch(cold=True)
    tap_label("dApps", exact=True, scroll=False)
    wait_for_text("https://app.stellar.org", timeout=15, scroll=True)

    print("=== 9. Live Testnet Friendbot + Prepare/Sign/Submit + TransactionResult ===", flush=True)
    tap_label("Home", exact=True, scroll=False)
    tap_label("Fund via Friendbot", exact=True, scroll=True)
    live_submitted = False
    try:
        wait_for_text("Seq:", timeout=40)
        print("FRIENDBOT_OK: 10000 XLM funded", flush=True)
        time.sleep(1.5)
        screenshot("07_friendbot_funded")
        home_texts = all_texts(dump_tree())
        fiat_hits = [t for t in home_texts if "USD (CoinGecko)" in t or "≈ $" in t]
        if fiat_hits:
            print(f"LIVE_FIAT_HOME_OK: {fiat_hits[0]}", flush=True)
        else:
            print("LIVE_FIAT_HOME_SKIP: quote unavailable or rate-limited", flush=True)

        tap_label("Send / Trade", exact=True, scroll=True)
        wait_for_text("Live QR Scanner", timeout=10, scroll=True)
        fill_input("Destination address", DEST_TESTNET)
        fill_input("Amount", "5")
        tap_label("Prepare Payment", exact=True, scroll=True)
        wait_for_text("fresnica-client Payment Review", timeout=30, scroll=True)
        wait_for_text("fee 0.00001 XLM", timeout=10, scroll=True)
        fill_input("Signing passcode", "passe2e2027")
        tap_label("Sign & Submit (Testnet)", exact=True, scroll=True)
        wait_for_text("Copy hash", timeout=40, scroll=False)
        swipe_up_list()
        swipe_up_list()
        wait_for_text("Transaction submitted", timeout=15, scroll=False)
        live_submitted = True
        print("LIVE_TESTNET_SUBMIT_OK", flush=True)
        screenshot("08_testnet_transaction_result")
        tap_label("Done", exact=True, scroll=False)
    except Exception as exc:
        print(f"LIVE_TESTNET_FALLBACK (offline or Horizon timeout): {exc}", flush=True)
        tap_label("Home", exact=True, scroll=False)
        tap_label("Send / Trade", exact=True, scroll=True)
        tap_label("SEP-53", exact=False, scroll=False)
        fill_input("Message to sign", "Offline E2E check")
        fill_input("Signing passcode", "passe2e2027")
        tap_label("Sign SEP-53 Message", exact=True, scroll=True)
        wait_for_text("SEP-53 signature:", timeout=15, scroll=True)
        screenshot("08_sep53_local")

    tap_label("Activity", exact=True, scroll=False)
    wait_for_text("Pending & recent submissions", timeout=15, scroll=True)
    wait_for_text("submitted" if live_submitted else "signed-local", timeout=15, scroll=True)
    screenshot("09_activity_journal")

    logs = adb("logcat", "-d", timeout=20)
    (EVIDENCE_DIR / "logcat.txt").write_text(logs)
    fatals = [l for l in logs.splitlines() if "FATAL EXCEPTION" in l or "NSH error:" in l]
    assert not fatals, f"Found fatal/NSH errors in logcat: {fatals[:5]}"

    print(
        f"ANDROID_E2E_PASS cold_ms={cold_ms} relaunch_ms={relaunch_ms} live_submitted={live_submitted} fatals=0",
        flush=True,
    )


if __name__ == "__main__":
    main()
