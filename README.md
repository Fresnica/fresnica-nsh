# Fresnica (NSH + `fresnica-client`)

NSH-first + pure-Rust mobile implementation of Fresnica Mobile powered by `fresnica-client` (`vendor/fresnica` synced to upstream `native-sdk-v0.6.0`, commit `5c396777`) on **`nsh 0.10.1` (`b799cb0`)**, implementing **Fresnica Mobile's exact navigation & screen architecture** (**UI Rebuild Phase A, `0.8.0`**) with the **Interface Flow 1.1** design specification, **16/16 feature-domain parity** through Fresnica Mobile `de7dbc40` (PR #318–#342), and official `#nshm` ecosystem modules (`nsh-biometrics`, `nsh-secure-storage`, `nsh-scanner`, `nsh-extra`).

## Architecture & Navigation (`0.8.0` — UI Rebuild Phase A)

- **Native Per-Tab `NavStack` + Auto-Hiding 4-Tab Bar** (`src/state/navigation.ts`, `App.tsx`):
  - **`Home` stack**: `home` → `add-account`, `send-form`, `swap`, `request`, `manage-assets`, `markets`, `account-details`.
  - **`Activity` tab**: ledger ops, `Claimable` filter chip, pending/recent submissions, native `Sheet` details.
  - **`dApps` stack**: `dapps` (discover/grants) → full-screen `dapp-browser` (`BackHandler` intercepts Android Back for WebView history).
  - **`Settings` stack**: 4-group `settings-home` → `accounts-settings`, `account-details`, `add-account`, `address-book`, `general-settings`, `advanced-settings`, `security-settings`, `privacy-settings`, `connected-dapps`, `about`.
- **Clean Wallet Screens (`src/screens/`)**:
  - `OnboardingScreen.tsx` — dedicated welcome & 4-method wallet setup flow (reused for empty Home and `+ Add Account`).
  - `HomeScreen.tsx` — compact header (`Scan QR`, `Hide/Show`, network pill), account summary (`Switch` / `Details`), native balance hero card with live CoinGecko valuation, **4 action tiles (`Send`, `Swap`, `Receive`, `Markets`)**, asset category chips + `+ Manage Assets`.
  - Dedicated subpages: `SendScreen.tsx`, `SwapScreen.tsx`, `ReceiveScreen.tsx`, `ManageAssetsScreen.tsx`, `MarketsScreen.tsx` (`SDEX` / `Soroban` / `SEP-53`).
  - `AccountDetailsScreen.tsx` — clean menu rows opening native swipeable **`Sheet`** dialogs for Reveal Recovery Material, Change Passcode, Biometric Signing, Derive HD Sub-Account, Attach/Detach Signer, and Remove Wallet.
- **Unified QR Scanner (`src/ui/QrScannerSheet.tsx`)**:
  - Removed the redundant `Camera Photo QR` button and dropped `nsh-extra`'s `"camera"` feature (`["share"]` only).
  - One unified live `<ScannerView>` sheet with **`Choose from Album`** (`Picker` + Rust `rqrr`) fallback across Home, Send, and dApps.
- **Native NSH Primitives**: `NavStack` / `NavPage`, swipeable `Sheet` (replacing `Dialog`), `BackHandler`, `Haptics`, `lifecycle()` background privacy cover & auto-lock on resume.

## Official `#nshm` Ecosystem Modules (`nsh 0.10.1`)

- `nsh-biometrics = "0.3.0"` — Android Biometrics / Face ID / Touch ID / Windows Hello / polkit (`LocalAuth`).
- `nsh-secure-storage = "0.3.0"` — AndroidKeyStore / Keychain backing `fresnica-client::system_auth` (`SecureStorage`).
- `nsh-scanner = "0.2.0"` — Live Camera2 / AVFoundation `<ScannerView>` with Rust `rxing` QR decoding.
- `nsh-extra = { version = "0.10.1", features = ["share"] }` — Native OS `Share` (camera feature removed after unifying on `nsh-scanner`).

## Verified Commands & Results (`0.8.0`)

```sh
. ./scripts/env-0.10.sh
(cd vendor/fresnica/reference/rust-client && cargo test -- --test-threads=2)
nsh check .
nsh test .
nsh package --target android --abi arm64-v8a --abi x86_64 \
  --id com.fresnica.app --name "Fresnica" --app-version 0.9.0 --build 9
bash scripts/run_android_e2e.sh
```

Verified on `saint`:
- `vendor/fresnica/reference/rust-client` `cargo test -- --test-threads=2`: `258 passed; 0 failed`.
- `nsh check .`: `✓ No type errors in .` (1 upstream doc-comment warning in `nsh-secure-storage/native`).
- `nsh test .`: `29 passed; 0 failed` (`9` Rust `fresnica-native` tests + `20` headless TSX tests across the new `NavStack`/`Sheet`/menu-driven UI, incl. unified `Scan QR` without `Camera Photo QR`, reprotect biometric preservation, deferred backup + Show/Hide toggle, valuation, and background privacy cover).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `38,576,931` bytes (~41 KB smaller than `0.7.0` after removing `nsh-extra` `"camera"`), SHA-256 `184dda2bccf1e3522158076d82316e12f8b322324b2ca563c3c3c312d8ed219b`, `apksigner verify` v2/v3 PASS (`com.fresnica.app` `0.8.0` / `versionCode=8`, `targetSdkVersion=35`, permissions include `USE_BIOMETRIC`, `CAMERA`).
- `scripts/run_android_e2e.sh` on `FresnicaWp08` (Android 35 `x86_64` KVM): `ANDROID_E2E_PASS` (`cold_ms=251`, `relaunch_ms=244`, `live_submitted=True`, `fatals=0`) — verified Onboarding, 4-group Settings (`About` / `General` with live CoinGecko `CNY` `1 XLM ≈ ¥0.8111 CNY · CoinGecko` / `Security` App Lock), `Account Details` `Sheet` menus + **real AndroidKeyStore biometric preservation across passcode reprotect (`ANDROID_BIO_PRESERVED_AFTER_REPROTECT_OK`)**, HD derivation, `Switch` `Sheet`, Receive QR, dApps `redb` persistence, live Friendbot 10,000 XLM + Home fiat (`≈ $1,207.64 USD (CoinGecko)`), unified `Send` (`Scan QR` present, `Camera Photo QR` absent), and live Testnet Payment (5 XLM) submission.

## 0.9.0 — UI Phase B (ground-truth rebuild vs Fresnica Mobile @ de7dbc40)

Baseline: unmodified official Fresnica Mobile `de7dbc40` x86_64 release APK built from source, screenshots captured on Android 35, plus `Pixman022/fresnica-ui` `platform-token-source.json` v1.1.1.

- Tokens: light/dark palette synced 1:1 from `platform-token-source.json` v1.1.1.
- Icons: 51 Lucide vectors (paths extracted from `lucide-react-native` used by ref-mobile) + custom `navigationDapps` / `navigationSettings`, rendered as 3x `data:image/svg+xml;base64` via NSH `resvg`. Zero Unicode glyph icons.
- Brand: official `fresnicaMark@3x` / `fresnicaActionsMark@3x` PNGs.
- Navigation: 5-item tab bar (Home · Activity · centered dark Actions tile · dApps · Settings) + Actions sheet (Send / Swap / Receive / Manage assets / Markets / Account details / Scan QR).
- Screens rebuilt to match reference: Home (account row on canvas, 3 action cards, Assets ⌄ category sheet, inactive-account card), Settings (4 grouped cards, icon tiles, bottom-only hairlines), General, Security, Account, Activity (search + chips), dApps (Discover / My Apps / Recent segmented control, search, category chips, ••• menu).
- Copy: internal jargon (`fresnica-client`, `redb`, `WalletRecord`) removed from UI; en/zh strings follow ref-mobile translations.
- Persistent status banner replaced by a dismissible toast above the tab bar; bottom sheets respect `safe-area-inset-bottom`.

Verification:
- `nsh check .`: no type errors. `nsh test .`: 29 passed (9 Rust + 20 TSX).
- `Fresnica.apk` (arm64-v8a, x86_64): 38,601,507 bytes, SHA-256 `0cfef8d06554ba9d45535a64dd001f2e542c568fda4b395abf90da0885294223`, apksigner verified (debug key).
- Android 35 E2E: `ANDROID_E2E_PASS cold_ms=224 relaunch_ms=223 live_submitted=True fatals=0` incl. `ANDROID_BIO_PRESERVED_AFTER_REPROTECT_OK`, Friendbot + live CoinGecko fiat, live Testnet payment. 16 screenshots (light/dark/zh) compared side by side with the reference.

## 0.10.0 — UI Phase C (SEP-0033 identicons, persisted dApp icons & rebuilt form screens)

Merged to `main` from `feat/ui-phase-c-0.10` after security/UX audit and Android 35 visual verification:

- **SEP-0033 Account Identicons (`src/ui/icons.tsx`)**: RFC 4648 Base32 decoding of `G...` / `M...` StrKeys to 32-byte Ed25519 keys, deterministic 7x7 horizontally symmetric matrix, and light/dark contrast-tuned HSL foregrounds.
- **Hardened, `redb`-Persisted dApp Icons (`ext/fresnica-native/src/ops.rs`, `bridge.rs`, `src/state/wallet.ts`, `src/screens/DappScreen.tsx`)**:
  - Public HTTPS URL validation rejects loopback, RFC1918, link-local, multicast, unspecified, CGNAT (`100.64.0.0/10`), and bare numeric/hex IP hosts.
  - Manual redirect loop (`max_redirects(0)`, up to 3 hops) re-validates every `Location` header to prevent redirect SSRF.
  - SVG sanitizer blocks `<script>`, `foreignObject`, `<image>`, `xlink:href`, external `href="http..."`, event handlers, and script URIs, and normalizes root `<svg>` dimensions to `132x132` (3x `44dp`) so large viewBoxes (e.g. Blend `1920x1920`) stay compact in `resvg`.
  - Raster icons are resized to <= `96x96` PNG and permanently persisted in `redb` (`cache:dapp_icon:<sha256>`).
  - `DappDiscoverScreen` auto-loads `dapp.fchain.io/v1` once per network with silent fallback to curated defaults offline.
- **Rebuilt Form Screens (`OnboardingScreen`, `SendScreen`, `SwapScreen`, `MarketsScreen`)**: Unified `ReviewDetails` cards, `AccountAvatar`/`TokenAvatar` headers, semantic error banners, Swap direction flip control, SDEX depth/trades, Soroban ABI groups, copyable SEP-53 signatures, and full-stage `TransactionResult` (hiding the form after submit in `SendScreen` and `SwapScreen`).
- **Repo hygiene**: Removed 5 stray macOS `._*` AppleDouble files and added `._*` to `.gitignore`.

Verification (`0.10.0` / `build 10`):
- `nsh check .`: 0 type errors (1 upstream `nsh-secure-storage/native` doc-comment warning).
- `nsh test .`: `32 passed; 0 failed` (`11` Rust + `21` TSX).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `38,691,619` bytes, SHA-256 `cc523243c21da8e397f98544fc48be842ef2cd870b13d354bde1d9d47c3c281f`, `apksigner verify` PASS (debug key).
- Android 35 E2E: `ANDROID_E2E_PASS cold_ms=306 relaunch_ms=248 live_submitted=True fatals=0` incl. `ANDROID_BIO_PRESERVED_AFTER_REPROTECT_OK`, Friendbot + live CoinGecko fiat (`≈ $1,179.04 USD`), live Testnet 5 XLM submission, live `dapp.fchain.io/v1` Blend & Cross Mesh SVG icons visually verified side-by-side against `ref/11_dapps.png`, plus `10b_send_form_light.png`, `12_send_result.png`, `16_swap_light.png`, `17_markets_light.png`, and `13_home_dark.png`.

## 0.11.0 — UI Phase D (final parity polish across Settings subpages, Receive & Dark Mode)

Merged to `main` from `feat/ui-phase-d-0.11`:

- **Dark Mode system bar & inputs**: Added `capabilities.statusBar = true` in `nsh.json`, `setColorScheme(themeMode())` in `src/state/wallet.ts`, `statusBar={{ foreground: themeMode() === "dark" ? "light" : "dark" }}` on every `<NavPage>`, and explicit `placeholderColor: appTheme().colors.textTertiary` on `SearchBar` and `FieldInput`.
- **Settings subpages matched to `ref-mobile @ de7dbc40`**:
  - `SecuritySettingsPage`: explanatory security header, icon tiles on every row, emerald switches, `Lock after leaving the App` timeout pill + picker `Sheet`, grouped `Lock App now ›`.
  - `AccountsSettingsPage`: SEP-0033 identicons, inline signer/read-only `StatusPill`, chevron + `CopyAddressButton`.
  - `AddressBookPage`: live `SearchBar` filtering by name/address/memo + centered empty state (`No contacts`).
  - `AdvancedSettingsPage`: `Network` row + picker `Sheet`, `Release information -> App version 0.11.0`, `Debug -> Developer Mode / Current session / Session logs`.
  - `PrivacySettingsPage`: icon tiles + `Remote dApp icons` toggle wired to `DappIconTile`.
- **Screen polish**:
  - `SwapScreen`: clean `layers` icon placeholder when receive asset is empty (eliminating truncated `"ASSE"`).
  - `ReceiveScreen`: centered identity, dark-mode-scannable `#FFFFFF` rounded QR pad, address box with copy icon, 2-col `Copy address` / `Share link` + full-width emerald `Copy payment link`.
  - `DappScreen`: `#FFFFFF` rounded icon backing so Blend's SVG stays high-contrast in Dark Mode.
  - Removed `· Seq <n>` from the post-sync toast (`Synced <balance> XLM`).

Verification (`0.11.0` / `build 11`):
- `nsh check .`: 0 type errors (1 upstream `nsh-secure-storage/native` doc-comment warning).
- `nsh test .`: `32 passed; 0 failed` (`11` Rust + `21` TSX).
- `Fresnica.apk` (`arm64-v8a`, `x86_64`): `38,695,715` bytes, SHA-256 `b31b08913b9c133737bb7ae30db26b5088b457e09eb036aa1afe38478e3b0503`, `apksigner verify` PASS (debug key).
- Android 35 E2E: `ANDROID_E2E_PASS cold_ms=279 relaunch_ms=249 live_submitted=True fatals=0` incl. `ANDROID_BIO_PRESERVED_AFTER_REPROTECT_OK`, Friendbot + live CoinGecko fiat (`≈ $1,178.75 USD`), live Testnet 5 XLM submission.
- Side-by-side Android 35 visual audit completed across Light, Dark, and `zh` screenshots (`04b_settings_accounts_light`, `04c_settings_address_book_light`, `04d_settings_advanced_light`, `06_settings_security_light`, `11_receive_qr`, `12_send_result`, `16_swap_light`, `13_home_dark`, `14_settings_home_dark`, `14b_dapps_dark`).
