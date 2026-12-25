// Adapted from ref-mobile:
// - src/capabilities/application-security/securitySettings.ts (DEFAULT_SECURITY_PREFERENCES, validateSecurityPreferences)
// - src/features/security/RecoveryManagement/RecoveryMaterialScreen.tsx (recoveryExportText)
// - src/capabilities/application-security/wholeTransactionProtectionGate.ts (mutual exclusion gate)
import type { RevealedBackup } from "../types";

export const ALLOWED_AUTO_LOCK_TIMEOUT_SEC = [0, 30, 60, 300] as const;
export type AllowedAutoLockTimeoutSec = (typeof ALLOWED_AUTO_LOCK_TIMEOUT_SEC)[number];

export const DEFAULT_SECURITY_PREFERENCES = Object.freeze({
  biometricUnlock: true,
  biometricTransactionSigning: false,
  backgroundTimeoutMs: 30_000 as 0 | 30_000 | 60_000 | 300_000,
  screenCaptureProtection: true,
});

export function isAllowedAutoLockTimeoutSec(seconds: number): seconds is AllowedAutoLockTimeoutSec {
  return (ALLOWED_AUTO_LOCK_TIMEOUT_SEC as readonly number[]).includes(seconds);
}

/** Exact ref-mobile RecoveryMaterialScreen.recoveryExportText formatting. */
export function recoveryExportText(material: RevealedBackup): string {
  if (material.kind === "secret") return material.secret ?? "";
  return [
    material.mnemonic ?? "",
    material.mnemonicPassphrase ? `Mnemonic passphrase: ${material.mnemonicPassphrase}` : "",
    material.index !== undefined ? `Derivation index: ${material.index}` : "",
    material.language ? `Language: ${material.language}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Mutual exclusion gate mirroring ref-mobile createWholeTransactionProtectionGate. */
export function createProtectionMutex() {
  let rotating = false;
  let signing = 0;
  let registering = false;
  let authenticating = false;

  return {
    isBusy: () => rotating || registering || signing !== 0,
    isAuthenticating: () => authenticating,
    async runExclusive<T>(work: () => Promise<T>): Promise<T> {
      if (rotating || registering || signing !== 0 || authenticating) {
        throw new Error("protection-busy");
      }
      rotating = true;
      try {
        return await work();
      } finally {
        rotating = false;
      }
    },
    async runRegister<T>(work: () => Promise<T>): Promise<T> {
      if (rotating || registering || signing !== 0) {
        throw new Error("protection-busy");
      }
      registering = true;
      try {
        return await work();
      } finally {
        registering = false;
      }
    },
    async runBiometricSign<T>(work: () => Promise<T>): Promise<T> {
      if (authenticating) throw new Error("authentication-in-progress");
      if (rotating || registering) throw new Error("protection-busy");
      authenticating = true;
      signing += 1;
      try {
        return await work();
      } finally {
        signing -= 1;
        authenticating = false;
      }
    },
  };
}

export function securityCodeError(code: string): Error & { readonly code: string } {
  return Object.assign(new Error(code), { code });
}
