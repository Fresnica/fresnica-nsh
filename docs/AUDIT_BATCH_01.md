# Batch 1 External Audit Package (`capabilities/application-security` + `features/security`)

- **Branch**: `feat/trusted-webview-and-parity-gates`
- **Reference baseline (READ-ONLY)**: `/opt/fresnica/ref-mobile` @ `de7dbc40545c5faafd1b5adaba3521ac5230eb35` (649 non-test `.ts`/`.tsx` files under `src/`)
- **Ledger status**: `19 / 649` audited (`VERIFIED=14`, `RN_HOST_ONLY=5`, `DIFF_FOUND=0`, `BLOCKED=0`, `UNAUDITED=630`, `STALE=0`)
- **Review round**: Round 4 (closing P1-A and P1-B from `/opt/fresnica/review/Fresnica-NSH-Batch-1-9df67b1.md`)

> Batch 2 remains untouched until Batch 1 passes independent verification.

---

## 1. Clean-Clone Offline Verification Commands (Deterministic)

From a **clean git clone** of this commit (after `source scripts/env-0.10.sh`):

```bash
bash scripts/bootstrap-offline-locks.sh
python3 scripts/check_parity_ledger.py --module capabilities/application-security,features/security --strict
python3 scripts/check_parity_ledger.py
python3 scripts/check_i18n.py
python3 ext/nsh-privacy-shield/android/test_flag_secure.py
python3 ext/nsh-privacy-shield/android/test_clipboard.py
CARGO_NET_OFFLINE=true nsh check .
CARGO_NET_OFFLINE=true cargo test --manifest-path ext/fresnica-native/Cargo.toml verify_app_passphrase_never_unlocks_session_and_reveal_includes_mnemonic_passphrase
CARGO_NET_OFFLINE=true cargo test --manifest-path ext/nsh-privacy-shield/Cargo.toml
CARGO_NET_OFFLINE=true nsh test src/core/securityParity.test.ts
CARGO_NET_OFFLINE=true nsh test src/ui/TransactionAuthorization.test.ts
CARGO_NET_OFFLINE=true nsh test App.test.tsx
```

---

## 2. Round 4 Unified Credential Lifecycle & Authorization Protocol (Closing P1-A & P1-B)

### P1-A — Single Authorization Truth (`pendingBiometricRevocations` Blocks ALL Signing Paths)
- `canUseBiometricTxSigning(walletName?)` (`src/state/wallet.ts`) now checks `biometricTxSigningEnabled() && !pendingBiometricRevocations().includes(target) && isWalletBiometricEnrolled(target)` — unifying Settings unavailability and transaction signing authorization onto ONE predicate.
- `releaseBiometricUnlockKeyUnlocked` now checks `canUseBiometricTxSigning(w.name)` **unconditionally** (both WITH and WITHOUT `reviewAttempt`), BEFORE and AFTER OS biometric prompt, and BEFORE and AFTER SecureStorage read/write. Any pending-revocation or uncommitted credential fails closed BEFORE prompting biometrics.
- Proven by `securityParity.test.ts` test #13 (AND verified against reviewer's `AuditRound3Pending.test.ts`).

### P1-B — Monotonic `opId`-Keyed Pending Revocation Ledger (No Stale Snapshot Overwrites)
- Replaced whole-array snapshot overwrites with `pendingRevocationOps: Map<walletName, opId>` managed exclusively by two atomic primitives:
  - `stagePendingRevocations(targets, extraCommit?, extraRollback?)`: assigns a fresh monotonic `opId` per target into the live map, persists via `writePrefsStrict()`, and on error rolls back ONLY its own `opId`s without touching any concurrent wallet's intent.
  - `commitClearedRevocations(ownedTokens, extraCommit?, extraRollback?)`: removes ONLY `(walletName, opId)` entries whose live `opId` still equals the caller's token, persists via `writePrefsStrict()`, and restores only its removed tokens on error.
- Applied uniformly across `enrollTargetsDurable`, `revokeTargetsDurableUnlocked`, `reconcilePendingBiometricRevocations`, `setBiometricTxSigningEnabled(false)`, `detachWalletSigner`, `removeSelectedWallet` (preserving pre-existing pending entries even if detach/remove fails!), and `changeProtection` post-rotation renewal.
- Concurrent `removeSelectedWallet("B")` during an in-flight `revokeWalletBiometrics("A")` (or re-enrolling `"A"` while `"B"` is pending) NEVER drops `"B"` from memory or disk `bridge.getAppPrefs()`.
- Proven by `securityParity.test.ts` test #14 (AND verified against reviewer's `AuditRound3Pending.test.ts`).

### Root Foreground Window Re-Confirmation
- `resumeAppFromBackground()` (`src/state/wallet.ts`) invokes `syncScreenCaptureWindowState()` on every root `active` lifecycle transition (not only on `SettingsScreen`). Proven by `securityParity.test.ts` test #15.

---

## 3. L5 Device / Hardware Status (Honest)
All 13 non-`N/A` Batch 1 entries remain explicitly `l5_device: "PENDING_HARDWARE"` pending a same-commit Android APK build + real Android window/screenshot/recreation + physical Class-3 biometric device pass.

## Round 5 Remediation (Unified Credential Lifecycle + Security Domain Split)

- **Root Cause Fixed (Round 4 P1 — 3 failing rotation tests)**:
  - Previously, `src/state/wallet.ts` overloaded a single `pendingRevocationOps` map for both explicit revocations and temporary implicit-renewal write-ahead markers, and `changeProtection` selected renewal targets from physical keystore presence (`isWalletBiometricEnrolled`) rather than authorization state.
  - Replaced with a single unified state machine in `src/core/credentialLifecycle.ts` enforcing 5 precedence invariants:
    - **I1 (Single authorization truth)**: `isAuthorized(name, physicallyEnrolled)` requires `globalEnabled && physicallyEnrolled && !disposals.has(name)`.
    - **I2 (Revocation / global disable dominates implicit renewal)**: typed `PendingDisposalKind` (`"revocation" | "tentative-enroll" | "tentative-renew"`), monotonic `authGeneration`, and per-wallet `walletRevocationGen`. `stageImplicitRenewal` refuses to run (returns `null`, zero `opId` mutation) if revoked or globally disabled before or during rotation; `commitImplicitRenewal` refuses to clear any superseded `"revocation"` record.
    - **I3 (Explicit enrollment requires fresh generation)**: `setBiometricTxSigningEnabled(true, ...)` snapshots `authGeneration` and per-wallet `walletRevocationGen` before the biometric prompt and rejects `"authorization-context-changed"` if revoked mid-prompt; `abortExplicitEnroll` escalates undeleted written keys and preserves `priorRevoked` entries.
    - **I4 (Lossless revocation & cross-wallet isolation)**: `stageRevocation` / `commitDeleted` / `rollbackUnusedRevocation` are keyed by monotonic `opId` and `alreadyRevoked`, preventing failed account mutations from clearing pre-existing or concurrent revocations.
    - **I5 (Fail-closed cold start)**: `app_prefs.pendingBiometricRevocations` keeps backward-compatible `string[]` schema and reloads every persisted entry as `kind: "revocation"`.
- **Modular Split Out of `src/state/wallet.ts`** (3878 → 3172 lines, -706 lines, zero circular imports, 100% backward-compatible re-exports):
  - `src/core/credentialLifecycle.ts` — pure state machine & invariants.
  - `src/core/credentialLifecycle.test.ts` — 9 deterministic matrix unit tests.
  - `src/core/credentialRotationParity.test.ts` — 4 isolated end-to-end Round 4/5 regression tests (avoids QuickJS 2000ms single-tick Argon2id budget exhaustion).
  - `src/state/security/screenCapture.ts` — screen capture window state & native adapter controller.
  - `src/state/security/sessionSecurity.ts` — app lock, auto-lock, session unlock, and `protectionErrorText`.
  - `src/state/security/credentialStore.ts` — SecureStorage, biometric enrollment/revocation, signing gate, rotation renewal lease, and account-mutation revocation helpers.
- **L5 Device Status**: All 13 non-`N/A` Batch 1 entries remain honestly `PENDING_HARDWARE` pending same-commit APK + physical Android verification.

## Round 6 Remediation (Unified Rollback Ownership, Post-Commit Rotation Outcome, Final Sync Handoff & Reactivity)

- **P1-A (Rollback Ownership)**: `StagedRevocation` in `src/core/credentialLifecycle.ts` now carries the full `previousDisposals` map. `rollbackUnusedRevocation` only clears entries where `previousDisposals.get(name) === undefined` AND the staged `opId` still owns the live slot — aborting an account mutation during `tentative-enroll`, `tentative-renew`, or `revocation` never drops prior ownership or resurrects a revoked credential. `abortExplicitEnroll` also recovers missing/non-revocation live entries defense-in-depth.
- **P1-B (Post-Commit Rotation Outcome)**: `renewEnrolledAfterRotation` in `src/state/security/credentialStore.ts` wraps `stageImplicitRenewal` inside `try/catch`, uses non-throwing `abortImplicitRenewal` + `markUnpersistedRevocation`, and returns structured `RotationRenewalOutcome` (`complete | partial-recovery-required | not-applicable`). `src/state/wallet.ts` exposes `PassphraseRotationResult`, `lastPassphraseRotationResult`, `reprotectWalletPasscodeWithOutcome`, and `migrateLegacyAppPassphraseWithOutcome`; legacy boolean wrappers now return `passphraseCommitted` so a committed native passphrase change is never reported as failed. `SecuritySettingsPage` surfaces localized `security.appPassphraseChangedBiometricsIncomplete` when renewal is incomplete.
- **P1-C (Final Synchronous Dispatch Handoff)**: `releaseBiometricUnlockKeyUnlocked` binds `authGeneration`, `walletRevocationGen`, and `expectedSlotId` into `assertAuthorized()`. `withBiometricUnlockKey` invokes `ctx.assertAuthorized()` synchronously immediately before calling `operation(ctx)` (zero `await` gap), and all 10 signing callers in `src/state/wallet.ts` call `assertAuthorized()` immediately before invoking native bridge signing methods.
- **P2 (Reactive Authorization Source)**: `createCredentialLifecycle` notifies `onStateChanged`, driving `lifecycleRevision` in `src/state/security/credentialStore.ts`. `canUseBiometricTxSigning` and `isBiometricTxSigningUnavailable` unconditionally read `lifecycleRevision`, `pendingBiometricRevocations`, `biometricTxSigningEnabled`, and `biometricEnrolledNames` before any early return so `computed()`/`effect()` UI state updates synchronously when durable revocation begins.
- **Double-Fault App Lock Hardening**: `setAppLockEnabled` in `src/state/security/sessionSecurity.ts` persists preferences strictly before mutating native `lock_gate`, rolling back prefs if the native call throws.
- **Tests**: Added 3 Round 6 unit tests in `src/core/credentialLifecycle.test.ts` (12 total) and 4 isolated end-to-end tests in `src/core/credentialHandoffParity.test.ts`.
- **L5 Device Status**: All 13 non-`N/A` Batch 1 entries remain honestly `PENDING_HARDWARE` pending same-commit APK + physical Android verification.

## Round 7 (Verbatim Reuse Cleanup & Machine-Enforced Anti-Rewrite Rules)

- **21 Verbatim Pure-TS Files Copied Byte-for-Byte** (`blobSha === refBlobSha`):
  - All 8 `capabilities/application-security/*.ts` files + their 12 pure-TS port/type closure dependencies + `InMemoryAccountSignerRepository.ts` copied unchanged into `src/core/ref/`.
  - `src/core/ref/newPassphrasePolicy.ts` converted to a 1-line re-export of canonical `src/core/ref/capabilities/application-security/newPassphrasePolicy.ts`.
  - `src/core/ref/systemAuthDisableFlow.ts` verified byte-for-byte identical and wired into `SecuritySettingsPage` (eliminated dead copy).
- **Thin NSH Port Adapters (`src/state/security/nshSecurityPorts.ts`)**:
  - `createNshAccountSignerRepository`, `createNshSecuritySdkPort`, and `createNshSessionAuthenticationPort` connect verbatim `ref-mobile` orchestrators directly to `FresnicaBridge` / `LocalAuth` / reactive `WalletSummary[]`.
- **Hand-Rewritten Duplicates Removed & Wired to Verbatim Code**:
  - `src/core/securityPolicy.ts`: removed hand-written `DEFAULT_SECURITY_PREFERENCES`, timeout allowlist logic, and mutex implementation — now backed directly by verbatim `securitySettings.ts` and `wholeTransactionProtectionGate.ts`.
  - `src/state/security/sessionSecurity.ts`: delegates `requiresExistingAppPassphrase`, `protectedSignerVerificationIdentity`, and `setBiometricAppUnlockEnabled` directly to verbatim `verifyExistingAppPassphrase.ts` and `createSecuritySettings`.
  - `src/state/security/credentialStore.ts`: delegates enable-path verification and protected signer enumeration to verbatim `authorizeSensitiveSetting.ts` and `systemAuth.ts` (`reviewedSignerEnrollments` / `getSystemAuthStatus`), keeping `credentialLifecycle.ts` invariants (I1–I5) and Round 6 fixes intact.
  - `src/state/wallet.ts`: exposes `authorizeAccountProtectionAsync` (verbatim `authorizeAccountProtection.ts`), `eligibleRecoverySigners` (verbatim `recoverySigners`), and uses verbatim `signerInventory` in `changeProtection`.
  - `src/screens/SettingsScreen.tsx`: drives biometric disable confirmation flow with verbatim `systemAuthDisableFlow.ts`.
- **All 8 Official `ref-mobile` Batch 1 Test Suites Migrated** into `src/core/ref/__tests__/application-security/` (**119/119 upstream tests passed** via extended `jestShim.ts`).
- **Machine-Enforced Anti-Rewrite Gates (`scripts/check_parity_ledger.py`, `AGENTS.md`, `docs/REPLICATION_STANDARD.md`)**:
  - Enforces `blobSha === refBlobSha` for pure-TS `VERBATIM` entries (or requires >=40-char `rewriteJustification`), reports `REWRITE_EXCEPTIONS=0`, and rejects any `VERBATIM` file not statically reachable from non-test runtime code (`DEAD COPY`).
- **L5 Device Status**: All 13 non-`N/A` Batch 1 entries remain honestly `PENDING_HARDWARE` pending same-commit APK + physical Android verification.

## Round 8 Remediation (All 5 Binding Expert Conditions, Unified Settings Owner, Honest Gate)

- **Condition 1 (Account Provisioning)**: Preserved full Rust atomic provisioning transactions (`begin_mnemonic_wallet_draft`, `save_mnemonic_wallet_draft`, `import_secret_wallet`, `import_mnemonic_wallet`, `attach_wallet_secret`, `attach_wallet_mnemonic` — explicitly noting `app_protection::authorize_provision` is validation only). Removed dead `authorizeAccountProtectionAsync` wrapper; recorded `authorizeAccountProtection.ts` honestly as `PORTED`.
- **Condition 2 (Strict Content Fingerprint + Monotonic Context + Wallet Type)**: `src/state/security/nshSecurityPorts.ts` binds non-secret Rust `systemAuthSlotId` together with `(network, name, address)` in `envelopeJson` and with monotonic `scopeEpoch` + `authGeneration` in `envelopeRevision`. Unknown `walletType` fails closed (only `"mnemonic"` and `"secret"` accepted; never defaulted). `findByEnvelopeAndKey` strictly requires `&&` match on both `envelopeJson` and `publicKey`. `wallet.ts` rotation precheck compares signer identity/slot (`envelopeJson`) without aborting when a concurrent global biometric disable bumps `authGeneration` (handled safely by `renewalLease`).
- **Condition 3 (Live Verbatim Recovery Reveal & Durable Revocation)**: Wired `src/screens/AccountDetailsScreen.tsx` to verbatim `recoverySigners` and `revealRecoveryMaterial` via `canRevealRecoveryMaterial` + `revealWalletBackupVerified` with `AbortController` and context guards. Preserved Rust atomic vault rotation (`reprotect_wallet_passcode`) and `credentialLifecycle.ts` durable revocation queue (physical key presence never implies authorization eligibility). Removed dead `eligibleRecoverySigners` and `getSystemAuthStatus` wrappers.
- **Condition 4 (Honest Mutual Exclusion — Zero Fake Signer)**: Removed fake `"nsh-device-gate"` signer and fake `signMessageWithSystemAuth` proxy from `src/core/securityPolicy.ts`. Replaced with honest `createProtectionMutex()` covering rotation, registration, and in-flight biometric prompts/signing through native settlement, paired with synchronous `credentialStore.assertAuthorized()` and Rust `protection_gate`. Recorded `wholeTransactionProtectionGate.ts` honestly as `ADAPTED`.
- **Condition 5 (Single Authoritative Ordinary Security Preferences Owner)**: Unified both `autoLockTimeoutSec` and `biometricAppUnlockEnabled` under one authoritative `createSecuritySettings` instance in `src/state/security/sessionSecurity.ts` (eliminating the Round 7 P1 where toggling biometric unlock overwrote `0s` back to `30s`). `applyScreenProtection` remains a no-op so ordinary preferences never touch `FLAG_SECURE` or `credentialLifecycle`. `SettingsScreen.tsx` catches and displays timeout update rejections (`security-setting-busy`, `security-preferences-save-failed`).
- **Verbatim Pure-TS Style Restored**: Copied `src/features/security/NewPassphraseGuidance/styles.ts` byte-for-byte (`5ac0c94a54cff77a58503dc683388993968bd3ea`) with 1-line type-only `src/core/ref/ui/theme.ts` shim and applied `createStyles(appTheme())` directly in `src/ui/AppPassphraseFields.tsx`. Upgraded ledger entry from wrong `RN_HOST_ONLY` to `VERIFIED` / `VERBATIM`.
- **Upgraded Parity Gate (`scripts/check_parity_ledger.py`)**: Strict `App.tsx` single-root value-only reachability (excludes `import type` / `export type`), symbol-level live caller check (rejects dead wrappers), reverse pure-TS check rejecting misclassified `RN_HOST_ONLY` entries, and honest `REWRITE_EXCEPTIONS=4` reporting (`VERIFIED=15 RN_HOST_ONLY=4 DIFF_FOUND=0 BLOCKED=0 UNAUDITED=0 STALE=0 REWRITE_EXCEPTIONS=4`).
- **New Formal Tests**: Added `src/core/securityPreferencesParity.test.ts` (5/5 PASS covering 0/30/300s in both orders, concurrent in-flight biometric prompt rejection, light/dark verbatim styles, unknown `walletType` / AND-match / `envelopeRevision`, and live `revealWalletBackupVerified` abort/context guards).
- **L5 Device Status**: All 14 non-`N/A` Batch 1 entries remain honestly `PENDING_HARDWARE` pending same-commit APK + physical Android verification.

## Round 9 Remediation (Overlapping Biometric Auth Mutex + Consumer Output-Dependence Binding)

- **Product P1 Closed (`authentication-in-progress`)**: Restored overlapping biometric authentication exclusion in `src/core/securityPolicy.ts` (`createProtectionMutex().runBiometricSign` rejects any second concurrent call while `authCount > 0` with `authentication-in-progress`, holding lease until native work settles or rejects). Added `authentication-in-progress` localization mapping in `src/state/security/sessionSecurity.ts`. Zero Rust edits, zero fake signer.
- **Direct Consumer Output-Dependence Wiring**:
  - `src/ui/AppPassphraseFields.tsx`: exported `resolvePassphraseGuidanceStyles(theme)` returning verbatim `createStyles(theme)` directly on every render, verified by deep-equality output-dependence test on light/dark themes.
  - `src/screens/SettingsScreen.tsx`: bound `disableFlow()` (from verbatim `systemAuthDisableFlow.ts`) directly to the disable confirmation sheet open state, busy lock, error display (`bioTxSheetErr`), and close/retry transitions, verified via `src/ui/__fixtures__/SecuritySettingsDisableFixture.tsx`.
- **Gate Honesty (`scripts/check_parity_ledger.py`)**: Documented explicitly that static regex reachability cannot prove called-but-ignored return values. Required every pure-TS `VERBATIM` entry to bind at least one `l2_tests.refs` entry with `kind: "consumer-output-dependence"` outside `src/core/ref/__tests__/` exercising a real NSH consumer (no fake new static counter metric).
- **New Formal Regressions**:
  - `src/core/securityParity.test.ts`: extended `createProtectionMutex` 3x3 matrix (including overlapping `runBiometricSign` rejection and rejected-work unwind) + added `Batch1 R9: concurrent withBiometricUnlockKey rejects overlapping biometric prompt until first settles` (16/16).
  - `src/core/securityPreferencesParity.test.ts`: consumer output-dependence tests for `resolvePassphraseGuidanceStyles`, `createAppPassphraseFields.ready()`, and `SecuritySettingsPage` disable sheet (8/8).
- **L5 Device Status**: All 14 non-`N/A` Batch 1 entries remain honestly `PENDING_HARDWARE` (5 `N/A`) pending same-commit APK + physical Android verification.
