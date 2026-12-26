# Batch 2 Frozen Plan — Account Lifecycle (`capabilities/account` + `capabilities/signer` + `features/accounts`)

- **Baseline**: `70e9f2f1b9dbc3ac9d212c3f58b2d26ec3b01ed5` (`feat/trusted-webview-and-parity-gates`)
- **Reference Donor (READ-ONLY)**: `/opt/fresnica/ref-mobile` @ `de7dbc40545c5faafd1b5adaba3521ac5230eb35`
- **Scope**: 30 files (`capabilities/account` 14 + `capabilities/signer` 1 + `features/accounts` 15); `features/onboarding` (15) deferred to Batch 3.
- **L5 Policy**: Parallel L1–L4 development approved; no production release; Batch 1 L5 remains `14 PENDING_HARDWARE / 5 N/A`.

## 4 Mandatory Expert Binding Conditions

1. **Atomic Delete / Detach Boundary**: Bind real account `(network, name, address)`, current `slotId`, `scopeEpoch`, and `authGeneration`. Pre-commit check lock state, active/pending submissions, hidden state (detach rejects hidden), stage biometric revocation before native commit, and handle dual-network dApp grants & caches. Roll back staged revocation **only** when native commit is confirmed **not** committed. Post-commit cache/UI cleanup failures mark `pendingAccountCleanups` and never falsely report "not deleted / not detached". Detach preserves account identity metadata (`label`, `hidden`).
2. **Mnemonic Options, Watch-Only Upgrade & Contract Address Capability**: Pass real `mnemonicPassphrase`, `accountIndex` (`0..=0x7fff_ffff`), and `language` through TS -> Rust `import_mnemonic_wallet_with_options` and `attach_wallet_mnemonic_with_options` (no hardcoded `""`/`0`/`None`). Atomically upgrade an existing visible watch-only wallet with the same Classic address instead of creating a duplicate (reject duplicate protected/hidden). Contract `C...` watch-only accounts are rejected at the `vendor/fresnica/reference/rust-client/src/storage.rs:319` (`validate_record`) boundary with explicit error; no `vendor/` edits; TS `identityKind` and `isAccountReadOnly` remain contract-ready.
3. **Explicit HD Source Binding & Consistent Persistent Backup Guard**: Bind HD derivation to the user-selected real source `(network, name, address, slotId)` (never implicitly `selectedWallet()`), validate confirmed/not-required mnemonic source from persistent Rust truth (`needs_backup`), validate integer index `0..=0x7fff_ffff` (`0` is valid!). Enforce one consistent persistent pending-backup guard across delete, hide, detach, and HD derive (unknown/missing backup state is never treated as verified). Preserve at least one visible account per network.
4. **Pure-Type Verification & Real Mutable Repository Reuse**: Verify the 3 pure-type files (`capabilities/signer/types.ts`, `capabilities/account/AccountSignerRepository.ts`, `capabilities/account/types.ts`) via exact blob SHA + real type-consumer usage. Require real `consumer-output-dependence` runtime tests on every value-exporting `VERBATIM` file. Build real mutable `src/state/accounts/nshAccountRepository.ts` (no `readonlyErr` write stubs for sorting/rename/visibility); sorting must be genuinely driven by verbatim `moveAccount`.

## Planned 30-File Classification

### Pure-TS Verbatim (12 planned + `discreetAccountLabel.ts` pending alias test)
- `src/capabilities/signer/types.ts` — `VERBATIM` (pure type)
- `src/capabilities/account/AccountSignerRepository.ts` — `VERBATIM` (pure type/interface)
- `src/capabilities/account/types.ts` — `VERBATIM` (pure type)
- `src/capabilities/account/accountImportFormat.ts` — `VERBATIM`
- `src/capabilities/account/accountOrder.ts` — `VERBATIM` (already copied, wire via `moveAccount`/`orderAccounts`)
- `src/capabilities/account/accountVisibility.ts` — `VERBATIM`
- `src/capabilities/account/createNetworkAccountRepository.ts` — `VERBATIM`
- `src/capabilities/account/isAccountReadOnly.ts` — `VERBATIM`
- `src/capabilities/account/newMnemonicLength.ts` — `VERBATIM`
- `src/capabilities/account/pendingMnemonicDraft.ts` — `VERBATIM`
- `src/capabilities/account/renameAccount.ts` — `VERBATIM`
- `src/capabilities/account/walletInvariants.ts` — `VERBATIM`
- `src/features/accounts/discreetAccountLabel.ts` — `VERBATIM` if NSH bundler supports `@ui/*` & `@capabilities/*` aliases; otherwise `ADAPTED` (2-line import adjustment)

### Current Classifications (Round 4 — supersedes initial 7-exception / 2-RN_HOST_ONLY draft)

- **18 `VERBATIM` (3 pure-type + 15 value-exporting pure-TS)**:
  - `AccountSignerRepository.ts`, `types.ts`, `signer/types.ts` (3 pure-type)
  - `accountImportFormat.ts`, `accountOrder.ts`, `accountVisibility.ts`, `createNetworkAccountRepository.ts`, `isAccountReadOnly.ts`, `newMnemonicLength.ts`, `pendingMnemonicDraft.ts`, `renameAccount.ts`, `walletInvariants.ts` (9 core)
  - `deleteLocalAccount.ts`, `provisionAccount.ts`, `watchOnlyConversion.ts`, `deriveExistingWalletAccount.ts`, `existingWalletProtection.ts`, `importExistingWalletAccount.ts` (6 live-wired orchestration modules over Rust atomic boundaries)
- **10 `ADAPTED`** (4 style/badge/helper + 6 minimal-adapted upstream TSX screens/components):
  - `src/features/accounts/AccountPickerSheet.styles.ts` (2 import edits)
  - `src/features/accounts/styles.ts` (3 import edits)
  - `src/features/accounts/PendingBackupBadge.tsx` (host/theme/i18n imports only)
  - `src/features/accounts/discreetAccountLabel.ts` (2 import edits; `Pick<AccountRecord, 'label' | 'address'>` restored)
- *(6 TSX files promoted from `PORTED` to `ADAPTED` in Round 5 via `src/core/ref/features/accounts/*.tsx`)*:
  - `src/features/accounts/AccountDetailsScreen.tsx`
  - `src/features/accounts/AccountPickerSheet.tsx`
  - `src/features/accounts/AccountsScreen.tsx`
  - `src/features/accounts/AddAccountScreen.tsx`
  - `src/features/accounts/CopyAddressButton.tsx`
  - `src/features/accounts/WatchOnlyConversionAction.tsx`
- **2 `UPSTREAM_UNREACHABLE`** (`targets: []`, no fake routes):
  - `src/features/accounts/WalletReadyScreen.tsx`
  - `src/features/accounts/createExistingWalletAccount.ts`
- **Shared dependency outside the 30-file count**:
  - `X1`: `src/ui/components/Card/surfaceGroupStyles.ts` (adapted with 2 import edits; used by `AccountDetailsScreen.tsx`, `features/accounts/styles.ts`, `S13`, `S14`; tracked separately from the 30 Batch 2 files).
