# Fresnica (NSH + `fresnica-client`)

NSH-first + pure-Rust mobile implementation of Fresnica Mobile powered by `fresnica-client` (`vendor/fresnica/reference/rust-client`), adhering to Fresnica's **Interface Flow 1.1** UI design specification with zero custom Java/Kotlin glue and zero duplicated Stellar/Horizon protocol code.

## Architecture & UI Specification

1. **Fresnica UI Design System in NSH (`nsh.json`, `src/ui/`, `src/i18n.ts`)**
   - **`nsh.json` `"theme"` + runtime `setTheme(toNshTheme(...))`**: Interface Flow 1.1 dual-appearance palettes (`#F9F9FB` / `#FFFFFF` / `#0F7954` Light; `#101312` / `#171B19` / `#00CA8A` Dark), shared radius (`10px` / `14px`), and typography hierarchy (`eyebrow`, `title`, `sectionTitle`, `body`, `label`, `caption`, `button`).
   - **Shared Component Primitives (`src/ui/components.tsx`)**: `AppBrandMark` & `TokenAvatar` (preserving Fresnica brand/XLM artwork in `src/ui/brandAssets.ts`), WCAG-4.5 contrast-adjusted `AccountAvatar` (19-hue DiceBear order), `Header` (UI-01/02 symmetric accessory slots), `ListRow` (UI-10/11 opt-in chevron), `SegmentedControl` (44px tracks), `SelectableChip`, `SwitchRow` (NSH `Switch`), `BottomSheet` (NSH `Dialog`), `TransactionResult` (UI-16/17 original hash copy + Stellar Expert URL), and `StateView`.
   - **Bilingual (`en` / `zh`)** dictionary in `src/i18n.ts`, persisted alongside preferences via NSH `Storage`.
2. **Thin NSH Screens & State (`App.tsx`, `src/state/wallet.ts`, `src/screens/*.tsx`)**
   - `HomeScreen` (portfolio assets + `Open Offers` with cancel prepare/sign + 4 wallet add flows: Watch-only / Create 12-word / Import BIP-39 phrase / Import secret key), `AccountDetailsScreen` (recovery backup reveal, `FresnicaSdk::reprotect` passcode update, watch-only <-> protected signer attach/detach, atomic delete), `SendScreen` (multi-asset Payment, verified Asset Catalog + Trustline, SDEX Order Book/Trades/Offers, Anchor Discovery SEP-6/10/24 + Soroban ABI Explore, SEP-53 sign), `ReceiveScreen` (SEP-0007 QR), `ActivityScreen` (filter chips + Operation Detail `BottomSheet`), `DappScreen` (curated dApps + `<WebView>` origin isolation), `SettingsScreen`.
3. **Rust Native Bridge & Upstream Core (`ext/fresnica-native/`, `vendor/fresnica/`)**
   - `FresnicaBridge` (`bridge.rs`, `#[class]`): wraps `fresnica-client` (`WalletStorage`, `ContactStore`, `PendingTransactionStore`, `FresnicaClient`, `wallet::*`, `dex::*`, `trustline::*`, `asset_catalog::*`, `anchor_protocol::*`) + `FresnicaSdk::reprotect`, `redb 2.6.4` strict HTTPS `DappStore` + cache (`store.rs`), and SEP-0007 / external XDR review (`sep7.rs`), plus `FresnicaQr` (`qr.rs`).

## Verified Commands & Results (`0.4.0`)

```sh
# 1. Upstream reference client unit tests
(cd vendor/fresnica/reference/rust-client && cargo test -- --test-threads=2)

# 2. Rust crate + TypeScript app typecheck
nsh check .

# 3. Rust unit tests (5) + NSH headless TSX tests (10)
nsh test .

# 4. Build multi-ABI (arm64-v8a + x86_64) Android APK
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.4.0 --build 4

# 5. Real Android 35 KVM emulator E2E suite
bash scripts/run_android_e2e.sh
```

Verified on `saint`:
- `vendor/fresnica/reference/rust-client` `cargo test`: `258 passed; 0 failed` (1 pre-existing `dead_code` warning in `dex.rs:1714`).
- `nsh check .`: `0` errors.
- `nsh test .`: `15 passed; 0 failed` (`5` Rust `fresnica-native` tests + `10` headless TSX tests).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `32,641,769` bytes, SHA-256 `8045450d4ed82193a10203914f1a3d703f5b7f4a668249bb559d08c67ecac053`, `apksigner verify` v2/v3 PASS (`com.fresnica.app` `0.4.0` / `versionCode=4`, `targetSdkVersion=35`).
- `scripts/run_android_e2e.sh` on `FresnicaWp08` (Android 35 `x86_64` KVM): `ANDROID_E2E_PASS` (`cold_ms=240`, `relaunch_ms=325`, `live_submitted=True`, `fatals=0`) — verified SDK v5, `Interface Flow 1.1` Light/Dark switch toggle, 12-word wallet creation, `AccountDetails` backup reveal & `reprotect` passcode update, `WalletStorage` & `redb` dApp grant persistence across `force-stop`, SEP-0007 QR, Friendbot 10,000 XLM funding, and live Testnet `Payment` (5 XLM) signed with the updated passcode + `TransactionResult` & Activity confirmation.
