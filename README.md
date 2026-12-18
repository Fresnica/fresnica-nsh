# Fresnica (NSH-First + Rust-Native)

Clean NSH + Rust implementation of Fresnica Mobile built with zero custom Java/Kotlin activity glue and zero React Native / Realm shims.

## 3-Layer Architecture

1. **NSH Built-in Primitives & UI (`nsh`, `nsh/base`, `nsh.json`)**
   - Views & Navigation: `View`, `Text`, `Scroll`, `ErrorBoundary`, `Button`, `Input`, `Window`.
   - Platform capabilities: `Storage` (lightweight UI prefs), `Clipboard`, `fetch` (domain/method/path allowlisted in `nsh.json`), and `<WebView>` with `allowOrigin` + `runtimeOrigin: true` + `injectedJavaScriptBeforeContentLoaded` + `onMessage` for isolated dApp sessions.
2. **Rust Native Extension (`ext/fresnica-native/`, imported as `"fresnica/native"`)**
   - `FresnicaCrypto`: wraps vendored `fresnica-sdk` / `fresnica-core` (`version`, `parseAccount`, `generateWallet`, `importSecret`, `importMnemonic`, `verifyPasscode`, `reprotect`, `signTransactionXdr`, `signMessage`, `signSorobanAuth`).
   - `FresnicaStore` (`#[class]`): ACID embedded persistence via `redb` (`dataDir/fresnica.redb` on device; isolated `redb::backends::InMemoryBackend` in headless tests), managing accounts, strict `https://` dApp origin grants with atomic cascade deletion on `removeAccount`, local submission journal, address book contacts, and offline Horizon cache.
3. **Minimal OS Host**
   - Stock NSH Android host (`com.longbridge.nsh.AppActivity`) compiled and packaged directly via `nsh package --target android` without custom `build.sh` or Java bridges.

## Verified Commands & Results

```sh
# Typecheck Rust crate + TypeScript app
nsh check .

# Run Rust unit tests + NSH headless TSX tests
nsh test .

# Build multi-ABI (arm64-v8a + x86_64) signed Android APK
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.1.0 --build 1
```

Verified on `saint`:
- `nsh check .`: 0 errors, 0 warnings.
- `nsh test .`: 8 passed, 0 failed (3 Rust tests + 5 headless TSX integration tests).
- `nsh package --target android --abi arm64-v8a --abi x86_64 ...`: `.nsh/out/Fresnica.apk` (`26,997,481` bytes, SHA-256 `82cbc6b7f41a3e298ea03c3a68edeb703f3cb6de4cfe076a0e86d98cf08033b0`, `apksigner verify` v2/v3 PASS, `com.fresnica.app` `0.1.0` / `versionCode=1`).
