> 1899493 的机器账本快照为 B2 共 30 行，18 VERBATIM（3 类型、15 值）、4 ADAPTED、6 PORTED、2 UPSTREAM_UNREACHABLE。28 VERIFIED 与 2 不可达是开发方账面状态。两份样式已改 ADAPTED 并列待真机，N/A 现为 3 类型和 2 原版无入口，25 待真机。四个样式/徽标原文已复核，公共 X1 单列。原编排存在值调用，适配器语义、六个界面正文与消费者证据仍需复验。R3 的 Rust 92/92 为开发方记录，未由 Planner 重跑。合约地址观察账户仍延期。无五层通过、发布或下一批许可。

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

---

## Batch 2 Round 4 Rework (Planner v2 `Planner-B1-B2-1899493-v2`)

Executed after Batch 1 Round 10 (`docs/AUDIT_BATCH_01_R10.md`: `S13`/`S14`/`S17` minimal style adaptation + 4-suite/53-case upstream B1 UI test map; no changes to protected signing/credential logic).

### 1. §1 Native Proof, Storage Partitions & Pre-Open Binding
- **B10 Rust-native 3-word proof validation (`ext/fresnica-native/src/bridge.rs`)**:
  - Added `StagedProvisionOrigin { Generated { phrase: Zeroizing<String> }, Imported, Derived }` on `StagedWalletProvision`.
  - Upgraded `commit_staged_wallet_provision` with 8th parameter `proof_json: String`: `Generated + "confirmed"` requires 3 distinct 0-indexed positions matching the generated phrase case-insensitively (`mnemonic-backup-mismatch`); `Generated` rejects `"not-required"` / `""` (`invalid-backup-state`); `Imported`/`Derived` accept `"confirmed"`/`"not-required"` and reject `""`/`"deferred"`/unknown (`invalid-backup-state`).
  - `src/state/accounts/nshAccountRepository.ts` stops defaulting unknown `signer.backupState` to `"not-required"` (passes `""` to fail closed in Rust).
  - `src/state/accounts/nshProvisioningAdapter.ts` passes transient `proofJson` (cleared in `finally`) and exposes `discardStaged(networkId?)`.
- **B06 Exact 4-Partition Storage & Cleanup Map**:

| Partition | Backing Store | Keying `(network, account)` | Cleared When | Re-read Behavior |
|---|---|---|---|---|
| `balance` | In-memory signal (`balanceSnapshot` in `src/state/wallet.ts`) + Rust `redb` `CACHE` ledger-v2 (`ledger-v2:{net}:{sha256(wallet_name)}:`) | `(networkId, accountAddress)` in TS `onClearMemoryPartitions`; `(network, sha256(wallet_name))` in Rust `clear_ledger_wallet` | On `deleteLocalAccount` decision (skipped if another account shares address) via `onClearMemoryPartitions` + native `clear_ledger_wallet` | Reset to `null`; re-fetched on next active refresh |
| `history` | In-memory `historyOwner` (`src/state/wallet.ts`) + Rust `redb` `CACHE` (`cache:{net}:{wallet_name}:` / `ledger-v2:`) | `(networkId, accountAddress)` in TS `onClearMemoryPartitions`; `(network, wallet_name)` in Rust `clear_wallet_scope` / `clear_ledger_wallet` | On `deleteLocalAccount` decision (skipped if shared address) | `historyOwner.reset()`; reloads from Horizon on demand |
| `claimable` | In-memory signal (`claimableBalances` in `src/state/wallet.ts`) | `(networkId, accountAddress)` in TS `onClearMemoryPartitions` | On `deleteLocalAccount` decision (skipped if shared address) | Reset to `[]`; re-fetched on next sync |
| `contractAssets` | Rust `redb` `CONTRACT_ASSETS` table (`ext/fresnica-native/src/store.rs`) | `{net}\|{account_address}\|...` | On `deleteLocalAccount` decision (skipped if shared address) via `bridge.clearContractAssetsPartition(networkId, accountAddress)` → `store.clear_contract_assets_for_account` | Returns empty list until re-tracked |

  - Both `deleteAccountChecked` and `prepareConvertAccountToWatchOnly` split the native Rust call from JSON parse / post-commit cleanup: once the native call returns, `stagedRevocation` is **never** rolled back, and cleanup errors record `cleanupPending`.
- **B14 / B24 Pre-open Watch-Only Conversion Binding**:
  - `accountOperations.ts::prepareConvertAccountToWatchOnly(target)` binds `accountId`, `walletName`, `address`, `expectedSlotId`, `initialScopeEpoch`, and `initialAuthGen` **before** `WatchOnlyConversionAction` opens its sheet; slot/scope/account drift retires the prepared handle without invoking native detach; single-shot `safeRollbackOnce()` guards pre-commit rollback.

### 2. §2 Upstream-Aligned UI Fixes
- **B27 (`src/core/ref/discreetAccountLabel.ts`)**: restored exact `Pick<AccountRecord, 'label' | 'address'>` signature with only 2 import edits.
- **B21 (`CopyAddressButton`)**: `AccountDetailsScreen.tsx` passes `numberOfLines={0} appearance="interface-flow"`; `OperationDetailsScreen.tsx` passes `iconOnly` (identifier) and `kind="transaction-hash" iconOnly` (tx hash).
- **B18 (`AccountPickerSheet`)**: removed extra `duplicateLabels` expansion so `computeAccountDisplayDisambiguation(wallets)` returns `ReadonlySet<string>` from verbatim `findReviewValueCollisions` ONLY; added `selectionEpoch` / `stillPresent` guard; replaced inline picker in `DappScreen.tsx` with shared `<AccountPickerSheet />`.
- **B19 (`SettingsScreen.tsx`)**: copy button coexists with `acctStyles.sortControls` during sorting, using localized key and `movingId` busy guard.
- **B22 (`HomeScreen.tsx`)**: mounted `<PendingBackupBadge />` on Home deferred-backup reminder; `AccountReuseFixture.tsx` tests all 6 `light`/`dark` × `en`/`zh`/`zh-TW` combinations.
- **B20 (`OnboardingScreen.tsx`)**: removed auto-selection of `candidates[0]` in HD derivation (`hdSourceSignerId` starts `""`, submit disabled until explicit user selection). `App.test.tsx` Test 12 explicitly selects `"RootHD"`.

### 3. `B2-tests.tsv` 18-Suite / 242-Case Coverage Table

| Upstream Test Suite (`ref-mobile`) | Expanded Cases | NSH Status / Location | Notes |
|---|---:|---|---|
| `capabilities/account/__tests__/accountOrder.test.ts` | 5 | Migrated verbatim (`src/core/ref/__tests__/account/accountOrder.test.ts`) | 5/5 PASS |
| `capabilities/account/__tests__/accountVisibility.test.ts` | 5 | Migrated verbatim (`src/core/ref/__tests__/account/accountVisibility.test.ts`) | 5/5 PASS |
| `capabilities/account/__tests__/deleteLocalAccount.test.ts` | 15 | Migrated verbatim (`src/core/ref/__tests__/account/deleteLocalAccount.test.ts`) | 15/15 PASS + B06 live 4-partition test in `accountSourceReuseParity.test.ts` |
| `capabilities/account/__tests__/generatedMnemonicDrafts.test.ts` | 19 | **Migrated verbatim R4** (`src/core/ref/__tests__/account/generatedMnemonicDrafts.test.ts`) | 19/19 PASS |
| `capabilities/account/__tests__/networkAccountContext.test.ts` | 8 | **7/8 migrated R4** (`src/core/ref/__tests__/account/networkAccountContext.test.ts`); 1/8 deferred | Balance cache case (`loadBalanceSnapshot`/`BalanceCacheHydration`) deferred to Batch 3 |
| `capabilities/account/__tests__/provisionAccount.test.ts` | 31 | Migrated verbatim (`src/core/ref/__tests__/account/provisionAccount.test.ts`) | 31/31 PASS |
| `capabilities/account/__tests__/renameAccount.test.ts` | 4 | Migrated verbatim (`src/core/ref/__tests__/account/renameAccount.test.ts`) | 4/4 PASS |
| `capabilities/account/__tests__/walletInvariants.test.ts` | 3 | Migrated verbatim (`src/core/ref/__tests__/account/walletInvariants.test.ts`) | 3/3 PASS |
| `capabilities/account/__tests__/watchOnlyConversion.test.ts` | 16 | Migrated verbatim (`src/core/ref/__tests__/account/watchOnlyConversion.test.ts`) | 16/16 PASS + B14/B24 pre-open binding test |
| `features/accounts/__tests__/deriveExistingWalletAccount.test.ts` | 13 | Migrated verbatim (`src/core/ref/__tests__/account/deriveExistingWalletAccount.test.ts`) | 13/13 PASS |
| `features/accounts/__tests__/existingWalletProtectionPolicy.test.ts` | 2 | **Migrated verbatim R4** (`src/core/ref/__tests__/account/existingWalletProtectionPolicy.test.ts`) | 2/2 PASS |
| `features/accounts/__tests__/importExistingWalletAccount.test.ts` | 10 | Migrated verbatim (`src/core/ref/__tests__/account/importExistingWalletAccount.test.ts`) | 10/10 PASS |
| `features/accounts/__tests__/protectedProvisioningLifetime.test.ts` | 21 | **18/21 migrated R4** (`src/core/ref/__tests__/account/protectedProvisioningLifetime.test.ts`); 3/21 mapped to B25/Batch 3 | `createExistingWalletAccount` sub-cases mapped to `B25 UPSTREAM_UNREACHABLE`; `applicationSession` stale first-run wrapper deferred |
| `features/accounts/__tests__/AccountPickerSheet.test.ts` | 18 | RN-mock UI suite; NSH equivalent in `AccountReuseFixture.tsx` + `accountSourceReuseParity.test.ts` | Collision 3-case matrix, discreet hide, 6-combo badge |
| `features/accounts/__tests__/AccountsScreen.test.ts` | 15 | RN-mock UI suite; NSH equivalent in `accountParity.test.ts` + `SettingsScreen.tsx` | Copy+sort coexistence, `moveAccount` persistence |
| `features/accounts/__tests__/AddAccountScreen.test.ts` | 19 | RN-mock UI suite; NSH equivalent in `App.test.tsx` + `accountSourceReuseParity.test.ts` | Explicit HD source (`RootHD`), 3-lang × 12/24, Regenerate |
| `features/accounts/__tests__/CopyAddressButton.test.ts` | 26 | RN-mock UI suite; NSH equivalent in `AccountReuseFixture.tsx` + `accountSourceReuseParity.test.ts` | Busy guard, retry, no diagnostic leak, 3 forms |
| `features/accounts/__tests__/createExistingWalletAccount.test.ts` | 12 | `B25 UPSTREAM_UNREACHABLE` | No production caller in upstream `ref-mobile` |
| **Total** | **242** | **13 pure-TS suites: 148/152 run in NSH (4 deferred/B25) + 4 UI suites: 78/78 per-case NSH suites + 1 `B25` suite: 12 unreachable** | Exact sum: `152 + 78 + 12 = 242` |

### 4. Explicit Non-Claims
- `C...` contract-address watch-only accounts remain deferred (`vendor/fresnica/reference/rust-client/src/wallet.rs`).
- `B23` (`WalletReadyScreen.tsx`) and `B25` (`createExistingWalletAccount.ts`) remain `UPSTREAM_UNREACHABLE` (`targets: []`).
- `X1` (`ui/components/Card/surfaceGroupStyles.ts`) is tracked outside the 30 Batch 2 files.
- **L5 physical Android hardware E2E**: `PENDING_HARDWARE` (no L5 PASS claim).
- **Batch 3 (`features/onboarding`)**: NOT started.

---

## Batch 2 Round 5 Rework (Closing `f0030b7` Review: §1 Unified Contract + §2 6-TSX Adaptation + Exact 242-Case Ledger)

### 1. §1 Unified Account Operation Contract (No Local Patches)
- **Rust `ext/fresnica-native/src/bridge.rs`**:
  - `commit_staged_wallet_provision` peeks/borrows and validates (`network`, `expected_address`, `backup_state`, 3-word `proof_json`, `protection_inventory`, HD source eligibility, upgrade target / uniqueness) **before** removing `staged_handle`, so a wrong 3-word proof returns `mnemonic-backup-mismatch` while keeping the draft alive for retry.
  - Added `redb`-backed `get_pending_account_cleanups` & `set_pending_account_cleanups` (`sys:pending-account-cleanups`).
  - Added Rust unit test `batch2_r5_wrong_proof_preserves_staged_handle_and_cleanups_persist` (Rust suite now **93/93**).
- **`src/state/accounts/accountCommitContract.ts`**:
  - Single `AccountCommitOutcome<T>` & `executeNativeCommit` boundary shared across `createAccount`, `createAccountWithSigner`, `upgradeWatchOnlyAccountWithSigner`, `detachWalletSignerChecked`, `detachWalletSignerSync`, and `removeWalletChecked`.
  - Native `Err` -> single-shot rollback only; post-native JSON parse failure -> NEVER roll back, persist durable `uncertain:` entry, throw `account-commit-outcome-uncertain`; post-commit task failure -> preserve committed identity, persist durable cleanup entries.
- **Honest physical biometric slot checks (`src/state/security/credentialStore.ts` + `src/state/accounts/accountOperations.ts`)**:
  - Removed stale duplicate `executeDetachChecked`.
  - Added `hasPhysicalBiometricSlot` and `revokeSingleWalletSignerInsideExclusive` (zero edits to existing B1 lifecycle/mutex/rotation logic); `prepareConvertAccountToWatchOnly` binds `accountId`, `walletName`, `address`, `expectedSlotId`, `initialScopeEpoch`, `initialAuthGen`, `initialRevision` before opening confirmation and blocks detach if physical slot deletion fails.
- **Post-save re-selection**:
  - `retrySelectCommittedWallet` + `pendingSelectionAccountId` + `getLastCommittedExistingWalletKey` preserve committed identity so Retry never re-creates.

### 2. §2 Minimal Adaptation of All 6 Upstream TSX Files (`src/core/ref/features/accounts/*.tsx`)
Host adapters (`src/ui/refHostAdapter.ts`, `src/ui/refAccountHostPrimitives.tsx`) provide `AccessibilityInfo`, `AppState`, `createReviewAuthorization`, `RefText`, `Pressable`, `ScrollView`, `Screen`, `Card`, `CenteredPageHeader`, `RefBottomSheet`, `AccountAvatarImage`, `RefAccountAvatar`, `RefAccountIdentity`, `RefButton`, `NativeButton`, `RefField`, `SensitiveField`, `SelectField`, and `PassphrasePrompt`.

| ID | Adapted Core File | Live Production Mount | Per-Case Test Suite |
|---|---|---|---|
| B21 | `src/core/ref/features/accounts/CopyAddressButton.tsx` | `src/features/accounts/CopyAddressButton.tsx` | `src/core/ref/__tests__/accounts/CopyAddressButton.test.tsx` (26/26) |
| B18 | `src/core/ref/features/accounts/AccountPickerSheet.tsx` | `src/features/accounts/AccountPickerSheet.tsx` → `App.tsx` + `src/screens/DappScreen.tsx` | `src/core/ref/__tests__/accounts/AccountPickerSheet.test.tsx` (18/18) |
| B19 | `src/core/ref/features/accounts/AccountsScreen.tsx` | `src/screens/SettingsScreen.tsx::AccountsSettingsPage` | `src/core/ref/__tests__/accounts/AccountsScreen.test.tsx` (15/15) |
| B24 | `src/core/ref/features/accounts/WatchOnlyConversionAction.tsx` | `src/features/accounts/WatchOnlyConversionAction.tsx` → `AccountDetailsScreen` | `src/core/accountSourceReuseParity.test.ts` (R4/R5) |
| B16 | `src/core/ref/features/accounts/AccountDetailsScreen.tsx` | `src/screens/AccountDetailsScreen.tsx` (preserves B1 reveal/QR modal via `recoveryButtonLabel`) | `App.test.tsx` Tests 4, 15, 19, 23 |
| B20 | `src/core/ref/features/accounts/AddAccountScreen.tsx` | `src/screens/OnboardingScreen.tsx` (`!props.embedded && wallets().length > 0`) | `src/core/ref/__tests__/accounts/AddAccountScreen.test.tsx` (19/19) |

### 3. Exact `B2-tests.tsv` 242-Case Arithmetic & Consumer Chains
- **13 pure-TS suites**: `5 + 5 + 15 + 19 + 8 + 31 + 4 + 3 + 16 + 13 + 2 + 10 + 21 = 152` upstream cases; **148/152** executed in NSH (1 `networkAccountContext` balance-cache case deferred to Batch 3; 3 `protectedProvisioningLifetime` sub-cases mapped to `B25`/Batch 3).
- **4 UI suites**: `26 + 18 + 15 + 19 = 78` upstream cases; **78/78** covered case-by-case under `src/core/ref/__tests__/accounts/`.
- **1 unreachable suite**: `createExistingWalletAccount.test.ts` = **12** cases (`B25 UPSTREAM_UNREACHABLE`).
- **Total**: `152 + 78 + 12 = 242`.
- **`X1` (`ui/components/Card/surfaceGroupStyles.ts`)**: tracked outside B2's 30-file count, now `VERIFIED / ADAPTED` with real consumers (`accounts/styles.ts`, `AccountDetailsScreen.tsx`, `S13`, `S14`).
- **`S01` (`authorizeAccountProtection.ts`)**: targets now reflect both verbatim JS consumer chain (`authorizeAccountProtection.ts` -> `existingWalletProtection.ts` -> `importExistingWalletAccount.ts` -> `nshProvisioningAdapter.ts`) and Rust atomic boundary (`bridge.rs::commit_staged_wallet_provision`, `app_protection.rs::authorize_provision`).

### 4. Honest Hardware & Batch Status
- **Batch 1 L5**: **17** `PENDING_HARDWARE` / **2** `N/A`
- **Batch 2 L5**: **25** `PENDING_HARDWARE` / **5** `N/A` (3 pure-type + `B23` + `B25`)
- **`C...` contract watch-only**: still deferred (`vendor/` untouched).
- **Batch 3 (`features/onboarding`)**: NOT started.
