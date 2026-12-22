# Fresnica (NSH + Rust)

NSH `0.10.1` + pure-Rust mobile implementation of **Fresnica Mobile** (`0.20.0`, build `27`), aligned with upstream React Native `Fresnica Mobile @ de7dbc40` and powered by `fresnica-ui-nsh` (`https://github.com/Fresnica/fresnica-ui-nsh`, `v1.3.0`) and `fresnica-client` / `fresnica-sdk` (`vendor/fresnica`, `native-sdk-v0.6.0`).

## Architecture Highlights

- **Verbatim Pure-TS Reuse (`src/core/ref/`)**: Business rules, state machines, and official 3-locale translation packs (`en`, `zh`, `zh-TW`) migrated directly from upstream mobile with automated parity guard (`scripts/check_i18n.py`).
- **Rust Native Bridge (`ext/fresnica-native/`)**:
  - `bridge.rs`: Wallet/HD/keystore, Horizon & Soroban RPC operations, multi-node auto-failover with live `primaryEndpoint` / `servedEndpoint` / `failoverUsed` telemetry, `/fee_stats` dynamic fee caching, single `tx_bad_seq` retry, Fee-Bump helpers, and `redb` SWR cache.
  - `blind_sign.rs`: Single-use 120s TTL anti-blind-signing review tickets (`BlindSignGate`), risk classifier (`low`/`medium`/`high`/`critical`), and Soroban RPC simulation preview.
  - `policy.rs`: Rust-side `SessionLockGate`, exact `i64` stroops swap quote/slippage math, and ledger-clock `ClaimPredicate` evaluator.
  - `wc.rs`: Pure-Rust WalletConnect v2 Sign crypto (`x25519-dalek`, `chacha20poly1305`, `hkdf`, `ed25519-dalek`), envelope codec, `did:key` Relay Auth JWT, CAIP-2 namespaces, and `redb` session persistence.
  - `sep7.rs`: `web+stellar:pay?` and `web+stellar:tx?` URI parsing & callback safety validation.
- **Standalone Privacy Module (`ext/nsh-privacy-shield/`)**: Native screen-capture protection (`FLAG_SECURE`) decoupled from wallet core.
- **UI & Navigation (`App.tsx`, `src/screens/`)**:
  - Native per-tab `NavStack` (`Home`, `Activity`, `dApps`, `Settings`) + optional FEX tab + swipeable `BottomSheet`s.
  - Always-visible `HomeScreen` top-right Horizon status badge driven by real health state:
    - Green: primary Horizon connected
    - Amber: failover to backup node or offline cache active
    - Red: all Horizon endpoints unreachable
  - `NetworkSheet` displays the active Horizon status banner and marks the serving fallback node when failover is active.
  - Full `window.fresnica` + Freighter compatibility bridge (`src/core/dappBridgeScript.ts`), OS deeplinks (`web+stellar:`, `fresnica:`, `wc:`), and native pull-to-refresh.
- **Official `#nshm` Modules**: `nsh-biometrics`, `nsh-secure-storage`, `nsh-scanner`, `nsh-extra` (`share` only).

## Quick Start

```sh
# Optional if building on a host with the internal toolchain env script:
# source scripts/env-0.10.sh

python3 scripts/check_i18n.py
nsh check .
nsh test .

# Single-ABI arm64-v8a release APK (< 20 MB):
bash scripts/build_release.sh

# Dual-ABI APK (arm64-v8a,x86_64) for emulator E2E:
bash scripts/build_release.sh --e2e

# Optional AAB / signed build:
bash scripts/build_release.sh --aab --keystore /path/to/release.jks --key-alias fresnica
```

## Documentation

- [`docs/ARCHITECTURE_CHANGES.md`](docs/ARCHITECTURE_CHANGES.md) — Architecture & Rust policy handoff notes for upstream mobile developers.
- [`docs/PHASE2_ACCEPTANCE.md`](docs/PHASE2_ACCEPTANCE.md) — Phase 2 verification matrix and known follow-ups.
- [`docs/PORTING_RULES.md`](docs/PORTING_RULES.md) — Reuse / adapt / Rust-offload / NSH-rewrite rules.
- [`docs/MANUAL_TEST_CHECKLIST.md`](docs/MANUAL_TEST_CHECKLIST.md) — Real-device QA checklist & open TODOs.

## Known Follow-ups

- Android system-capture/device validation for the guarded standalone `<Sheet>` dialog (including developer-mode capture-off).
- One-tap `Fee-Bump` button on `ActivityScreen` (Rust/TS APIs implemented & tested; pending-tx inner XDR persistence queued).
- Upstream `@creit.tech/stellar-wallets-kit` `FresnicaModule` PR, release keystore signing, iOS build, and real-device WalletConnect/deeplink QA.
