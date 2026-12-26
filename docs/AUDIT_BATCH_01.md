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
