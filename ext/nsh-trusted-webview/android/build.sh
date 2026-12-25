#!/bin/sh
set -eu
api=35
min_api=26
here=$(cd "$(dirname "$0")" && pwd)
aar="$here/nsh-trusted-webview.aar"
webkit_aar="$here/webkit-1.14.0.aar"
manifest="$here/AndroidManifest.xml"

sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
[ -n "$sdk" ] || { echo "error: ANDROID_HOME not set" >&2; exit 1; }
android_jar="$sdk/platforms/android-$api/android.jar"
[ -f "$android_jar" ] || { echo "error: missing $android_jar" >&2; exit 1; }
d8=$(ls -d "$sdk"/build-tools/*/d8 2>/dev/null | sort -V | tail -n 1 || true)
[ -n "$d8" ] || { echo "error: missing d8" >&2; exit 1; }
[ -f "$webkit_aar" ] || { echo "error: missing $webkit_aar" >&2; exit 1; }

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
mkdir -p "$out/classes" "$out/dex" "$out/aar" "$out/webkit"

(cd "$out/webkit" && jar xf "$webkit_aar" classes.jar)
webkit_jar="$out/webkit/classes.jar"

find "$here/java" -name '*.java' | sort | sed 's/.*/"&"/' >"$out/sources"
javac --release 11 -encoding UTF-8 -Xlint:all,-classfile     -cp "$android_jar:$webkit_jar" -d "$out/classes" @"$out/sources"

(cd "$out/classes" && find . -name '*.class' | sort >"$out/list")
(cd "$out/classes" && jar --create --date=2026-01-01T00:00:00Z --no-manifest     --file "$out/built.jar" @"$out/list")

# Verify combined dexing against minSdk 26
"$d8" --release --min-api "$min_api" --lib "$android_jar" --output "$out/dex" "$out/built.jar" "$webkit_jar"

cp "$manifest" "$out/aar/AndroidManifest.xml"
cp "$out/built.jar" "$out/aar/classes.jar"
(cd "$out/aar" && jar --create --date=2026-01-01T00:00:00Z --no-manifest     --file "$aar" AndroidManifest.xml classes.jar)

echo "built $aar ($(wc -c < "$aar") bytes)"
