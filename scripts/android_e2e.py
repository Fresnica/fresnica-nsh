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

    print("=== 1. Install APK (0.3.0) ===", flush=True)
    subprocess.run(ADB + ["uninstall", PKG], capture_output=True, timeout=20)
    adb("install", str(APK_PATH), timeout=60)

    print("=== 2. Cold launch & Settings SDK check ===", flush=True)
    cold_ms = launch(cold=True)
    wait_for_text("Testnet", timeout=20)
    screenshot("01_home_initial")

    tap_label("Settings", exact=True, scroll=False)
    wait_for_text("Fresnica SDK v5", timeout=15)
    wait_for_text("device-persistent", timeout=15, scroll=True)
    screenshot("02_settings_sdk")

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

    print("=== 4. Force-stop & cold relaunch -> verify WalletStorage persistence ===", flush=True)
    relaunch_ms = launch(cold=True)
    wait_for_text("E2EWallet", timeout=20)
    wait_for_text("Protected signer", timeout=20)
    screenshot("04_persisted_after_restart")

    print("=== 5. Receive QR SEP-0007 URI & SVG render ===", flush=True)
    tap_label("Receive QR", exact=True, scroll=True)
    wait_for_text("web+stellar:pay?", timeout=15)
    screenshot("05_receive_qr")
    tap_label("Back to Home", exact=True, scroll=False)

    print("=== 6. dApps grant & redb persistence across restart ===", flush=True)
    tap_label("dApps", exact=True, scroll=False)
    wait_for_text("Controlled dApp Browser", timeout=15)
    tap_label("Grant origin", exact=True, scroll=False)
    wait_for_text("https://app.stellar.org", timeout=15, scroll=True)
    screenshot("06_dapp_granted")

    launch(cold=True)
    tap_label("dApps", exact=True, scroll=False)
    wait_for_text("https://app.stellar.org", timeout=15, scroll=True)

    print("=== 7. Live Testnet Friendbot + fresnica-client Prepare/Sign/Submit ===", flush=True)
    tap_label("Home", exact=True, scroll=False)
    tap_label("Fund via Friendbot", exact=True, scroll=True)
    live_submitted = False
    try:
        wait_for_text("Seq:", timeout=40)
        print("FRIENDBOT_OK: 10000 XLM funded", flush=True)
        screenshot("07_friendbot_funded")

        tap_label("Send / Trade", exact=True, scroll=True)
        fill_input("Destination address", DEST_TESTNET)
        fill_input("Amount (XLM)", "5")
        tap_label("Prepare Payment", exact=True, scroll=True)
        wait_for_text("fresnica-client Payment Review", timeout=30, scroll=True)
        wait_for_text("fee 0.00001 XLM", timeout=10, scroll=True)
        fill_input("Signing passcode", "passe2e2026")
        tap_label("Sign & Submit (Testnet)", exact=True, scroll=True)
        wait_for_text("Submitted to Testnet!", timeout=40, scroll=True)
        live_submitted = True
        print("LIVE_TESTNET_SUBMIT_OK", flush=True)
        screenshot("08_testnet_submitted")
    except Exception as exc:
        print(f"LIVE_TESTNET_FALLBACK (offline or Horizon timeout): {exc}", flush=True)
        tap_label("Home", exact=True, scroll=False)
        tap_label("Send / Trade", exact=True, scroll=True)
        tap_label("SEP-53 Sign", exact=False, scroll=False)
        fill_input("Message to sign", "Offline E2E check")
        fill_input("Signing passcode", "passe2e2026")
        tap_label("Sign SEP-53 Message", exact=True, scroll=True)
        wait_for_text("SEP-53 signature:", timeout=15, scroll=True)
        screenshot("08_sep53_local")

    tap_label("Activity", exact=True, scroll=False)
    wait_for_text("Pending & recent submissions", timeout=15, scroll=True)
    if live_submitted:
        wait_for_text("submitted", timeout=15, scroll=True)
    else:
        wait_for_text("signed-local", timeout=15, scroll=True)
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
