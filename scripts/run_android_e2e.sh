#!/usr/bin/env bash
set -euo pipefail
POC=/opt/fresnica/work/nsh-poc-20261214
APP=/opt/fresnica/fresnica-app
. "$APP/scripts/env-0.10.sh"

cleanup() {
  "$ANDROID_HOME/platform-tools/adb" -s emulator-5556 emu kill >/dev/null 2>&1 || true
  if [ -n "${EMU_PID:-}" ]; then
    kill "$EMU_PID" >/dev/null 2>&1 || true
    wait "$EMU_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

adb -s emulator-5556 emu kill >/dev/null 2>&1 || true
sleep 1

nohup "$ANDROID_HOME/emulator/emulator" -avd FresnicaWp08 -port 5556 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect </dev/null >/tmp/fresnica-emu.log 2>&1 &
EMU_PID=$!

export ANDROID_SERIAL=emulator-5556
adb -s emulator-5556 wait-for-device </dev/null
for i in $(seq 1 90); do
  boot=$(adb -s emulator-5556 shell getprop sys.boot_completed </dev/null 2>/dev/null | tr -d '\r' || true)
  if [ "$boot" = "1" ]; then
    echo "EMULATOR_BOOTED after $((i*2))s"
    break
  fi
  sleep 2
done
adb -s emulator-5556 shell wm dismiss-keyguard </dev/null >/dev/null 2>&1 || true
sleep 3

python3 "$APP/scripts/android_e2e.py"
