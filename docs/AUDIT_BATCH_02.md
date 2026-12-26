# Batch 2 Audit Report — Accounts & Signer Boundary

- **Scope**: 30 reference files (`capabilities/account` 14 + `capabilities/signer` 1 + `features/accounts` 15)
- **Reference Donor (READ-ONLY)**: `/opt/fresnica/ref-mobile` @ `de7dbc40545c5faafd1b5adaba3521ac5230eb35`
- **Parent Commit (Batch 1 L1–L4 PASS)**: `70e9f2f1b9dbc3ac9d212c3f58b2d26ec3b01ed5`
- **Frozen Plan**: `docs/BATCH_02_PLAN.md`
- **Branch**: `feat/trusted-webview-and-parity-gates`
- **Batch 3 (`features/onboarding`)**: Not started.
- **Release status**: Do not release yet; Batch 1 (14 `PENDING_HARDWARE`) and Batch 2 L5 physical Android verification run in parallel.

---

## 1. Ledger Summary (Batch 1 + Batch 2 Combined)

- `PARITY_LEDGER v2 [module=capabilities/application-security,features/security,capabilities/account,capabilities/signer,features/accounts]`:
  - `scoped=49/649 VERIFIED=43 RN_HOST_ONLY=6 DIFF_FOUND=0 BLOCKED=0 UNAUDITED=0 STALE=0 REWRITE_EXCEPTIONS=12`
  - Breakdown of Batch 2 (30 files):
    - **3 pure-type `VERBATIM`** (`capabilities/signer/types.ts`, `capabilities/account/AccountSignerRepository.ts`, `capabilities/account/types.ts`): verified by `blobSha == refBlobSha` + `App.tsx`-reachable type consumers (`l2_tests=N/A`, `l5_device=N/A`).
    - **9 value-exporting pure-TS `VERBATIM`** (`accountImportFormat.ts`, `accountOrder.ts`, `accountVisibility.ts`, `createNetworkAccountRepository.ts`, `isAccountReadOnly.ts`, `newMnemonicLength.ts`, `pendingMnemonicDraft.ts`, `renameAccount.ts`, `walletInvariants.ts`): verified by `blobSha == refBlobSha` + `App.tsx` value reachability + bound `kind: "consumer-output-dependence"` runtime tests in `src/core/accountParity.test.ts`.
    - **8 approved pure-TS exceptions** (`deleteLocalAccount.ts`, `provisionAccount.ts`, `watchOnlyConversion.ts`, `createExistingWalletAccount.ts`, `deriveExistingWalletAccount.ts`, `discreetAccountLabel.ts`, `existingWalletProtection.ts`, `importExistingWalletAccount.ts`): each carries `rewriteJustification` (>=40 chars) and live `App.tsx`-reachable targets.
    - **8 TSX UI/screen ports** (`AccountDetailsScreen.tsx`, `AccountPickerSheet.tsx`, `AccountsScreen.tsx`, `AddAccountScreen.tsx`, `CopyAddressButton.tsx`, `PendingBackupBadge.tsx`, `WalletReadyScreen.tsx`, `WatchOnlyConversionAction.tsx`): `l5_device=PENDING_HARDWARE`.
    - **2 `RN_HOST_ONLY` StyleSheet files** (`AccountPickerSheet.styles.ts`, `styles.ts`): both import `react-native` `StyleSheet` directly (`is_pure_ts_ref_file == False`).

---

## 2. Four Mandatory Conditions Checklist

1. **Condition 1 — Atomic Delete / Detach Boundary**
   - Bound to real account `(network, name, address)`, current `slotId`, `scopeEpoch`, and `authGeneration`.
   - `bridge.rs::detach_wallet_signer_checked` and `bridge.rs::remove_wallet_checked` enforce lock gate, slot/address check, hidden check (detach rejects hidden), `needs_backup`, pending submission check, dual-network (`mainnet` + `testnet`) dApp/ledger cleanup, and metadata preservation (`preserve_account_identity_metadata`).
   - TS (`src/state/accounts/accountOperations.ts`) rolls back staged revocation **only** when native commit is confirmed not committed. Any post-commit error (native cleanup error, deferred backup cleanup error, UI refresh error, or `writePrefsStrict()` failure in `wallet.ts::onAccountDeletedCommitted`) marks `pendingAccountCleanups` and never falsely reports "not deleted / not detached".
   - `convertAccountToWatchOnly` releases `protectionMutex.runExclusive` **before** awaiting `reconcilePendingBiometricRevocations()` so reconciliation never self-collides with `protection-busy`.

2. **Condition 2 — Mnemonic Options, Visible Watch-Only Upgrade & Contract Address Deferral**
   - Real `mnemonicPassphrase`, `accountIndex` (`0..=0x7fff_ffff`), and `language` flow from UI -> TS -> Rust `import_mnemonic_wallet_with_options` & `attach_wallet_mnemonic_with_options`.
   - Importing a mnemonic or secret key matching an existing visible watch-only Classic address atomically upgrades it in place (`save_or_upgrade_visible_watch_only`), preserving `label` and `hidden`. Duplicate protected/hidden addresses are rejected.
   - **Contract (`C...`) watch-only deferral**: `vendor/fresnica/reference/rust-client/src/storage.rs:319` (`validate_record`) and `wallet.rs:79` hard-reject non-Classic addresses. Per repository rule, `vendor/` was **not** modified; `C...` watch-only imports are cleanly rejected at the Rust boundary, while TS `identityKind` and verbatim `isAccountReadOnly` remain contract-ready.

3. **Condition 3 — Explicit HD Source Binding & Consistent Persistent Backup Guard**
   - `deriveHdWallet` binds strictly to user-selected source `(network, name, address, slotId)` (never implicitly `selectedWallet()`).
   - Accepts integer index `0..=0x7fff_ffff` (`0` is valid); rejects `> 0x7fff_ffff` (`invalid-derivation-index`) and unverified/unknown backup sources (`hd-source-not-eligible`).
   - `src/state/security/nshSecurityPorts.ts` (`toSignerRecord`) never treats unknown/undefined `backupPending` on a `"mnemonic"` wallet as `"confirmed"` — maps `mnemonic` to `backupPending === false ? "confirmed" : "deferred"`, and `secret` to `"not-required"`.
   - Same persistent pending-backup guard applies across delete, hide, detach, and HD derive while preserving at least one visible account per network.

4. **Condition 4 — Pure-Type Verification & Real Mutable Repository Reuse**
   - `scripts/check_parity_ledger.py` upgraded with `is_type_only_ts_file()` + `collect_type_consumers()`. Verified across Batch 1 + Batch 2 that **only** the 3 pure-type files (`AccountSignerRepository.ts`, `capabilities/account/types.ts`, `capabilities/signer/types.ts`) match `is_type_only_ts_file == True`.
   - Value-exporting pure-TS `VERBATIM` files retain strict value-reachability and mandatory `kind: "consumer-output-dependence"` runtime tests outside `src/core/ref/__tests__/`.
   - `src/state/accounts/nshAccountRepository.ts` implements **real** mutable `setAccountSortOrders`, `setAccountLabel`, `setAccountHidden`, and `isWatchOnly` (zero `readonlyErr` write stubs). Reordering in `SettingsScreen` is driven by verbatim `moveAccount`.

---

## 3. Plan vs Actual Deviation Table (计划 vs 实际偏差对照表)

| # | Area | Frozen Plan Assumption (`docs/BATCH_02_PLAN.md`) | Actual Finding & Resolution | Deviation Type |
|---|---|---|---|---|
| 1 | `discreetAccountLabel.ts` | Decide empirically whether `@ui/*` / `@capabilities/*` aliases resolve in NSH. | `nsh check .` returned `TS2307` for alias imports. Kept identical logic in `src/core/ref/discreetAccountLabel.ts` with 2-line relative import adaptation; honestly classified `ADAPTED`. | Empirical classification |
| 2 | `vendor/` metadata wipe on detach/attach | Assumed vendor detach/attach preserves account identity metadata. | `vendor/.../wallet.rs:231,243` resets/replaces `metadata` on attach/detach. Added `preserve_account_identity_metadata` in `ext/fresnica-native/src/bridge.rs` with zero `vendor/` edits. | Vendor workaround |
| 3 | Contract (`C...`) watch-only | Verify whether Rust storage supports `C...` watch-only addresses. | `vendor/.../storage.rs:319` (`validate_record`) and `wallet.rs:79` hard-reject non-Classic addresses. Cleanly rejected at Rust boundary; TS `identityKind` and `isAccountReadOnly` stay contract-ready; documented deferral (zero `vendor/` edits). | Deferred capability |
| 4 | Legacy Rust tests | Expected existing Rust tests to pass unchanged after adding atomic guards. | Two legacy Rust tests relied on missing duplicate/backup/short-passphrase guards (`bridge_wallet_lifecycle_...`, `bridge_hd_derivation_...`). Updated test inputs cleanly; all 90/90 Rust tests pass. | Test expectation update |
| 5 | `check_parity_ledger.py` pure-type gate | Plan required Condition 4 pure-type verification instead of fake runtime tests. | Added `is_type_only_ts_file()` + `collect_type_consumers()` checking `App.tsx`-reachable type consumers; confirmed exactly 3 files classified type-only across B1+B2. Value-exporting gate untouched. | Gate extension |
| 6 | Planner-review hardening (Polish A) | Not detailed line-by-line in initial plan. | (a) `nshSecurityPorts.ts:95` hardened `backupPending === undefined` on `"mnemonic"` from `"confirmed"` to `"deferred"`, `"secret"` -> `"not-required"`. (b) `wallet.ts::onAccountDeletedCommitted` switched from `void savePrefs()` to `writePrefsStrict()` so post-commit prefs failures enter `pendingAccountCleanups`. (c) `createProtectedWallet` wired to verbatim `mnemonicGenerationStrength`. | Security/correctness hardening |
| 7 | `deriveExistingWalletAccount.ts` cross-batch type import | Imports `OnboardingProvisioningDependencies` from Batch 3 `features/onboarding/runOnboardingProvisioning.ts`. | Added minimal 1-line type-only shim at `src/core/ref/features/onboarding/runOnboardingProvisioning.ts` so `deriveExistingWalletAccount.ts` typechecks verbatim without pulling in Batch 3 implementation. | Cross-batch type shim |
| 8 | Mutex self-collision on `convertAccountToWatchOnly` | Assumed `executeDetachChecked` could fire `reconcilePendingBiometricRevocations()` inside `runProtectionExclusive`. | Caught by `src/core/accountParity.test.ts`: `reconcilePendingBiometricRevocations()` acquires `protectionMutex.runRegister`, colliding with active `runExclusive`. Fixed by deferring reconcile until immediately **after** `runProtectionExclusive` releases in `convertAccountToWatchOnly`. | Concurrency bug fix |
| 9 | `features/accounts/*.styles.ts` purity check | Needed verification against Batch 1's pure-TS style lesson. | Both `AccountPickerSheet.styles.ts` and `styles.ts` import `react-native` `StyleSheet` directly (`is_pure_ts_ref_file == False`); legitimately classified `RN_HOST_ONLY`. | Confirmed as planned |
| 10 | Sync `detachWalletSignerSync` / `deleteAccountChecked` `protection-busy` check | Added early `isProtectionExclusiveBlocked()` guard during Batch 2 refactor. | Caught by full `nsh test .`: broke Batch 1 R6 P1-A (`credentialHandoffParity.test.ts`) and Batch 1 P1-B (`securityParity.test.ts`), which require sync detach/delete to stage durable revocation / bump `authGeneration` even while an async enroll/revoke holds `protectionMutex`. Removed early reject on those 2 sync paths while keeping async `convertAccountToWatchOnly` inside `runProtectionExclusive`. | Batch 1 regression fix |

---

## 4. Verification Summary

- In-workspace gates & tests: populated in commit verification output (`check_i18n.py`, `check_parity_ledger.py`, `cargo test`, `nsh check .`, `nsh test .`).
- Disposable clean-clone offline verification (`/tmp/fresnica-b2-verify` with copied `.nsh/rust-describe/Cargo.lock` and `.nsh/rust/Cargo.lock`): includes all Batch 2 suites (`accountParity.test.ts`, 5 migrated upstream account suites), `App.test.tsx`, and all Batch 1 independent reviewer witnesses (`Audit*.test.ts` + `AuditRound3Flag.py`) from `/opt/fresnica/review/Fresnica-NSH-Batch-1-70e9f2f-evidence/`.
- `git diff --name-only vendor/`: empty (zero `vendor/` modifications).

## 5. L5 Hardware Verification Status

- **Batch 1**: 14 `PENDING_HARDWARE` / 5 `N/A` (unchanged; parallel real-device pass pending).
- **Batch 2**:
  - 25 `PENDING_HARDWARE` (9 value-exporting `VERBATIM` + 8 approved `ADAPTED`/`PORTED` pure-TS + 8 TSX UI/screen ports).
  - 5 `N/A` (3 pure-type `VERBATIM` + 2 `RN_HOST_ONLY` StyleSheet files).
  - No L5 claim is marked `PASS` without a physical Android device run and 64-hex `apkSha256`.

---

## 6. Round 2 Remediation — Four Root-Cause Security Invariants

Following external review of `ecc4705`, all four invariant categories were hardened across Rust (`ext/fresnica-native/src/bridge.rs`, zero `vendor/` edits) and TypeScript while preserving all Batch 1 security boundaries:

1. **Account Identity Binding**
   - Added checked FFI methods: `rename_wallet_for_account`, `attach_wallet_secret_checked`, `attach_wallet_mnemonic_checked`.
   - `remove_wallet_checked` uses `SlotExpectation::Checked`: rejects empty `expected_slot_id` on protected wallets and rejects non-empty `expected_slot_id` on watch-only wallets.
   - `detach_wallet_signer_checked` rejects empty/mismatched `expected_slot_id`, hidden accounts, and duplicate-address records; TS `executeDetachChecked` verifies `parsed.detached === true`.
   - TS `renameWallet`, `setWalletHidden`, `attachWalletSecret`, `attachWalletMnemonic` require explicit `WalletTarget` (no name-only or `selectedWallet()` fallbacks).
   - `OnboardingScreen` matches the selected HD candidate strictly by `nshAccountId(w) === picked.signerId && !w.hidden`.
   - `wallet_to_json_for_network` projects Classic accounts onto the target operation network (`mainnet`/`testnet`).
   - `nshSecurityPorts.ts::toAccountRecord` derives `identityKind` from `C` vs `G` prefix.
   - `SettingsScreen` uses `walletIdentity` for sorting disable state and hidden list keys.
2. **Address Uniqueness**
   - `add_watch_wallet` and `save_mnemonic_wallet_draft` enforce lock state, supported network, and full-store Classic address uniqueness (`duplicate-account-identity`).
   - `save_or_upgrade_visible_watch_only` rejects multi-duplicate legacy disk records and **never** overwrites or invents `metadata["label"]` from incoming import/derive names; upgrades retire review scope (`retire_review_scope`).
   - `defaultWalletName` skips already-taken wallet names after deletions.
   - `addWatchOnlyWallet`, `importMnemonicWallet`, `importSecretWallet` fail closed when `appLocked()`.
3. **HD Source Eligibility**
   - `derive_hd_wallet_impl` loads strictly via `storage.load(trimmed_source)` (no default-wallet fallback) and validates network, address, slot, non-watch-only, `mnemonic` type, non-hidden, verified backup, and address uniqueness **before** passphrase verification (`authorize_provision` / `reveal_record`).
   - `wallet.ts::deriveHdWallet` removes the `selectedWallet()` fallback and requires `explicitSource`.
   - `accountOperations.ts::deriveHdAccount` enforces `Number.isSafeInteger` + `0..=0x7fff_ffff` (`0` valid) and verbatim `listExistingWalletHdSourceCandidates`.
4. **Pending-Backup State Guard**
   - Rust `needs_backup()` fails closed for unknown wallet types (`_ => true`).
   - `set_wallet_hidden_checked`, TS `setWalletHidden`, and `AccountDetailsScreen` block hiding unverified-backup accounts (`account-hide-requires-verified-backup`) while still allowing unhide (`false`).
   - `isBackupPendingForAccount` fails closed on `backupPending === true` or unknown protected `walletType`.
   - `isWalletBackupDeferred` accepts `WalletTarget` (network-scoped exact match) and lets persistent Rust `backupPending` override stale `deferredBackupWalletNames` prefs.
   - `nshSecurityPorts.ts::toSignerRecord` maps `w.backupPending === true` to `"deferred"` across all recovery kinds.

### Round 2 Test Evidence
- Rust: `cargo test` **91/91** (including new `batch2_r2_identity_uniqueness_hd_eligibility_and_backup_guards` and updated `classic_wallets_shared_across_networks_and_rename_hide`).
- TS: `nsh test .` **662/662** (including 4 new `Batch2 R2 (Cat 1–4)` tests in `src/core/accountParity.test.ts`).
- `git diff --name-only vendor/`: empty.

---

## Round 3 — True Upstream Source Reuse & Behavioral Alignment

Triggered by external source-reuse audit (`de7dbc4 -> a3c49e0`, `BLOCKED`).
Remediated all source-reuse gaps, minimally-adapted files, unreachable legacy misclassifications, and 3 confirmed behavioral discrepancies without modifying `vendor/`, `/opt/fresnica/ref-mobile`, or `/opt/fresnica/review/`, and without weakening any Batch 1 or Batch 2 Round 2 security invariant.

### 1. 4 Minimally-Adapted Upstream Files (import lines only; bodies 100% unchanged)
- `src/core/ref/ui/components/Card/surfaceGroupStyles.ts` (2 import edits; outside Batch 2 30-file scope, verified directly in Round 3 tests & live in `AccountDetailsScreen.tsx`)
- `src/core/ref/features/accounts/AccountPickerSheet.styles.ts` (2 import edits; live in `src/features/accounts/AccountPickerSheet.tsx`)
- `src/core/ref/features/accounts/styles.ts` (3 import edits; live in `PendingBackupBadge.tsx`, `CopyAddressButton.tsx`, `SettingsScreen.tsx`)
- `src/core/ref/features/accounts/PendingBackupBadge.tsx` (host/theme/locale imports only; exact JSX & `[styles.hiddenBadge, styles.backupBadge]` array; verified light/dark × `en`/`zh`/`zh-TW`)

Supported by `src/ui/refHostAdapter.ts` (`StyleSheet` typed with `NamedStyles`, `useAppTheme`, Proxy-backed reactive `useThemedStyles`, `useLocalization`) and `negativeStrong` added to `src/ui/theme.ts`.

### 2. Rust Staged Atomic Provisioning FFI (`ext/fresnica-native/src/bridge.rs`)
- Added `StagedWalletProvision` (`MAX_STAGED_PROVISIONS = 32`, cleared on `lock_session()`) and 6 synchronous methods:
  - `prepare_protected_secret`
  - `prepare_protected_mnemonic`
  - `prepare_generated_mnemonic` (`english`, `chinese_simplified`, `chinese_traditional` × 12/24 words)
  - `prepare_derived_mnemonic_signer` (HD eligibility verified before passphrase; index `0..=0x7fffffff`)
  - `verify_protected_signer_passphrase` (handles both `nsh-staged:...` and stored wallet identity without colon-splitting ambiguity)
  - `commit_staged_wallet_provision` (single-use atomic commit enforcing lock gate, protection inventory, HD source re-check, address uniqueness, and visible watch-only upgrade preserving metadata)
- Rust unit test `batch2_r3_staged_provision_3lang_verify_upgrade_and_lock_guards` added; total Rust suite: **92/92 PASS**.

### 3. 30-File Batch 2 Reuse Breakdown (Machine-Verified by `scripts/check_parity_ledger.py --strict`)
- **18 `VERBATIM`** (byte-identical to `ref-mobile`, live value/type-reachable from `App.tsx`):
  - 12 previously accepted (`AccountSignerRepository`, `accountImportFormat`, `accountOrder`, `accountVisibility`, `createNetworkAccountRepository`, `isAccountReadOnly`, `newMnemonicLength`, `pendingMnemonicDraft`, `renameAccount`, `account/types`, `walletInvariants`, `signer/types`)
  - 6 newly live-wired orchestration modules (`deleteLocalAccount`, `watchOnlyConversion`, `provisionAccount`, `importExistingWalletAccount`, `deriveExistingWalletAccount`, `existingWalletProtection`) via cached per-network `AccountSignerRepository` in `src/state/accounts/nshProvisioningAdapter.ts` and `src/state/accounts/accountOperations.ts`
- **4 `ADAPTED`**: `AccountPickerSheet.styles.ts`, `styles.ts`, `PendingBackupBadge.tsx`, `discreetAccountLabel.ts`
- **6 `PORTED`**: `CopyAddressButton.tsx`, `AccountPickerSheet.tsx`, `AccountsScreen.tsx` (`SettingsScreen.tsx`), `AccountDetailsScreen.tsx`, `AddAccountScreen.tsx` (`OnboardingScreen.tsx` + `GeneratedWalletBackup.tsx`), `WatchOnlyConversionAction.tsx`
- **2 `UPSTREAM_UNREACHABLE`** (machine-verified 0 non-test importers in `/opt/fresnica/ref-mobile/src/`, `targets: []`, no fake routes): `createExistingWalletAccount.ts`, `WalletReadyScreen.tsx`

### 4. 3 Restored Behavioral Gaps
1. **Collision & duplicate-label address disambiguation**: extracted pure-TS `findReviewValueCollisions` into `src/core/ref/reviewValueCollisions.ts` and `computeAccountDisplayDisambiguation` in `AccountPickerSheet.tsx`, expanding full 56-char addresses in both `AccountPickerSheet` and `AccountsSettingsPage` (discreet mode still hides addresses completely).
2. **`CopyAddressButton.tsx`**: full `'idle' | 'copying' | 'copied' | 'error'` state machine, busy double-tap guard, error/retry without leaking native details, mounted cleanup, all 3 forms (`iconOnly`, `buttonOnly`, default row) across `address` / `transaction-hash` / `order-id`, using upstream `.success` / `.error` i18n keys.
3. **3-language + 12/24 + Regenerate mnemonic drafts**: `GeneratedWalletBackup.tsx` exposes `English` / `简体中文` / `繁體中文` selector, `24 words` / `12 words` switch, and passphrase-gated `Regenerate` powered by verbatim `prepareGeneratedMnemonicDrafts`, `refreshGeneratedMnemonicDraft`, and `commitGeneratedMnemonicDraft`.

### 5. Status & Explicit Non-Claims
- **L5 hardware E2E**: `PENDING_HARDWARE` (not executed on physical Android device in this round).
- **Batch 3 (`features/onboarding`)**: NOT started.
- **Note on `vendor/fresnica/reference/rust-client/src/wallet.rs`**: `import_watch_record` remains unchanged and rejects `C...` watch-only addresses (`watch-only wallet requires a Classic G address`).
