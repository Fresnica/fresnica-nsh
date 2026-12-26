# Batch 1 External Audit Package (`capabilities/application-security` + `features/security`)

- **Branch**: `feat/trusted-webview-and-parity-gates`
- **Reference baseline (READ-ONLY)**: `/opt/fresnica/ref-mobile` @ `de7dbc40545c5faafd1b5adaba3521ac5230eb35` (649 non-test `.ts`/`.tsx` files under `src/`)
- **Ledger status**: `19 / 649` audited (`VERIFIED=14`, `RN_HOST_ONLY=5`, `DIFF_FOUND=0`, `BLOCKED=0`, `UNAUDITED=630`, `STALE=0`)
- **Review round**: Round 2 (rectifying all 5 findings from `/opt/fresnica/review/Fresnica-NSH-Batch-1-12224ed.md`)

> This package covers ONLY Batch 1 (19 files). The remaining 630 files stay explicitly `UNAUDITED` in `docs/PARITY_LEDGER.json`. Batch 2 is NOT started until Batch 1 passes independent review.

---

## 1. Clean-Clone Offline Verification Commands (Zero Untracked Cache Dependency)

From a **clean git clone** of this commit (with the project toolchain `scripts/env-0.10.sh` and `CARGO_NET_OFFLINE=true`):

```bash
source scripts/env-0.10.sh
# 1. Seed NSH's generated workspace Cargo.lock deterministically from git-tracked scripts/nsh-workspace.Cargo.lock
bash scripts/bootstrap-offline-locks.sh

# 2. Hard-gated ledger & i18n checks
python3 scripts/check_parity_ledger.py --module capabilities/application-security,features/security --strict
python3 scripts/check_parity_ledger.py
python3 scripts/check_i18n.py

# 3. Packaged Android AAR window FLAG_SECURE & clipboard verification (Java, no device required)
python3 ext/nsh-privacy-shield/android/test_flag_secure.py
python3 ext/nsh-privacy-shield/android/test_clipboard.py

# 4. Offline typecheck + Batch 1 Rust & TS/UI tests
CARGO_NET_OFFLINE=true nsh check .
CARGO_NET_OFFLINE=true cargo test --manifest-path ext/fresnica-native/Cargo.toml verify_app_passphrase_never_unlocks_session_and_reveal_includes_mnemonic_passphrase
CARGO_NET_OFFLINE=true cargo test --manifest-path ext/nsh-privacy-shield/Cargo.toml
CARGO_NET_OFFLINE=true nsh test src/core/securityParity.test.ts
CARGO_NET_OFFLINE=true nsh test src/ui/TransactionAuthorization.test.ts
CARGO_NET_OFFLINE=true nsh test App.test.tsx

# 5. Full workspace suite (requires loopback sockets for local HTTP/SSE mock tests in fresnica-native)
nsh test .
```

---

## 2. Rectification of All 5 Review Findings (`Fresnica-NSH-Batch-1-12224ed.md`)

| Finding | Original Rejection Reason | Rectification Implemented & Verified |
|---|---|---|
| **1 (P1)** `FLAG_SECURE` unconfirmed / false "protected" | `PrivacyShieldHelper.setScreenCaptureProtected` posted async `void` to UI thread; `android.rs` echoed `Ok(enabled)`; `wallet.ts` ignored return value & forced `true` on rollback; `savePrefs()` swallowed errors. | `PrivacyShieldHelper.setScreenCaptureProtected` now returns `boolean`, synchronously waits on UI thread (`CountDownLatch`), reads back `w.getAttributes().flags & FLAG_SECURE`, and returns `true` ONLY when actual window flag matches `enabled` (rebuilt deterministic `nsh-privacy-shield.aar`, proven by `test_flag_secure.py` 6/6). `android.rs` returns `Err("screen-capture-protection-unconfirmed")` if `false`. `wallet.ts` separates desired `screenCaptureProtectionEnabled` from OS-confirmed `screenCaptureProtectionApplied`, uses non-swallowing `savePrefsStrict()`, rolls back on persistence failure without claiming protected, and `SettingsScreen` renders `screenCaptureProtectionApplied()`. Proven by `securityParity.test.ts` test #7. |
| **2 (P1)** Swallowed biometric revocation failure | `revokeWalletBiometricsUnlocked` swallowed every `store.delete` error with `.catch(() => {})`, logged "Revoked", and set `biometricTxSigningEnabled(false)` even if keys stayed in SecureStorage; `savePrefs` swallowed errors. | Removed all silent delete catches. `revokeWalletBiometricsUnlocked` checks `containsKey`, deletes, re-reads `containsKey`, and throws `"system-auth-revoke-failed"` if any key remains or throws. `setBiometricTxSigningEnabled(false, pass)` separates (a) feature-off + persisted `pendingBiometricRevocations` via `savePrefsStrict()`, (b) verified deletion per signer, and (c) clean persistence — throwing `"system-auth-revoke-failed"` with remaining targets persisted for automatic startup reconciliation (`reconcilePendingBiometricRevocations`). Proven by `securityParity.test.ts` test #8. |
| **3 (P2)** Test title vs assertion mismatch | `App.test.tsx` #18 promised biometric enrollment preservation + immediate toggle but only rotated passphrase & signed SEP-53; `securityParity.test.ts` lacked enable-success and revoke-failure tests. | Renamed `App.test.tsx` #18 to match its real UI assertions (`Security Settings rotates App Passphrase, gates Biometric Transaction Signing with passphrase, and signs SEP-53 with new passphrase`) and added real UI verification of `App passphrase changed.` banner + wrong-passphrase rejection on the Biometric Transaction Signing prompt. Added real enable-success (multi-wallet with watch-only selected), credential-invalidation detection, revoke-failure + reconciliation, and `reprotectWalletPasscode` biometric slot-rotation tests in `securityParity.test.ts` (#8 & #9). |
| **4 (P2)** Known UI/UX gaps marked `PASS` | Missing credential-invalidation re-enrollment entry, `session.passphraseChanged` feedback, `biometricNote`, `LegacyPassphraseFields` `disabled` prop during busy rotation, and `canLock` gating on Lock Now. | Implemented all five: `isBiometricTxSigningUnavailable()` + active-lifecycle `refreshBiometricEnrollments()` + clickable `security.settings.transactionBiometricsUnavailable` re-enrollment row in `SecuritySettingsPage`; `passphraseChanged` top feedback banner; `security.settings.biometricNote` subtitle; `disabled` prop added to `LegacyPassphraseFields` and passed `disabled={rotationBusy()}`; `canLockSession()` gates Lock Now row. |
| **5 (Repro)** Offline clean-clone `wasm-bindgen` conflict | Untracked `.nsh/rust/Cargo.lock` & `.nsh/rust-describe/Cargo.lock` caused offline clean clones to hit `wasm-bindgen 0.2.129/0.2.130` solver conflict. | Checked in `scripts/nsh-workspace.Cargo.lock` + `scripts/bootstrap-offline-locks.sh` to seed both generated workspace lockfiles deterministically from Git; verified on a fresh clean clone with `CARGO_NET_OFFLINE=true`. |

---

## 3. Batch 1 File-by-File Matrix (19 Files)

All 19 entries pass `python3 scripts/check_parity_ledger.py --module capabilities/application-security,features/security --strict` (dual blob SHA, strict in-slice symbol check, real test-name check, anti-template check). All non-`N/A` L5 device checks are honestly marked `PENDING_HARDWARE` because Batch 1 modifies native & TS code after historical APK `b9b71b24...` and requires a post-Batch-1 APK build + physical Class-3 biometric device pass.

| # | `ref-mobile` File | Status | Kind | L5 Device |
|---|---|---|---|---|
| 1 | `src/capabilities/application-security/authorizeAccountProtection.ts` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 2 | `src/capabilities/application-security/authorizeSensitiveSetting.ts` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 3 | `src/capabilities/application-security/newPassphrasePolicy.ts` | `VERIFIED` | `VERBATIM` | `PENDING_HARDWARE` |
| 4 | `src/capabilities/application-security/recoveryManagement.ts` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 5 | `src/capabilities/application-security/securitySettings.ts` | `VERIFIED` | `ADAPTED` | `PENDING_HARDWARE` |
| 6 | `src/capabilities/application-security/systemAuth.ts` | `VERIFIED` | `ADAPTED` | `PENDING_HARDWARE` |
| 7 | `src/capabilities/application-security/verifyExistingAppPassphrase.ts` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 8 | `src/capabilities/application-security/wholeTransactionProtectionGate.ts` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 9 | `src/features/security/NewPassphraseGuidance/NewPassphraseGuidance.tsx` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 10 | `src/features/security/NewPassphraseGuidance/styles.ts` | `RN_HOST_ONLY` | `RN_HOST_ONLY` | `N/A` |
| 11 | `src/features/security/RecoveryManagement/ChangePassphraseScreen.tsx` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 12 | `src/features/security/RecoveryManagement/RecoveryMaterialScreen.tsx` | `VERIFIED` | `ADAPTED` | `PENDING_HARDWARE` |
| 13 | `src/features/security/RecoveryManagement/styles.ts` | `RN_HOST_ONLY` | `RN_HOST_ONLY` | `N/A` |
| 14 | `src/features/security/SecuritySettingsScreen.styles.ts` | `RN_HOST_ONLY` | `RN_HOST_ONLY` | `N/A` |
| 15 | `src/features/security/SecuritySettingsScreen.tsx` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 16 | `src/features/security/SessionUnlockScreen/SessionUnlockScreen.tsx` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 17 | `src/features/security/SessionUnlockScreen/styles.ts` | `RN_HOST_ONLY` | `RN_HOST_ONLY` | `N/A` |
| 18 | `src/features/security/sessionControls.ts` | `RN_HOST_ONLY` | `RN_HOST_ONLY` | `N/A` |
| 19 | `src/features/security/systemAuthDisableFlow.ts` | `VERIFIED` | `VERBATIM` | `N/A` |

---

## 4. Explicit Remaining Architecture Notes (Transparent)

1. **Per-wallet slot receipts vs single aggregate 64-hex receipt**: NSH verifies per-wallet Rust `systemAuthSlotId` receipts in `nsh-secure-storage` and detects missing/mismatched slots across all protected wallets (`isBiometricTxSigningUnavailable()`), rather than hashing them into one aggregate 64-hex string in `app_prefs`.
2. **Synchronous passphrase signing**: Protected by Rust `protection_gate` / `review_commit_guard` / `active_submits`; async biometric signing, enrollment/revocation, reconciliation, and passphrase rotation all serialize through JS `protectionMutex`.
3. **`systemAuthDisableFlow.ts` standalone parity**: Copied verbatim and unit-tested identically to `ref-mobile` (where it is likewise standalone and imported only by its own unit test).
4. **Device & physical Class-3 biometrics (L5)**: Not yet re-packaged as a same-commit APK or tested on physical Class-3 biometric hardware; all non-`N/A` L5 items remain honestly `PENDING_HARDWARE`.
