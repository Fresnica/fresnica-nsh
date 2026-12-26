#!/usr/bin/env bash
# Deterministically seed NSH's generated workspace lockfiles from git-tracked
# scripts/nsh-workspace.Cargo.lock so offline clean-clone verification never
# hits wasm-bindgen version-solver drift.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/scripts/nsh-workspace.Cargo.lock"
if [ ! -f "$SRC" ]; then
  echo "missing $SRC" >&2
  exit 1
fi
mkdir -p "$ROOT/.nsh/rust" "$ROOT/.nsh/rust-describe"
cp "$SRC" "$ROOT/.nsh/rust/Cargo.lock"
cp "$SRC" "$ROOT/.nsh/rust-describe/Cargo.lock"
echo "Seeded .nsh/rust/Cargo.lock and .nsh/rust-describe/Cargo.lock from scripts/nsh-workspace.Cargo.lock"
