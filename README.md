# Fresnica (NSH + `fresnica-client`)

NSH-first + pure-Rust mobile implementation of Fresnica Mobile powered by `fresnica-client` (`vendor/fresnica` synced to upstream `native-sdk-v0.6.0`, commit `5c396777`) on **`nsh 0.10.1` (`b799cb0`)**, implementing the **Interface Flow 1.1** design specification and **16/16 Fresnica Mobile feature-domain parity** with official `#nshm` ecosystem modules (`nsh-biometrics`, `nsh-secure-storage`, `nsh-scanner`, `nsh-extra`) and zero custom Java/Kotlin activity glue.

## Feature Parity Overview (`0.6.0` — 16/16 Modules)

1. **Fresnica UI Design System in NSH (`nsh.json`, `src/ui/`, `src/i18n.ts`)**
   - **`Interface Flow 1.1` dual-appearance theme** (`Light` / `Dark`) + **4 Accent Theme Seeds** (`Emerald`, `Ocean`, `Violet`, `Amber`) synchronized via `nsh.json` `"theme"` and runtime `setTheme(toNshTheme(...))`.
   - **Shared components (`src/ui/components.tsx`)**: `AppBrandMark` & `TokenAvatar` (inline Fresnica/XLM artwork), WCAG-4.5 contrast-adjusted `AccountAvatar`, `Header` (UI-01/02), `ListRow` (UI-10/11), `SegmentedControl`, `SelectableChip`, `SwitchRow` (NSH `Switch`), `BottomSheet` (NSH `Dialog`), `TransactionResult` (UI-16/17), `StateView`, and `en` / `zh` i18n.
2. **Wallet Lifecycle, Biometrics & Security (`HomeScreen`, `AccountDetailsScreen`, `App.tsx`)**
   - Watch-only, Generate 12-word mnemonic (with **Proof-of-Backup** word-position verification), Import BIP-39 phrase, Import `S...` secret key.
   - **HD Sub-Account Derivation** (`derive_hd_wallet`), **Recovery Backup Reveal** (`reveal_record`), **Passcode Reprotect** (`FresnicaSdk::reprotect`), Watch-only ↔ Protected signer attach/detach, atomic delete with `redb` dApp cascade.
   - **Biometric Unlock & Signing (`nsh-biometrics 0.3.0` + `nsh-secure-storage 0.3.0` + `fresnica-client::system_auth`)**: `Enroll Biometric Signing` stores the `system_auth` unlock key in AndroidKeyStore / Keychain (`rustBackend`), enabling biometric unlock on the **App Lock Gate**, biometric SEP-53 signing, and biometric payment submission with automatic revocation on signer detach, passcode reprotect, or wallet removal.
   - **Developer Mode** (Mainnet write gate off by default, custom HTTPS Horizon/Soroban RPC node overrides, and redacted **Session Logs** `BottomSheet` with native `Share`).
3. **Stellar, DEX, AMM, Soroban, Valuation, Live Scanner & dApps (`HomeScreen`, `SendScreen`, `ReceiveScreen`, `ActivityScreen`, `DappScreen`)**
   - **Fiat Valuation (`src/state/valuation.ts`)**: Live CoinGecko `XLM` → **`USD` / `EUR` / `CNY`** estimates with exact integer `BigInt` math (`estimateFiat`, `xlmAmountFromFiat`), 60s multi-currency cache, 5-minute TTL validation, least-privilege `nsh.json` allowlist (`GET https://api.coingecko.com/api/v3/simple/price`), live preview under `Home` balance, `XLM` asset row, and `Send` amount, and full masking in **Discreet mode**.
   - Multi-asset `Payment` / `CreateAccount`, **Path Payment Strict Send `Swap`** (Horizon quote + integer slippage bounds + review + submit), **Claimable Balances** (list & claim), **Liquidity Pools** (reserves & withdraw), `Trustline` + verified `Asset Catalog`, `SDEX` order book / pair trades / open offers / cancel, **Anchor Discovery** (SEP-6/10/24), **Soroban Contract ABI** inspector, `SEP-53` signing, `SEP-0007` QR codec + **Live Camera QR Scanner (`nsh-scanner 0.2.0` `<ScannerView>`)** + `nsh-extra` (`["camera", "share"]`) photo QR & native `Share.show`, `Activity` filters + detail sheet, `ContactStore` address book.
   - **Full-duplex Freighter + Fresnica dApp WebView bridge** (`window.fresnica.request`, `window.freighterApi`, `window.__fresnicaReply`) + live **`dapp.fchain.io/v1` directory** with `redb` offline fallback.

## Official `#nshm` Ecosystem Modules (`nsh 0.10.1`)

- `nsh-biometrics = "0.3.0"` — Android Biometrics / Face ID / Touch ID / Windows Hello / polkit (`LocalAuth`).
- `nsh-secure-storage = "0.3.0"` — AndroidKeyStore / Keychain backing `fresnica-client::system_auth` (`SecureStorage`).
- `nsh-scanner = "0.2.0"` — Live Camera2 / AVFoundation `<ScannerView>` with Rust `rxing` QR decoding.
- `nsh-extra = { version = "0.10.1", features = ["camera", "share"] }` — Camera photo capture & native OS `Share`.

## Verified Commands & Results (`0.6.0`)

```sh
# 0. Source isolated NSH 0.10.1 toolchain (leaves wp08/0.9.0 untouched)
. ./scripts/env-0.10.sh

# 1. Upstream reference client unit tests
(cd vendor/fresnica/reference/rust-client && cargo test -- --test-threads=2)

# 2. Rust crate + TypeScript app typecheck
nsh check .

# 3. Rust unit tests (8) + NSH headless TSX tests (17)
nsh test .

# 4. Build multi-ABI (arm64-v8a + x86_64) Android APK
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.6.0 --build 6

# 5. Real Android 35 KVM emulator E2E suite
bash scripts/run_android_e2e.sh
```

Verified on `saint`:
- `vendor/fresnica/reference/rust-client` `cargo test -- --test-threads=2`: `258 passed; 0 failed`.
- `nsh check .`: `✓ No type errors in .` (1 upstream doc-comment warning in `nsh-secure-storage/native`).
- `nsh test .`: `25 passed; 0 failed` (`8` Rust `fresnica-native` tests + `17` headless TSX tests, including `system_auth` biometric enrollment/revocation, `<ScannerView>` sheet, and `valuation` via `nsh/test` `fetch` route stubbing).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `38,572,835` bytes, SHA-256 `83c9055784e989b33c981bd2f7e1adbd8119e9bbbc1309a3de89615d4a165437`, `apksigner verify` v2/v3 PASS (`com.fresnica.app` `0.6.0` / `versionCode=6`, `targetSdkVersion=35`, permissions include `USE_BIOMETRIC`, `CAMERA`).
- `scripts/run_android_e2e.sh` on `FresnicaWp08` (Android 35 `x86_64` KVM): `ANDROID_E2E_PASS` (`cold_ms=223`, `relaunch_ms=284`, `live_submitted=True`, `fatals=0`) — verified `Fresnica v0.6.0` / `Biometrics:` in Settings, `Interface Flow 1.1` Light/Dark + `Ocean`/`Emerald` accent seed, **live CoinGecko `CNY` rate (`1 XLM ≈ ¥0.8097 CNY · CoinGecko`)**, 12-word creation, `AccountDetails` backup reveal, `reprotect` passcode update, **real AndroidKeyStore `Biometric Signing` enroll/disable**, **HD sub-account derivation** (`E2EWallet-HD1`), `Switch Wallet` `BottomSheet`, **App Lock** lock/unlock gate, `WalletStorage` & `redb` dApp grant persistence across `force-stop`, SEP-0007 QR, `Live QR Scanner` button presence, live Testnet Friendbot 10,000 XLM funding + **live Home fiat estimate (`≈ $1,207.07 USD (CoinGecko)`)**, and live Testnet `Payment` (5 XLM) signed with updated passcode + `TransactionResult` & Activity confirmation.
