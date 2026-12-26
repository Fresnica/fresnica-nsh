import { signal } from "nsh";
import type { FresnicaBridge } from "fresnica/native";
import type { LocalAuth } from "nsh-biometrics";
import { isAllowedAutoLockTimeoutSec, securityCodeError } from "../../core/securityPolicy";
import {
  completeVerifiedSessionUnlock,
  createSessionLockState,
  markSessionLocked,
  recordSessionBackground,
  resumeSession,
  type SessionLockState,
} from "../../core/sessionLockState";
import { t } from "../../i18n";
import type { NetworkId, WalletSummary } from "../../types";

export type SessionLocalAuthLike = Pick<
  LocalAuth,
  "isDeviceSupported" | "canCheckBiometrics" | "authenticate" | "stopAuthentication"
>;

export function protectionErrorText(error: unknown): string {
  const message = String(error);
  if (message.includes("app-passphrase-numeric-only")) return t("passphrase.policy.numeric-only");
  if (message.includes("app-passphrase-predictable")) return t("passphrase.policy.predictable");
  if (message.includes("app-passphrase-short-risk-required")) return t("passphrase.policy.shortRisk");
  if (
    message.includes("app-passphrase-confirmation-mismatch") ||
    message.includes("passphrase-confirmation-invalid")
  ) {
    return t("accounts.add.import.passphraseMismatch");
  }
  if (message.includes("invalid-passcode")) return t("accounts.add.import.invalidPassphrase");
  if (message.includes("developer-mode-required")) return t("wallet.errCaptureDevMode");
  if (
    message.includes("screen-capture-protection-failed") ||
    message.includes("system-auth-revoke-failed") ||
    message.includes("security-setting-busy") ||
    message.includes("security-setting-retired") ||
    message.includes("authorization-context-changed") ||
    message.includes("protected-signer-required")
  ) {
    return t("security.settings.error");
  }
  if (
    message.includes("session-auth-unavailable") ||
    message.includes("session-auth-cancelled") ||
    message.includes("security-preferences-save-failed")
  ) {
    return t("security.settings.preferenceError");
  }
  if (message.includes("protection-rotation-recovery-required")) {
    return t("security.appPassphraseRecoveryRequired");
  }
  if (message.includes("protection-")) return t("recovery.changeError");
  return error instanceof Error ? error.message : String(error);
}

export interface SessionSecurityControllerDeps {
  readonly getBridge: () => FresnicaBridge;
  readonly getOpenBridge: () => FresnicaBridge | null;
  readonly getLocalAuth: () => SessionLocalAuthLike;
  readonly getWallets: () => readonly WalletSummary[];
  readonly getNetwork: () => NetworkId;
  readonly getSelectedWallet: () => WalletSummary | null;
  readonly getLifecycle: () => string;
  readonly savePrefsStrict: () => Promise<void>;
  readonly setErrorBanner: (msg: string | null) => void;
  readonly logEvent: (category: string, message: string, level?: "info" | "warn" | "error") => void;
  readonly onBeforeLock: () => void;
  readonly onUnlocked: () => void;
  readonly onLockStateChanged: () => void;
  readonly onAppBackground: () => void;
  readonly onBeforeResume: () => void;
}

export function createSessionSecurityController(deps: SessionSecurityControllerDeps) {
  const appLockEnabled = signal<boolean>(false);
  const biometricAppUnlockEnabled = signal<boolean>(true);
  const autoLockTimeoutSec = signal<number>(30);
  const appLocked = signal<boolean>(false);
  const sessionLocked = appLocked;

  let lockState: SessionLockState = { status: "unlocked" };
  let bioUnlockSettingBusy = false;

  function currentLockPolicy() {
    return {
      enabled: appLockEnabled() && deps.getWallets().some((w) => w.protected),
      backgroundTimeoutMs: Math.max(0, autoLockTimeoutSec()) * 1000,
    };
  }

  function syncLockState(next: SessionLockState): void {
    lockState = next;
    const locked = next.status === "locked";
    if (appLocked() !== locked) {
      if (locked) {
        deps.onBeforeLock();
      }
      appLocked.set(locked);
      const bridge = deps.getOpenBridge();
      if (bridge) {
        try {
          if (locked) {
            bridge.setAppLockEnabled(true);
            bridge.lockSession();
          } else {
            bridge.unlockSessionWithBiometrics();
          }
        } catch {
          // Ignore if bridge not yet opened during early boot
        }
      }
      if (!locked) deps.onUnlocked();
      deps.onLockStateChanged();
    }
  }

  function initLockStateForBoot(): void {
    syncLockState(createSessionLockState(currentLockPolicy()));
  }

  function requiresExistingAppPassphrase(): boolean {
    return deps.getWallets().some((w) => w.protected);
  }

  function protectedSignerVerificationIdentity(): string {
    return deps
      .getWallets()
      .filter((w) => w.protected)
      .map((w) => `${w.name}:${w.address}`)
      .sort()
      .join("|");
  }

  function canLockSession(): boolean {
    return appLockEnabled() && requiresExistingAppPassphrase();
  }

  function recordAppBackground(atMs: number = Date.now()): void {
    deps.onAppBackground();
    syncLockState(recordSessionBackground(lockState, atMs));
  }

  function resumeAppFromBackground(atMs: number = Date.now()): void {
    deps.onBeforeResume();
    if (lockState.status === "locked" || lockState.backgroundedAt === undefined) return;
    const prevStatus = lockState.status;
    const next = resumeSession(lockState, currentLockPolicy(), atMs);
    syncLockState(next);
    if (prevStatus === "unlocked" && next.status === "locked") {
      deps.logEvent("security", `App auto-locked after ${autoLockTimeoutSec()}s in background`);
    }
  }

  /** Pure helper delegating to official `ref-mobile` `sessionLockState` reducer. */
  function shouldAutoLockOnResume(backgroundedAtMs: number | null, nowMs: number = Date.now()): boolean {
    if (backgroundedAtMs === null) return false;
    const started = recordSessionBackground({ status: "unlocked" }, backgroundedAtMs);
    return resumeSession(started, currentLockPolicy(), nowMs).status === "locked";
  }

  async function setAppLockEnabled(next: boolean): Promise<void> {
    const prev = appLockEnabled();
    appLockEnabled.set(next);
    try {
      await deps.savePrefsStrict();
    } catch (err) {
      appLockEnabled.set(prev);
      throw err;
    }
    try {
      deps.getBridge().setAppLockEnabled(next);
    } catch (err) {
      appLockEnabled.set(prev);
      try {
        await deps.savePrefsStrict();
      } catch {
        // Best-effort prefs rollback
      }
      throw err;
    }
    if (!next) syncLockState(completeVerifiedSessionUnlock());
    deps.logEvent("security", `App Lock -> ${next}`);
  }

  async function setAutoLockTimeoutSec(seconds: number): Promise<void> {
    if (!isAllowedAutoLockTimeoutSec(seconds)) {
      throw securityCodeError("invalid-security-preferences");
    }
    const prev = autoLockTimeoutSec();
    autoLockTimeoutSec.set(seconds);
    try {
      await deps.savePrefsStrict();
    } catch (err) {
      autoLockTimeoutSec.set(prev);
      throw err;
    }
  }

  async function setBiometricAppUnlockEnabled(next: boolean): Promise<void> {
    if (bioUnlockSettingBusy) throw securityCodeError("security-setting-busy");
    if (appLocked() || deps.getLifecycle() !== "active") {
      throw securityCodeError("security-setting-retired");
    }
    bioUnlockSettingBusy = true;
    const prev = biometricAppUnlockEnabled();
    try {
      if (next && !prev) {
        if (!(await deps.getLocalAuth().canCheckBiometrics())) {
          throw securityCodeError("session-auth-unavailable");
        }
        const ok = await deps.getLocalAuth().authenticate({
          localizedReason: t("security.settings.biometric"),
          options: {
            biometricOnly: true,
            biometricStrength: "strong",
            cancelTitle: t("common.cancel"),
            negativeButton: t("common.cancel"),
          },
        });
        if (!ok) {
          throw securityCodeError("session-auth-cancelled");
        }
        if (appLocked() || deps.getLifecycle() !== "active") {
          throw securityCodeError("security-setting-retired");
        }
      }
      biometricAppUnlockEnabled.set(next);
      try {
        await deps.savePrefsStrict();
      } catch (err) {
        biometricAppUnlockEnabled.set(prev);
        throw err;
      }
    } finally {
      bioUnlockSettingBusy = false;
    }
  }

  function lockAppNow(): void {
    if (deps.getWallets().some((w) => w.protected)) {
      syncLockState(markSessionLocked("manual"));
      deps.logEvent("security", "App locked manually");
    } else {
      deps.setErrorBanner(t("wallet.errLockNoWallet"));
    }
  }

  function unlockAppWithPasscode(passcode: string): boolean {
    try {
      if (
        deps
          .getBridge()
          .unlockSessionWithPasscode(deps.getNetwork(), deps.getSelectedWallet()?.name ?? "", passcode)
      ) {
        syncLockState(completeVerifiedSessionUnlock());
        deps.logEvent("security", "Unlocked app with unified passphrase");
        return true;
      }
    } catch {
      // Keep locked
    }
    deps.logEvent("security", "App unlock failed (invalid passphrase)", "warn");
    return false;
  }

  function unlockAppWithLegacyPasscodes(entries: readonly (readonly [string, string])[]): boolean {
    try {
      if (deps.getBridge().unlockSessionWithLegacyPasscodes(JSON.stringify(entries))) {
        syncLockState(completeVerifiedSessionUnlock());
        return true;
      }
    } catch {
      // Keep locked
    }
    return false;
  }

  function stopSessionBiometrics(): void {
    void deps.getLocalAuth().stopAuthentication().catch(() => undefined);
  }

  async function unlockAppWithBiometrics(
    isCurrent: () => boolean,
  ): Promise<"unlocked" | "unavailable" | "dismissed"> {
    if (!isCurrent()) return "dismissed";
    if (!biometricAppUnlockEnabled() || !(await deps.getLocalAuth().canCheckBiometrics())) {
      return "unavailable";
    }
    if (!isCurrent() || deps.getLifecycle() !== "active") return "dismissed";
    const ok = await deps.getLocalAuth().authenticate({
      localizedReason: t("wallet.bioUnlock"),
      options: {
        biometricOnly: true,
        biometricStrength: "strong",
        cancelTitle: t("common.cancel"),
        negativeButton: t("common.cancel"),
      },
    });
    if (!ok || !isCurrent()) return "dismissed";
    syncLockState(completeVerifiedSessionUnlock());
    deps.logEvent("security", "Unlocked app via system biometrics");
    return "unlocked";
  }

  return {
    appLockEnabled,
    biometricAppUnlockEnabled,
    autoLockTimeoutSec,
    appLocked,
    sessionLocked,
    initLockStateForBoot,
    requiresExistingAppPassphrase,
    protectedSignerVerificationIdentity,
    canLockSession,
    recordAppBackground,
    resumeAppFromBackground,
    shouldAutoLockOnResume,
    setAppLockEnabled,
    setAutoLockTimeoutSec,
    setBiometricAppUnlockEnabled,
    lockAppNow,
    unlockAppWithPasscode,
    unlockAppWithLegacyPasscodes,
    unlockAppWithBiometrics,
    stopSessionBiometrics,
  };
}
