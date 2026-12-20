#!/usr/bin/env bash
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP"
if [[ -f /opt/fresnica/work/nsh-poc-20261214/wp08/env.sh ]]; then
  . "$APP/scripts/env-0.10.sh"
fi

MODE="arm64"
FORMAT="apk"
SKIP_TESTS=0
KEYSTORE_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --e2e) MODE="e2e"; shift ;;
    --aab) FORMAT="aab"; shift ;;
    --skip-tests) SKIP_TESTS=1; shift ;;
    --keystore) KEYSTORE_ARGS+=(--keystore "$2"); shift 2 ;;
    --key-alias) KEYSTORE_ARGS+=(--key-alias "$2"); shift 2 ;;
    *) echo "Unknown arg: $1"; exit 2 ;;
  esac
done

echo "=== 1. Zero-tail i18n check ==="
python3 scripts/check_i18n.py

echo "=== 2. Type & Rust check ==="
nsh check .

if [[ "$SKIP_TESTS" -eq 0 ]]; then
  echo "=== 3. Test suite ==="
  nsh test .
fi

if [[ "$MODE" == "e2e" ]]; then
  ABIS="arm64-v8a,x86_64"
  OUT_FILE=".nsh/out/Fresnica.apk"
else
  ABIS="arm64-v8a"
  OUT_FILE=".nsh/out/Fresnica.${FORMAT}"
fi

echo "=== 4. Package ($FORMAT, abis=$ABIS) ==="
nsh package --target android --format "$FORMAT" --abi "$ABIS" "${KEYSTORE_ARGS[@]}"

if [[ -f "$OUT_FILE" ]]; then
  BYTES=$(stat -c "%s" "$OUT_FILE")
  SHA=$(sha256sum "$OUT_FILE" | awk '{print $1}')
  echo "ARTIFACT=$OUT_FILE BYTES=$BYTES SHA256=$SHA"
  if [[ "$FORMAT" == "apk" ]]; then
    unzip -l "$OUT_FILE" | grep "libnsh.so" || true
  fi
fi
