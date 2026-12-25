# Batch 1 External Audit Package (`capabilities/application-security` + `features/security`)

- **Branch**: `feat/trusted-webview-and-parity-gates`
- **Reference baseline (READ-ONLY)**: `/opt/fresnica/ref-mobile` @ `de7dbc4` (649 non-test `.ts`/`.tsx` files under `src/`)
- **Ledger status**: `19 / 649` audited (`VERIFIED=14`, `RN_HOST_ONLY=5`, `DIFF_FOUND=0`, `BLOCKED=0`, `UNAUDITED=630`, `STALE=0`)
- **Offline test suite**: `462 / 462` passed (`0 failed`)

> This batch is an **honest, machine-verified external audit package** for the first 19 files (`capabilities/application-security` 8 files + `features/security` 11 files). The remaining 630 files remain explicitly `UNAUDITED` in `docs/PARITY_LEDGER.json`.

---

## 1. One-Command External Verification

Run these commands in `/opt/fresnica/fresnica-app` after `source scripts/env-0.10.sh`:

```bash
# 1. Verify anti-laziness v2 ledger gate strictly on Batch 1 (checks blob SHA, in-slice symbols, test names, anti-template, 64-hex APK SHA)
python3 scripts/check_parity_ledger.py --module capabilities/application-security,features/security --strict

# 2. Verify global ledger integrity (649 ref files registered, 630 honestly UNAUDITED, 0 STALE)
python3 scripts/check_parity_ledger.py

# 3. Verify i18n zero hardcoded strings & 3-locale parity
python3 scripts/check_i18n.py

# 4. Run typecheck + Batch 1 Rust & TS security tests
nsh check .
cargo test --manifest-path ext/fresnica-native/Cargo.toml verify_app_passphrase_never_unlocks_session_and_reveal_includes_mnemonic_passphrase
nsh test src/core/securityParity.test.ts
nsh test src/ui/TransactionAuthorization.test.ts

# 5. Full offline suite (462 tests)
nsh test .
```

---

## 2. Anti-Laziness Infrastructure Upgrade (Schema v2)

`scripts/check_parity_ledger.py`, `AGENTS.md`, and `docs/REPLICATION_STANDARD.md` were hardened to prevent coarse/template sign-offs:

1. **Zero auto-pass**: All 649 `ref-mobile/src/**/*.{ts,tsx}` files reset to `UNAUDITED`; only line-by-line audited files advance.
2. **Dual `git hash-object` SHA pinning**: Both `refBlobSha` and every `target.blobSha` are verified against disk bytes; any edit without re-audit fails as `STALE`.
3. **In-slice symbol verification**: Every cited symbol in `targets[].symbols` must exist **inside** the exact sliced `L<start>-L<end>` range (not merely somewhere in the file).
4. **Real test reference checks**: Every `l2_tests.refs` entry must point to an existing test file containing that exact test name literal.
5. **Anti-template check**: Identical `l1_source.note` repeated across `>3` `VERIFIED` or `>5` `RN_HOST_ONLY` entries fails.
6. **Device SHA enforcement**: `l5_device: "PASS"` requires a valid 64-hex `apkSha256`.

---

## 3. Real Discrepancies Found & Fixed in Batch 1

| # | Area | Discrepancy Found vs `ref-mobile` | Fix Applied & Proof |
|---|---|---|---|
| 1 | `securitySettings.ts` / `SettingsScreen.tsx` | **P1 `FLAG_SECURE` bypass**: turning Developer Mode OFF left `screenCaptureProtectionEnabled=false` and Android `FLAG_SECURE` OFF while the switch UI displayed ON; screen capture switch was not `disabled` outside Developer Mode; `loadPrefs` skipped `{0,30,60,300}s` validation and did not restore `screenCaptureProtectionEnabled`. | `setDeveloperMode(false)` restores `screenCaptureProtectionEnabled=true` and `setScreenCaptureProtected(true)`; `setScreenCaptureProtection` throws `developer-mode-required` and rolls back to `true` on error; `loadPrefs` validates timeout and restores capture state gated by `developerMode()`; switch disabled outside Developer Mode. Tested in `securityParity.test.ts`. |
| 2 | `securitySettings.ts` | `biometricTxSigningEnabled` wrongly defaulted to `true` (opt-out) instead of `false` (opt-in); `setBiometricAppUnlockEnabled(true)` had no live biometric prompt, busy lock, or post-await active check. | Default set to `false` (`DEFAULT_SECURITY_PREFERENCES`); `setBiometricAppUnlockEnabled` checks `canCheckBiometrics`, prompts strong biometrics, enforces `bioUnlockSettingBusy` + active/unlocked re-check; `SettingsScreen` surfaces errors (ignoring cancel). |
| 3 | `authorizeSensitiveSetting.ts` | `setBiometricTxSigningEnabled` originally had no passphrase gate; first patch called `unlockSessionWithPasscode` which mutated Rust `lock_gate.unlock()`. | Added read-only Rust `FresnicaBridge::verify_app_passphrase` (under `protection_gate`, never unlocks `lock_gate`) + `protectedSignerVerificationIdentity()` TOCTOU check + `SecuritySettingsPage` sensitive passphrase `BottomSheet`. Proven in Rust `verify_app_passphrase_never_unlocks_session_and_reveal_includes_mnemonic_passphrase` and TS `securityParity.test.ts`. |
| 4 | `systemAuth.ts` | Enabling biometric tx signing only enrolled `selectedWallet()` (failing when watch-only was selected or multiple protected wallets existed) without checking/prompting biometrics; disabling did not revoke keys. | `setBiometricTxSigningEnabled(true, passcode)` checks `canCheckBiometrics`, prompts strong `sensitiveTransaction` biometrics, and enrolls all `w.protected` signers under `protectionMutex.runRegister`; `false` calls `revokeAllWalletBiometrics()`. |
| 5 | `wholeTransactionProtectionGate.ts` / `recoveryManagement.ts` | `changeProtection` was not wrapped in `protectionMutex.runExclusive`; `revokeWalletBiometrics` was unguarded; `releaseBiometricUnlockKey` released the mutex before signing/submission; same-passphrase rotation lacked TS pre-check. | Wrapped `changeProtection` in `protectionMutex.runExclusive`, `revokeWalletBiometrics`/`revokeAllWalletBiometrics` in `runRegister`, and all 10 biometric signing/submission call sites in `withBiometricUnlockKey` (`runBiometricSign` held through signing/submit). |
| 6 | `RecoveryMaterialScreen.tsx` / `bridge.rs` | `reveal_wallet_backup` omitted `protection_gate` and dropped BIP-39 `mnemonicPassphrase`; `recoveryExportText` omitted `Mnemonic passphrase: ...`; `AccountDetailsScreen` mapped all reveal errors to "incorrect passcode". | Added `protection_gate` and `mnemonicPassphrase` JSON field in `bridge.rs::reveal_wallet_backup`, matched `recoveryExportText` format verbatim, and separated wrong-passphrase vs generic `recovery.error`. |
| 7 | `systemAuthDisableFlow.ts` / `ChangePassphraseScreen.tsx` / `SessionUnlockScreen.tsx` | Missing verbatim `systemAuthDisableFlow.ts`; failed reprotect/bioTx submits kept stale passcodes in inputs; inputs stayed enabled while `rotationBusy`; `SessionUnlockScreen` did not cancel active biometric prompts on unmount/background. | Copied verbatim `src/core/ref/systemAuthDisableFlow.ts`; forwarded `disabled` through `FieldInput` and `AppPassphraseFields`; cleared passcodes on error and on non-active lifecycle transitions; wired `stopSessionBiometrics()` on `SessionUnlockScreen` cleanup/background. |

---

## 4. Batch 1 File-by-File Matrix (19 Files)

| # | `ref-mobile` File | Status | Kind | L5 Device |
|---|---|---|---|---|
| 1 | `src/capabilities/application-security/authorizeAccountProtection.ts` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 2 | `src/capabilities/application-security/authorizeSensitiveSetting.ts` | `VERIFIED` | `PORTED` | `PENDING_HARDWARE` |
| 3 | `src/capabilities/application-security/newPassphrasePolicy.ts` | `VERIFIED` | `VERBATIM` | `PASS` (`b9b71b24...`) |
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

## 5. Known Adapted Scope Caveats (Transparent Handoff Notes)

1. **Per-wallet slot receipts vs single 64-hex `reviewedSigningEnrollmentReceipt` in `app_prefs`**: NSH validates per-wallet Rust `systemAuthSlotId` receipts in `nsh-secure-storage` during both passive refresh and key release, rather than storing one aggregate 64-hex receipt in `app_prefs`.
2. **`SecuritySettingsScreen` UX details**: The `signingUnavailable` tap-to-re-enroll banner (when OS keystore entries are externally wiped while `biometricTxSigningEnabled` stays true) and `passphraseChanged` polite header text are not yet ported; signing still fails closed and falls back to passphrase.
3. **Deferred-backup signer enrollment & iOS `inactive` timing**: `setBiometricTxSigningEnabled(true)` enrolls all `w.protected` signers (including deferred-backup saved signers); iOS physical-hardware testing is still needed to confirm `lifecycle()` returns to `"active"` before `localAuth.authenticate(...)` resolves.
4. **Synchronous passphrase signing**: Protected by Rust `protection_gate` / `review_commit_guard` / `active_submits` rather than JS `protectionMutex` (which wraps all 10 async biometric signing paths, enrollment/revocation, and passphrase rotation).
5. **Post-Batch-1 APK & physical hardware L5**: Because Batch 1 modified `ext/fresnica-native/src/bridge.rs` and TS security modules after APK `b9b71b24...`, no redundant APK was rebuilt in this batch; 12 of 14 `VERIFIED` files remain honestly `PENDING_HARDWARE` until the next Android APK rebuild + physical Class-3 biometric device test.
