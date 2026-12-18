# Fresnica (NSH-First + Rust-Native)

Clean NSH + Rust implementation of Fresnica Mobile built with zero custom Java/Kotlin activity glue and zero React Native / Realm shims.

## 3-Layer Architecture

1. **NSH Built-in Primitives & Extra (`nsh`, `nsh/base`, `nsh-extra`, `nsh.json`)**
   - Views & Navigation: `View`, `Text`, `Scroll`, `Image`, `ErrorBoundary`, `Button`, `Input`, `Window`.
   - Platform capabilities: `Storage` (UI preferences), `Clipboard`, `Picker` (system photo picker), `Camera` (`nsh-extra` feature `camera`), `fetch` (domain/method/path allowlisted in `nsh.json` including Horizon Testnet/Mainnet & Friendbot), and `<WebView>` (`runtimeOrigin: true` + `allowOrigin` + `injectedJavaScriptBeforeContentLoaded` + `onMessage`).
2. **Rust Native Extension (`ext/fresnica-native/`, imported as `"fresnica/native"`)**
   - `FresnicaCrypto` (`src/crypto.rs`): wraps vendored `fresnica-sdk` / `fresnica-core` (`version`, `parseAccount`, `generateWallet`, `importSecret`, `importMnemonic`, `verifyPasscode`, `reprotect`, `signTransactionXdr`, `signMessage`, `signSorobanAuth`).
   - `FresnicaTx` (`src/stellar.rs`): pure-Rust `stellar-xdr` `30.0.0` transaction builder/inspector (Payment, CreateAccount, ChangeTrust, ClaimClaimableBalance, PathPaymentStrictSend, ManageSellOffer), exact integer stroop math, and SEP-0007 URI codec.
   - `FresnicaQr` (`src/qr.rs`): pure-Rust QR generator (`qrcode` SVG data URIs) & JPEG/PNG QR decoder (`image` + `rqrr`).
   - `FresnicaStore` (`src/store.rs`, `#[class]`): ACID persistence via `redb 2.6.4` (`dataDir/fresnica.redb` on device; isolated `InMemoryBackend` in headless tests), with single-transaction cascade cleanup on `removeAccount`.
3. **Stock OS Host**
   - Standard NSH Android host (`com.longbridge.nsh.AppActivity`) compiled and packaged directly via `nsh package --target android`.

## Verified Commands & Results

```sh
# Typecheck Rust crate + TypeScript app
nsh check .

# Run Rust unit tests (7) + NSH headless TSX tests (7)
nsh test .

# Build multi-ABI (arm64-v8a + x86_64) signed Android APK
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.2.0 --build 2

# Run real Android 35 emulator E2E suite (boots FresnicaWp08, installs APK, tests persistence & live Testnet)
bash scripts/run_android_e2e.sh
```

Verified on `saint`:
- `nsh check .`: 0 errors, 0 warnings.
- `nsh test .`: 14 passed, 0 failed (7 Rust tests + 7 headless TSX tests).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `28,123,881` bytes, SHA-256 `51fc85a3b8d64154309ee6ea774def9685eb46dba70457280d2fc26ad6420f05`, `apksigner verify` v2/v3 PASS (`com.fresnica.app` `0.2.0` / `versionCode=2`).
- `scripts/run_android_e2e.sh` on `FresnicaWp08` (Android 35 `x86_64` KVM): `ANDROID_E2E_PASS` (`cold_ms=264`, `relaunch_ms=285`, `live_submitted=True`, `fatals=0`) — verified SDK version, 12-word wallet creation, on-disk `redb` persistence across `force-stop`, SEP-0007 Receive QR, dApp grant persistence across `force-stop`, live Friendbot 10,000 XLM funding, and live Testnet `CreateAccount` (5 XLM) submission & journal persistence.
