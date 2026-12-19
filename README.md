# Fresnica (NSH + `fresnica-client`)

NSH-first + pure-Rust mobile implementation of Fresnica Mobile powered by `fresnica-client` (`vendor/fresnica` synced to upstream `native-sdk-v0.6.0`, commit `5c396777`) on **`nsh 0.10.1` (`b799cb0`)**, implementing the **Interface Flow 1.1** design specification, **16/16 Fresnica Mobile feature-domain parity**, and **follow-up alignment through Fresnica Mobile `de7dbc40` (PR #318–#342)** using official `#nshm` ecosystem modules (`nsh-biometrics`, `nsh-secure-storage`, `nsh-scanner`, `nsh-extra`) with zero custom Java/Kotlin activity glue.

## Feature Parity Overview (`0.7.0` — Synced to Fresnica Mobile `de7dbc40`)

1. **Fresnica UI Design System in NSH (`nsh.json`, `src/ui/`, `src/i18n.ts`)**
   - **`Interface Flow 1.1` dual-appearance theme** (`Light` / `Dark`) + **4 Accent Theme Seeds** (`Emerald`, `Ocean`, `Violet`, `Amber`) synchronized via `nsh.json` `"theme"` and runtime `setTheme(toNshTheme(...))`.
   - **Shared components (`src/ui/components.tsx`)**: `AppBrandMark` & `TokenAvatar` (inline Fresnica/XLM artwork), WCAG-4.5 contrast-adjusted `AccountAvatar`, `Header` (UI-01/02), `ListRow` (UI-10/11), `SegmentedControl`, `SelectableChip`, `SwitchRow` (NSH `Switch`), `BottomSheet` (NSH `Dialog`), `TransactionResult` (UI-16/17), `StateView`, **masked `FieldInput` Show/Hide toggle** (PR #340), and `en` / `zh` i18n.
2. **Wallet Lifecycle, Biometrics, Privacy & Security (`HomeScreen`, `AccountDetailsScreen`, `App.tsx`)**
   - Watch-only, Generate 12-word mnemonic (with **Proof-of-Backup** word-position verification **or `"Backup later"` deferral** with persistent Home reminder, PR #333), Import BIP-39 phrase, Import `S...` secret key.
   - **HD Sub-Account Derivation** (`derive_hd_wallet`), **Recovery Backup Reveal** (`reveal_record`), **Passcode Reprotect** (`FresnicaSdk::reprotect`), Watch-only ↔ Protected signer attach/detach, atomic delete with `redb` dApp cascade.
   - **Whole-Transaction Biometric Signing (`nsh-biometrics 0.3.0` + `nsh-secure-storage 0.3.0` + `fresnica-client::system_auth`)**:
     - Covers **Payment**, **Swap**, **Trustline**, **SDEX Offer / Cancel**, **Claimable Balance**, **LP Withdraw**, **SEP-53**, and **dApp External XDR** (PR #337, #341).
     - **Preserves biometric enrollment across passcode change** (re-enrolls `system_auth` unlock key atomically into `SecureStorage`, failing closed on old key; PR #339).
     - **Direct `"Biometric Transaction Signing"` Settings toggle** (PR #339) + **local-error prepared handle preservation** so wrong passcode / biometric cancellation keeps the review retryable (PR #325, #341).
   - **Background Privacy Cover & Auto-Lock on Resume** via NSH `lifecycle()` (PR #335, #322).
   - **Developer Mode** (Mainnet write gate off by default, custom HTTPS Horizon/Soroban RPC node overrides, and redacted **Session Logs** `BottomSheet` with native `Share`).
3. **Stellar, DEX, AMM, Soroban, Valuation, State Consistency & dApps (`HomeScreen`, `SendScreen`, `ReceiveScreen`, `ActivityScreen`, `DappScreen`)**
   - **State Consistency**: `scopeEpoch` guards discard stale async balance/history/offer/claimable/LP responses after network or wallet switches (PR #325); `pushSessionSubmission` preserves ledger-backed terminal outcomes against late non-terminal updates (PR #318).
   - **Fiat Valuation (`src/state/valuation.ts`)**: Live CoinGecko `XLM` → **`USD` / `EUR` / `CNY`** estimates with exact integer `BigInt` math (`estimateFiat`, `xlmAmountFromFiat`), 60s multi-currency cache, 5-minute TTL validation, least-privilege `nsh.json` allowlist (`GET https://api.coingecko.com/api/v3/simple/price`), live preview under `Home` balance, `XLM` asset row, and `Send` amount, and full masking in **Discreet mode**.
   - Multi-asset `Payment` / `CreateAccount`, **Path Payment Strict Send `Swap`**, **Claimable Balances** (issuer label + watch-only hint, PR #329), **Liquidity Pools**, `Trustline` + verified `Asset Catalog`, `SDEX` order book / pair trades / open offers / cancel, **Anchor Discovery** (SEP-6/10/24), **Soroban Contract ABI** inspector, `SEP-53` signing, `SEP-0007` QR codec + **Live Camera QR Scanner (`nsh-scanner 0.2.0` `<ScannerView>`)** + `nsh-extra` (`["camera", "share"]`) photo QR & native `Share.show`, `Activity` filters (incl. **`Claimable`**, PR #323) + detail sheet (`Operation ID`, PR #321), `ContactStore` address book.
   - **Full-duplex Freighter + Fresnica dApp WebView bridge** with **`Disconnect`** button (PR #324), biometric approval keeping requests open on cancellation (PR #341), and live **`dapp.fchain.io/v1` directory** with `redb` offline fallback.

## Official `#nshm` Ecosystem Modules (`nsh 0.10.1`)

- `nsh-biometrics = "0.3.0"` — Android Biometrics / Face ID / Touch ID / Windows Hello / polkit (`LocalAuth`).
- `nsh-secure-storage = "0.3.0"` — AndroidKeyStore / Keychain backing `fresnica-client::system_auth` (`SecureStorage`).
- `nsh-scanner = "0.2.0"` — Live Camera2 / AVFoundation `<ScannerView>` with Rust `rxing` QR decoding.
- `nsh-extra = { version = "0.10.1", features = ["camera", "share"] }` — Camera photo capture & native OS `Share`.

## Verified Commands & Results (`0.7.0`)

```sh
# 0. Source isolated NSH 0.10.1 toolchain (leaves wp08/0.9.0 untouched)
. ./scripts/env-0.10.sh

# 1. Upstream reference client unit tests
(cd vendor/fresnica/reference/rust-client && cargo test -- --test-threads=2)

# 2. Rust crate + TypeScript app typecheck
nsh check .

# 3. Rust unit tests (9) + NSH headless TSX tests (20)
nsh test .

# 4. Build multi-ABI (arm64-v8a + x86_64) Android APK
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.7.0 --build 7

# 5. Real Android 35 KVM emulator E2E suite
bash scripts/run_android_e2e.sh
```

Verified on `saint`:
- `vendor/fresnica/reference/rust-client` `cargo test -- --test-threads=2`: `258 passed; 0 failed`.
- `nsh check .`: `✓ No type errors in .` (1 upstream doc-comment warning in `nsh-secure-storage/native`).
- `nsh test .`: `29 passed; 0 failed` (`9` Rust `fresnica-native` tests incl. `bridge_system_auth_external_xdr_and_reprotect_preservation` + `20` headless TSX tests incl. reprotect biometric preservation, deferred backup + Show/Hide password toggle, and background privacy cover + auto-lock).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `38,617,891` bytes, SHA-256 `709e9900e64e6a5d76290ab9a59ee695366ec9153bea8064aea01730b5aa0263`, `apksigner verify` v2/v3 PASS (`com.fresnica.app` `0.7.0` / `versionCode=7`, `targetSdkVersion=35`, permissions include `USE_BIOMETRIC`, `CAMERA`).
- `scripts/run_android_e2e.sh` on `FresnicaWp08` (Android 35 `x86_64` KVM): `ANDROID_E2E_PASS` (`cold_ms=247`, `relaunch_ms=284`, `live_submitted=True`, `fatals=0`) — verified `Fresnica v0.7.0`, live CoinGecko `CNY` rate (`1 XLM ≈ ¥0.8138 CNY · CoinGecko`), **real AndroidKeyStore biometric signing preservation across passcode reprotect (`ANDROID_BIO_PRESERVED_AFTER_REPROTECT_OK`)**, HD derivation, App Lock, live Friendbot 10,000 XLM funding + Home fiat estimate (`≈ $1,213.70 USD (CoinGecko)`), and live Testnet Payment (5 XLM) submission.
