# Fresnica (NSH + `fresnica-client`)

NSH-first + pure-Rust mobile implementation of Fresnica powered directly by `fresnica-client` (`vendor/fresnica/reference/rust-client`), with zero custom Java/Kotlin activity glue and zero duplicated Stellar/Horizon logic.

## 3-Layer Architecture

1. **NSH UI & Platform Primitives (`nsh`, `nsh/base`, `nsh-extra`, `nsh.json`)**
   - Thin reactive TSX views (`App.tsx`, `src/screens/*.tsx`, `src/state/wallet.ts`) over `FresnicaBridge` and `FresnicaQr`.
   - Built-in NSH capabilities: `Storage` (UI prefs), `Clipboard`, `Picker`, `Camera` (`nsh-extra` feature `camera`), and isolated `<WebView>` (`runtimeOrigin: true`, `allowOrigin`, `injectedJavaScriptBeforeContentLoaded`, `onMessage`).
2. **Rust Native Bridge & Upstream Core (`ext/fresnica-native/`, `vendor/fresnica/`)**
   - **`fresnica-client` + `fresnica-sdk` + `fresnica-core`**: Wallet storage (`WalletStorage`), Argon2id/envelope encryption, 12-word mnemonic & secret key import, SEP-53 message signing, contact book (`ContactStore`), Horizon account/balances/history/submit, Payment (`Payment`/`CreateAccount` auto-detect & reserve checks), Trustlines, SDEX Order Book & Offers, Soroban Contract ABI inspection (`stellar-rpc-client` + `soroban-spec-tools`), and pending tx journal (`PendingTransactionStore`).
   - **`FresnicaBridge` (`ext/fresnica-native/src/bridge.rs`, `#[class]`)**: Thin sync + off-UI-thread `blocking` async facade exposed to TSX as `"fresnica/native"`, backed by `redb 2.6.4` (`store.rs`) for strict HTTPS mobile dApp origin grants & offline cache, plus bounded SEP-0007 / external dApp XDR inspection (`sep7.rs`).
   - **`FresnicaQr` (`ext/fresnica-native/src/qr.rs`)**: Pure-Rust QR SVG generator (`qrcode`) & PNG/JPEG QR decoder (`image` + `rqrr`).
3. **Stock OS Host**
   - Standard NSH Android host (`com.longbridge.nsh.AppActivity`) built via `nsh package --target android` (`arm64-v8a` + `x86_64`, `rustls` + `rustls-platform-verifier-android`).

## Verified Commands & Results

```sh
# 1. Upstream reference client unit tests
(cd vendor/fresnica/reference/rust-client && cargo test -- --test-threads=2)

# 2. Rust crate + TypeScript app typecheck
nsh check .

# 3. Rust unit tests (4) + NSH headless TSX tests (7)
nsh test .

# 4. Build multi-ABI (arm64-v8a + x86_64) Android APK
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.3.0 --build 3

# 5. Real Android 35 KVM emulator E2E suite
bash scripts/run_android_e2e.sh
```

Verified on `saint` (Milestone 3):
- `vendor/fresnica/reference/rust-client` `cargo test`: `258 passed; 0 failed` (1 pre-existing `dead_code` warning in `dex.rs:1714`).
- `nsh check .`: 0 errors.
- `nsh test .`: `11 passed; 0 failed` (`4` Rust `fresnica-native` tests + `7` headless TSX tests).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `32,240,361` bytes, SHA-256 `bffa3bd5fb8d5afada2c9125850db66f2a8fc148d701ec5ec966ca6b252ca252`, `apksigner verify` v2/v3 PASS (`com.fresnica.app` `0.3.0` / `versionCode=3`, `targetSdkVersion=35`).
- `scripts/run_android_e2e.sh` on `FresnicaWp08` (Android 35 `x86_64` KVM): `ANDROID_E2E_PASS` (`cold_ms=224`, `relaunch_ms=251`, `live_submitted=True`, `fatals=0`) — verified SDK v5, 12-word wallet creation & `WalletStorage` persistence across `force-stop`, SEP-0007 Receive QR, `redb` dApp grant persistence across `force-stop`, live Testnet Friendbot 10,000 XLM funding, and live Testnet `Payment` (5 XLM) prepare/sign/submit & Activity confirmation.
