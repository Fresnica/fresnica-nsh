# Fresnica (NSH + `fresnica-client`)

NSH-first + pure-Rust mobile implementation of Fresnica Mobile powered by `fresnica-client` (`vendor/fresnica/reference/rust-client`), implementing the **Interface Flow 1.1** design specification with zero custom Java/Kotlin activity glue and zero duplicated Stellar/Horizon protocol logic.

## Feature Parity Overview (`0.5.0`)

1. **Fresnica UI Design System in NSH (`nsh.json`, `src/ui/`, `src/i18n.ts`)**
   - **`Interface Flow 1.1` dual-appearance theme** (`Light` / `Dark`) + **4 Accent Theme Seeds** (`Emerald`, `Ocean`, `Violet`, `Amber`) synchronized via `nsh.json` `"theme"` and runtime `setTheme(toNshTheme(...))`.
   - **Shared components (`src/ui/components.tsx`)**: `AppBrandMark` & `TokenAvatar` (inline Fresnica/XLM artwork), WCAG-4.5 contrast-adjusted `AccountAvatar`, `Header` (UI-01/02), `ListRow` (UI-10/11), `SegmentedControl`, `SelectableChip`, `SwitchRow` (NSH `Switch`), `BottomSheet` (NSH `Dialog`), `TransactionResult` (UI-16/17), `StateView`, and `en` / `zh` i18n.
2. **Wallet Lifecycle & Security (`HomeScreen`, `AccountDetailsScreen`, `App.tsx`)**
   - Watch-only, Generate 12-word mnemonic (with **Proof-of-Backup** word-position verification), Import BIP-39 phrase, Import `S...` secret key.
   - **HD Sub-Account Derivation** (`derive_hd_wallet`), **Recovery Backup Reveal** (`reveal_record`), **Passcode Reprotect** (`FresnicaSdk::reprotect`), Watch-only ↔ Protected signer attach/detach, atomic delete with `redb` dApp cascade.
   - **App Lock Gate** (passcode-locked full-screen entry blocking all tabs until unlocked).
   - **Developer Mode** (Mainnet write gate off by default, custom HTTPS Horizon/Soroban RPC node overrides, and redacted **Session Logs** `BottomSheet`).
3. **Stellar, DEX, AMM, Soroban & dApps (`HomeScreen`, `SendScreen`, `ReceiveScreen`, `ActivityScreen`, `DappScreen`)**
   - Multi-asset `Payment` / `CreateAccount`, **Path Payment Strict Send `Swap`** (Horizon quote + integer slippage bounds + review + submit), **Claimable Balances** (list & claim), **Liquidity Pools** (reserves & withdraw), `Trustline` + verified `Asset Catalog`, `SDEX` order book / pair trades / open offers / cancel, **Anchor Discovery** (SEP-6/10/24), **Soroban Contract ABI** inspector, `SEP-53` signing, `SEP-0007` QR codec + `Camera` / `Picker`, `Activity` filters + detail sheet, `ContactStore` address book.
   - **Full-duplex Freighter + Fresnica dApp WebView bridge** (`window.fresnica.request`, `window.freighterApi`, `window.__fresnicaReply`) + live **`dapp.fchain.io/v1` directory** with `redb` offline fallback.

## Verified Commands & Results (`0.5.0`)

```sh
# 1. Upstream reference client unit tests
(cd vendor/fresnica/reference/rust-client && cargo test -- --test-threads=2)

# 2. Rust crate + TypeScript app typecheck
nsh check .

# 3. Rust unit tests (7) + NSH headless TSX tests (14)
nsh test .

# 4. Build multi-ABI (arm64-v8a + x86_64) Android APK
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.5.0 --build 5

# 5. Real Android 35 KVM emulator E2E suite
bash scripts/run_android_e2e.sh
```

Verified on `saint`:
- `vendor/fresnica/reference/rust-client` `cargo test`: `258 passed; 0 failed` (1 pre-existing `dead_code` warning in `dex.rs:1714`).
- `nsh check .`: `0` errors.
- `nsh test .`: `21 passed; 0 failed` (`7` Rust `fresnica-native` tests + `14` headless TSX tests).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `32,883,433` bytes, SHA-256 `f9c36edb75ea09f00d52d681f32d6aa4cd430a6e2cde7ec77d721b77617274ae`, `apksigner verify` v2/v3 PASS (`com.fresnica.app` `0.5.0` / `versionCode=5`, `targetSdkVersion=35`).
- `scripts/run_android_e2e.sh` on `FresnicaWp08` (Android 35 `x86_64` KVM): `ANDROID_E2E_PASS` (`cold_ms=252`, `relaunch_ms=282`, `live_submitted=True`, `fatals=0`) — verified SDK v5, `Interface Flow 1.1` Light/Dark + `Ocean`/`Emerald` accent seed, 12-word creation, `AccountDetails` backup reveal & `reprotect` passcode update, **HD sub-account derivation** (`E2EWallet-HD1`), `Switch Wallet` `BottomSheet`, **App Lock** lock/unlock gate, `WalletStorage` & `redb` dApp grant persistence across `force-stop`, SEP-0007 QR, live Testnet Friendbot 10,000 XLM funding, and live Testnet `Payment` (5 XLM) signed with updated passcode + `TransactionResult` & Activity confirmation.
