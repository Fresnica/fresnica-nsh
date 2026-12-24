# Stage 6 — native/UI convergence and acceptance boundary

Parent: `23497b7be4bc8b9a92f0d0a1f549c5e1e2af293d` (Phase 5).
Original Fresnica Mobile reference `dd4227b7641b6c8bc65d12249512f40da3bcc704`.
The actual GitHub `main` was independently checked: `cac09f4b5a4bc962eba1975aa1b2fbd240c36b2c`
(merge #356), with #355 merge `81ac6c2d` immediately before it. Reference read with
`git show`; the original checkout was not modified or synchronized by this work.

## U01–U10 audit disposition

| Audit item | Change and current acceptance |
| --- | --- |
| U01 Lock glass | Directly reused exact original `lockGlass.ts` palette; centered hero, brand/title, subtitle and flat bottom unlock aligned. No live navigator is mounted behind lock. Real frosted snapshot remains **blocked**: original Android `AppLockFrost.kt` registers only ten ordinary source IDs, rejects tracked Dialog window, draws only visible registered source at max 640px, blurs natively 20dp, erases the raw image, then supplies a one-shot native ImageView. NSH 0.10.1 exposes native ViewRef lookup and a generic live/bitmap blur, but not trustworthy surface registration, managed dialog lifecycle and frozen-image ownership equivalents. An unproved screenshot/JS blur is not isolation. Opaque fallback deliberately retained. |
| U02 Theme background | Audit corrected against original exact source. The repository's theme options are theme/accent/system and safe lockGlass; no general user-selected wallpaper/background-image preference or selection route exists in `dd4227b7` or merged #355/356. dApp page appearance is a separate scoped feature. Do not invent a wallpaper picker. |
| U03 Avatar preference | Original `AccountAvatars` service/lifecycle integrated in Stage 4; unified centered account components and privacy-aware Home/account picker/details/Send/Receive/recovery use the existing avatar port. Remote preference and consent still gate remote loads; local deterministically seeded avatar fallback. Hidden address is not emitted as visual/accessibility copy text. |
| U04 Navigation | Original MainTabsNavigator `popToTopOnBlur:true` now actual unified state owner: leaving and entering tab roots retires stale route/transient draft data; same-tab press resets root, explicit deep link/FEX/new Send route establishes its new prefill after reset. System Back for Activity added without overriding dApp native edge path. |
| U05 Refresh/category | Existing exact scoped ledger/state owners remain authoritative; account/settings network CRUD share approved NetworkSwitchSheet selection/confirmation, including inactive network selection and node editing. dApp featured/live/full listing and explicit refresh with native cooldown; Activity/market/claimable/asset detail use scoped refresh. Not all platform pull-to-refresh animations are visually certified. |
| U06 Authorization | Trustline add/change/remove use shared review→biometric/passphrase sheet, authenticated native source/network/expiry and native fee/limit/issuer policy. Claimable and Markets already use same shared controller. Native prepared authority now independent of read leases: ordinary inactive read pause cannot make an outstanding prepared ID valid for another session; true background/lock/account/node/network and protection transitions revoke all prepared IDs, with late store/reinsert denied. Whole signed journal semantics preserved from Stage 3. Real OS interruption behavior still device gate. |
| U07 Dynamic errors | Shared transaction error presenter preserves raw typed cancel/fallback decision internally before localization and displays safe known translation or neutral fallback. Dedicated localizable labels/claimable/market/trustline errors; legacy non-transaction debug strings may still be audited separately. No sensitive native error payload is intentionally presented by the shared authorization. |
| U08 Summary | Native SDEX review now returns structured exact side, asset identities, amounts/price rational/total, trustline/offer ID and source/expiry/fee; shared formatter for Home cancellation and Markets. Activity pending/journal kind/status display translated; final post-package TS-only structured Swap review/result and Send operation/result mapping described below. Exact native summary is not used as sole user authorization text. |
| U09 Visual | Shared account row/card centered 12dp gap and 4dp text spacing, 16dp field padding, compact picker rows. Send local loading and actual authoritative max: native Horizon account, fee stats and live reserve with exact account/network/asset/node/scope; stale loads cannot paint/overwrite typed amount, Max and Continue disabled before authority. Existing-account phrase-only protected word grid, local phrase-only QR/copy, supporting details outside grid, reveal control replaced, bounded 60s disclosure with route/lock/background retirement. Generated/resume backup grids compact, QR scanner shared including explicit local gallery for recovery. Native QR bytes bounded and multi-distinct QR rejected. Issuer is shortened and explicitly revealable without losing verification. dApp curated featured, details public fields/buttons and strict scoped media; ordinary page-color hint is cosmetic only. Detailed device pixel/large-text comparisons remain mandatory. |
| U10 Devices | See actual evidence matrix below. Android dialogs use independent native DialogGuard with secure attached own window before sensitive children mount; it rechecks FLAG_SECURE at draw. Android host emulator toolbar captures are not OS captures. iOS reports screenshot protection unavailable; original warns ordinary iOS screenshot can't be blocked but screens recording/mirroring must be separately proven. Native capture/provenance/keyboard/safe area are not inferred from headless rendering. |

## Additional boundaries

- #355 Send policy: only local loading, authority checked before Max/Continue,
  exact fee/reserve, input preservation and recheck. Native/balance failures
  cannot be misrepresented as spendable. No synthetic fee substituted on failure.
- #356 recovery: exact usable one-signer NSH native DTO supports mnemonic
  phrase, language and derivation index or private key; lacks multi-signer
  inventory and mnemonic passphrase metadata. No invented support. Local QR
  never encodes an account name, URL, language or seed index. No private-key QR
  added. Android independent capture gate; iOS warning and actual recording
  policy still need native support/acceptance.
- Scanner explicit `Scanner.access/requestAccess`, local picker, 8 MiB input
  limit, native bounded decode (reject differing multiple codes), exact account
  and signing epoch. Never decode/upload a different selected image. On an
  unproved lifecycle transition the app fails closed rather than bypassing
  lock/allowing a raw recovery payload to survive. NSH root intentionally
  unmounts ordinary wallet tree when inactive/background; runtime supplies no
  trusted reason proving camera permission/photo picker or biometric OS window
  versus actual background. Actual first-grant/picker and native auth transition
  behavior is **not yet certified**; a safe platform interruption owner is
  required if real OS dismisses the current form. No live unlocked wallet retained
  to hide this limitation.
- Phase 5 SEP-60 discovery still independent and mock provider suite passes;
  no unproved WebView message provenance accepted. Legacy static Wallets Kit
  integrations need their own upstream integration; browser discovery is not a
  grant or a signature. The WebView original-source/main-frame/document and
  document-bound reply/notification clock P1 remains release-blocking.
- WalletConnect retained with exact session/network/account/expiry and
  persistent request dedup/reconnect, but real relay requires Fresnica-owned
  Reown ID. Fee-Bump, live Testnet signing/submission and real WC remain device
  acceptance; no real chain submission in this phase.

## Device prerequisites and actual evidence

The current Mac has only the owner's emulator-5554 online (not used).
Existing AVDs and retained isolated prior configs were inspected; all are
API36, no active or retained API35 AVD. API35 system image exists, but no new
large AVD is created per storage policy. Existing separate NSH acceptance
AVD may be reused for API36 synthetic testing; that cannot satisfy API35 E2E
or x86 runtime acceptance. Existing iOS simulators are shut down; the pinned
Rust sysroot has Android ARM64/x86_64 and macOS ARM64, not
`aarch64-apple-ios-sim`. iOS build/runtime acceptance is separate.
No actual user wallet, chain transaction, publishing, new package ID or
5554 install is authorized.

### Stack boundary and actual frozen package evidence

The six stacked phase increments start from the previously independently
reviewed `53c970a3577ac3ef83e86a22efba745abfceee99`, not the current NSH
GitHub main. The earlier `457dda7` main → that review baseline contains
36 commits touching 75 files and remains its own unmerged baseline. The
six increments alone do not subsume that prior diff. Neither the baseline
nor any phase increment is merged/published here.

One Android package build was run against **frozen pre-post-APK-TS source
tree** `e57c71666a58d19e1fb0ce58ead1095b0d91e5e1`, with staged non-doc
tracked index manifest SHA256
`6a81b3ea11b1b359811bb51f4f3119c63b3a5863da9910519adfa0935ae7ccd5`.
The user's existing storage-workflow edits were not included in the
phase diff. That frozen source passed 433/433 headless tests, native/TS
and all three exact 1,874-entry reference translation comparisons.
The initial headless class-instance node probe mock emitted an unsupported
member warning; that earlier test may have performed a public read-only
Horizon probe. It must not be treated as proof of a no-network node
test. The final source introduces a persistent-device-denied headless-only
transport for both the node probe and quote/prepare, with actual invocation
proved; no native selection/signing authority is replaced in production.

| Evidence | Actual result |
| --- | --- |
| Package | `.nsh/out/nsh-phase6-exact/Fresnica.apk`, 38,536,054 bytes; SHA256 `4f546d4305978efdcfa540d7cf16ac23131f36f718305ee74441c79bcb5bd11b` |
| App identity/version | `com.fresnica.app`, 0.20.0 (27), compile SDK 35. Same version number as old test package but different APK SHA. |
| Test signer | APK v2/v3 verified; certificate SHA256 `cdbc4d703c9e4c4938beb8811b693fdd4fa95c2e4dbb6064a8491f16948d6cfe`, identical to prior local NSH `53c970a` test APK. Debug test signing, not a release/store signature. |
| ABI and archive structure | arm64-v8a and x86_64 built, both libnsh ELF load segments 16,384-byte alignment; zipalign -P 16 PASS, ZIP CRC PASS. ARM64 10m04, x86_64 9m05, one packaging 6.3s. |
| Device identity/install | Existing isolated `FresnicaNSHFinal5612`, emulator-5612, Android API36 ARM64 **4 KiB** runtime, same exact installed APK SHA256 verified. Airplane mode enabled/no validated network. Empty-wallet cold launch passed twice. No uninstall or wipe. |
| Camera/QR first-grant | Attempted via shared empty recovery import scanner; host emulator graphics process exited (`bad color buffer handle`, ADB disconnected) before reliable route/preview acceptance. **Unverified app behavior**, not a demonstrated app crash or corrected camera behavior. |
| Sensitive screenshot/Generate/Resume/ordinary restoration | One retry of the same AVD and installed APK, camera skipped, empty cold launch passed; automation then could not establish expected control, isolated process/ADB again disappeared. **Unverified**; no sensitive screenshot passed on this exact APK. No raw UI text/secret/screenshots retained. |
| Theme/large font/keyboard, Android edge gestures | Not reached after emulator failure; headless coverage is not device evidence. |
| Android API35, x86_64 execution, 16KiB actual runtime | Not executed; API36 4KiB ARM64 launch and structural ABI alignment do not substitute. Existing API35 AVD absent; no new large AVD created. |
| iOS | No pinned aarch64-apple-ios-sim Rust std or NSH 0.10.1 iOS runtime package installed; not built/run. Simulator inventory exists but is shutdown. Actual iOS recording/standard capture policy remains unverified. |
| Storage | Shared target 12.23 GiB before → 15.99 GiB after package; available disk 72 → 68 GiB before device retry. 10-second guard 20 GiB target / 20 GiB free floor never triggered. No shared artifact removed; one fixed package only. Isolated AVD process exited twice; no further restart. |
| Real chain/physical device | No real network account, Friendbot, signed/broadcast transaction, Reown relay or device biometric submission. Owner's emulator-5554 untouched. |

The locally generated recovery QR is a data URI, not a remote image. Exact
NSH 0.10.1 Android `Images.java::read` handles data/blob sources through
in-memory engine bytes, and only HTTP(S) sources through disk cache;
iOS `image.rs` similarly distinguishes inline sources from remote disk
cache. This establishes no intentional disk or network delivery by the
QR view, not immediate zeroization of platform decoded bitmap memory.
Sensitive screen retirement clears application references; native memory
cache lifetime is an upstream consideration, not proof of a screenshot
prevention mechanism.

### Post-package source-only review transparency

Reviewing exact original SwapPreviewScreen lines 1461–1518 revealed the
older compact review still used the native English summary. Native
`prepare_swap` already bound the quote, full identities, source, path,
amounts/minimum, fee, expiry and unsigned envelope; its old summary
showed exact source/destination asset and minimum, with network/fee/expiry
separately, but the entire intermediate path, quoted receive, rate,
slippage and source account were not independently presented like original.
The post-package TS-only patch freezes the exact current native-validated
quote inputs and returned preparation authority before presenting those
structured rows, and formats result from that same immutable snapshot.
The same operation no longer relies on English prose for presentation.
Back from review retires it and obtains a new quote before another review;
scope/generation or edited balance/context cannot authorize the old
review. Send operation and network display use original locale labels and
result retains compact recipient address with full identity in the prior
review. No native signing behavior is changed. The final source and
headless evidence below are **newer than the frozen APK**. A second
heavy APK build was deliberately not performed; final UI/physical
re-acceptance is still required.

### Final source verification (post-APK TS)

- Final staged tracked non-doc source manifest SHA256:
  `1b074f08fe649d71380b005494c26f5226c92384d0b348f71d698148aa311f57`.
  Relative to the frozen APK tree, changed files are only
  `App.test.tsx`, this document, `src/core/swapReviewPresentation{,.test}.ts`,
  `src/screens/{SendScreen,SwapScreen}.tsx`, `src/state/wallet.ts`
  (persistent-device-denied headless adapter), the new
  `FundedSwapFixture` screen/test and `NetworkSwitchAppFixture.tsx`.
  Native source, Cargo dependencies, package ID/version and signing
  channel are unchanged.
- Complete final suite: **437/437 passed**, 0 failed. Native/TypeScript check,
  staged Git whitespace check and three-language audit all passed.
  Reference translations byte-for-byte equal current merged original,
  1,874 keys × 3, application 891 keys × 3, zero violations.
- Actual SwapScreen synthetic UI regression verifies exact signer, two
  same-code/different-issuer assets, all intermediate path identities,
  send/quoted/min/fee/rate/network, Back→new quote/preparation after amount
  changes, and subsequent ledger sequence change cannot continue old
  approval. Separate tests prove immutable quote snapshot and mismatches,
  and localized Send result snapshot (compact address). No signature/POST.
- Actual App network switch UI explicitly invoked the deterministic
  synthetic testnet node probe through the persistent-device-denied
  adapter, Cancel preserves Mainnet, Confirm calls real native identity/
  network selection, watch-only wallet remains shared, disabling developer
  mode returns to Mainnet. No real probe needed.
- Shared target at end 15.99 GiB; filesystem available 67 GiB. No shared
  cache cleanup, no extra worktrees or second package.
- The final post-package UI is not device-certified. Android API35,
  x86 runtime, 16KiB physical execution, Android camera first-grant and
  sensitive OS screenshot, safe frozen blur, iOS, trustworthy native
  WebView messages, actual WalletConnect relay and live Fee-Bump/
  biometric/transaction device flows remain independent release gates.
