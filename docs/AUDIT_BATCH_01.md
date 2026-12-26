# Batch 1 External Audit Package (`capabilities/application-security` + `features/security`)

- **Branch**: `feat/trusted-webview-and-parity-gates`
- **Reference baseline (READ-ONLY)**: `/opt/fresnica/ref-mobile` @ `de7dbc40545c5faafd1b5adaba3521ac5230eb35` (649 non-test `.ts`/`.tsx` files under `src/`)
- **Ledger status**: `19 / 649` audited (`VERIFIED=14`, `RN_HOST_ONLY=5`, `DIFF_FOUND=0`, `BLOCKED=0`, `UNAUDITED=630`, `STALE=0`)
- **Review round**: Round 3 (closing both P1s and P2s from `/opt/fresnica/review/Fresnica-NSH-Batch-1-de9c583.md`)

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

## 2. Round 3 Unified Protocol Fixes (Closing All Items in `Fresnica-NSH-Batch-1-de9c583.md`)

### P1-1 — Unified 3-State Window Confirmation + Generation-Cancelled Android `FLAG_SECURE`
1. **Stale/timed-out callback cancellation (`PrivacyShieldHelper.java` + rebuilt deterministic `nsh-privacy-shield.aar`)**:
   - Synchronized `FLAG_LOCK` + monotonic `flagGeneration` + per-op `AtomicBoolean cancelled`.
   - When `latch.await(...)` times out or fails, the caller acquires `FLAG_LOCK`, sets `cancelled=true`, and advances `flagGeneration`. Any late queued UI-thread `Runnable` checks `cancelled || flagGeneration != opGeneration` under `FLAG_LOCK` and exits without mutating `Window`.
   - Proven by packaged AAR Java test `ext/nsh-privacy-shield/android/test_flag_secure.py` (**8/8 cases**, explicitly testing timed-out delayed `clear` and superseded generation).
2. **3-state window model (`"protected" | "unprotected" | "unknown"`) in `wallet.ts` + `SettingsScreen.tsx`**:
   - Replaced boolean guesses with `screenCaptureWindowState: "protected" | "unprotected" | "unknown"` and `screenCaptureProtectionApplied = computed(() => screenCaptureWindowState() === "protected")`.
   - Single helper `syncScreenCaptureWindowState(required)` transitions to `"unknown"` on ANY unconfirmed native result (enable, disable, or rollback) — never retains stale `true` and never guesses `true`/`required` after double failure.
   - `SecuritySettingsPage` calls `syncScreenCaptureWindowState()` on `lifecycle() === "active"` so a recreated Activity window must re-confirm `FLAG_SECURE`, and displays `t("security.settings.error")` when state is `"unknown"`.
   - Proven by `securityParity.test.ts` test #10 (explicitly testing unconfirmed disable, `setDeveloperMode(false)` double-fault rollback, and `setScreenCaptureProtection(true)` double-fault rollback).

### P1-2 — Unified Write-Ahead Durable Credential Lifecycle Protocol
1. **Single-wallet & detach/delete write-ahead durability (`wallet.ts`)**:
   - `revokeWalletBiometrics`, `detachWalletSigner`, and `removeSelectedWallet` all persist `pendingBiometricRevocations` via strict `writePrefsStrict()`/`savePrefsStrict()` **BEFORE** deleting SecureStorage keys or mutating Rust wallet state (rolling back if Rust rejects detach/remove).
   - Under double failure (delete fails AND post-delete prefs save fails), the write-ahead pending target is already durably stored in `bridge.getAppPrefs()`.
2. **Reconciliation strictness (`reconcilePendingBiometricRevocations`)**:
   - Never swallows final `savePrefsStrict()` failure and never returns `[]` if disk prefs still hold pending targets; restores in-memory signal to disk truth and throws `"security-preferences-save-failed"`.
3. **Enrollment write-ahead + compensating cleanup (`enrollTargetsDurable`)**:
   - Writes tentative wallet names to `pendingBiometricRevocations` via `savePrefsStrict()` BEFORE writing SecureStorage keys; if writing keys or final atomic commit (`enabled=true, pending-=enrolled`) fails, rolls back signals and runs immediate compensating `deleteAndVerifyTargetKeys` (leaving any undeletable key durably in `pendingBiometricRevocations` for restart reconciliation).
   - Proven by `securityParity.test.ts` test #11 (testing enrollment commit-failure compensation, single-wallet write-ahead rejection, single-wallet double-fault durable `getAppPrefs()`, and reconciliation commit-failure rejection).

### P2 — Localized Security Error Codes & `setAppLockEnabled` Strict Persistence
1. `protectionErrorText` (`wallet.ts`) maps `session-auth-unavailable`, `session-auth-cancelled`, `screen-capture-protection-failed`, `system-auth-revoke-failed`, `security-preferences-save-failed`, `developer-mode-required`, `security-setting-busy`, `security-setting-retired`, `authorization-context-changed`, and `protected-signer-required` to localized `en`/`zh`/`zh-TW` keys (0 raw machine codes rendered in UI).
2. `setAppLockEnabled` persists via `savePrefsStrict()` and rolls back both signal and Rust `lock_gate` on failure; `SettingsScreen` surfaces errors into `secErr`.
3. Proven by `securityParity.test.ts` test #12.

---

## 3. L5 Device / Hardware Status (Honest)
All 13 non-`N/A` Batch 1 entries remain explicitly `l5_device: "PENDING_HARDWARE"` pending a same-commit Android APK build + real Android window/screenshot/recreation + physical Class-3 biometric device pass.
