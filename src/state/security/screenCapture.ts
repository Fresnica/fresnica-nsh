import { computed, signal } from "nsh";
import { getPrivacyShieldCapabilities, setScreenCaptureProtected } from "nsh-privacy-shield";
import { securityCodeError } from "../../core/securityPolicy";
import { t } from "../../i18n";

export type ScreenCaptureWindowState = "protected" | "unprotected" | "unknown";

export interface ScreenCaptureControllerDeps {
  readonly getDeveloperMode: () => boolean;
  readonly savePrefsStrict: () => Promise<void>;
  readonly setErrorBanner: (msg: string | null) => void;
}

export function createScreenCaptureController(deps: ScreenCaptureControllerDeps) {
  let _screenCaptureOverride: ((enabled: boolean) => boolean) | null = null;
  let _privacyCapsOverride: ReturnType<typeof getPrivacyShieldCapabilities> | null = null;

  const screenCaptureProtectionEnabled = signal<boolean>(true);
  const screenCaptureWindowState = signal<ScreenCaptureWindowState>("unknown");
  const screenCaptureProtectionApplied = computed<boolean>(
    () => screenCaptureWindowState() === "protected",
  );
  const privacyShieldCaps = signal(getPrivacyShieldCapabilities());

  function readCapabilities() {
    return _privacyCapsOverride ?? getPrivacyShieldCapabilities();
  }

  function applyNative(enabled: boolean): boolean {
    if (_screenCaptureOverride) return _screenCaptureOverride(enabled) === true;
    return setScreenCaptureProtected(enabled) === true;
  }

  function syncScreenCaptureWindowState(
    required = !deps.getDeveloperMode() || screenCaptureProtectionEnabled(),
  ): boolean {
    const caps = readCapabilities();
    privacyShieldCaps.set(caps);
    if (!caps.screenCaptureSupported) {
      screenCaptureWindowState.set("unknown");
      return false;
    }
    const confirmed = applyNative(required);
    if (confirmed) {
      screenCaptureWindowState.set(required ? "protected" : "unprotected");
      return true;
    }
    // Never retain stale "protected" or guess window flags after any unconfirmed response.
    screenCaptureWindowState.set("unknown");
    return false;
  }

  async function setScreenCaptureProtection(enabled: boolean): Promise<void> {
    if (!enabled && !deps.getDeveloperMode()) {
      deps.setErrorBanner(t("wallet.errCaptureDevMode"));
      throw securityCodeError("developer-mode-required");
    }
    const caps = readCapabilities();
    privacyShieldCaps.set(caps);
    const prevDesired = screenCaptureProtectionEnabled();
    const prevRequired = !deps.getDeveloperMode() || prevDesired;
    const required = enabled || !deps.getDeveloperMode();
    if (caps.screenCaptureSupported && !syncScreenCaptureWindowState(required)) {
      throw securityCodeError("screen-capture-protection-failed");
    }
    if (!enabled && !deps.getDeveloperMode()) {
      if (caps.screenCaptureSupported) syncScreenCaptureWindowState(true);
      throw securityCodeError("developer-mode-required");
    }
    screenCaptureProtectionEnabled.set(enabled);
    try {
      await deps.savePrefsStrict();
    } catch (err) {
      screenCaptureProtectionEnabled.set(prevDesired);
      if (caps.screenCaptureSupported) {
        // Never guess "protected" or "required" on rollback failure: syncScreenCaptureWindowState marks "unknown".
        syncScreenCaptureWindowState(prevRequired);
      }
      throw err;
    }
  }

  function setScreenCaptureNativeAdapterForTest(
    fn: ((enabled: boolean) => boolean) | null,
    caps?: ReturnType<typeof getPrivacyShieldCapabilities> | null,
  ): void {
    _screenCaptureOverride = fn;
    if (caps !== undefined) {
      _privacyCapsOverride = caps;
      privacyShieldCaps.set(readCapabilities());
    }
  }

  return {
    screenCaptureProtectionEnabled,
    screenCaptureWindowState,
    screenCaptureProtectionApplied,
    privacyShieldCaps,
    readCapabilities,
    syncScreenCaptureWindowState,
    setScreenCaptureProtection,
    setScreenCaptureNativeAdapterForTest,
  };
}
