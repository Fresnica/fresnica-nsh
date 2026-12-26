import {
  DEFAULT_SECURITY_PREFERENCES,
  validateSecurityPreferences,
} from "./ref/capabilities/application-security/securitySettings";

export { DEFAULT_SECURITY_PREFERENCES, validateSecurityPreferences };

export const ALLOWED_AUTO_LOCK_TIMEOUT_SEC = [0, 30, 60, 300] as const;
export type AllowedAutoLockTimeoutSec = (typeof ALLOWED_AUTO_LOCK_TIMEOUT_SEC)[number];

/** Returns true when `seconds` is a valid ref-mobile auto-lock timeout (`0 | 30 | 60 | 300`). */
export function isAllowedAutoLockTimeoutSec(seconds: number): boolean {
  try {
    validateSecurityPreferences({
      ...DEFAULT_SECURITY_PREFERENCES,
      backgroundTimeoutMs: seconds * 1000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats revealed recovery material for clipboard/export.
 * Preserves secret key or mnemonic plus optional passphrase, index, and language.
 */
export function recoveryExportText(material: {
  kind: "secret" | "mnemonic";
  secret?: string;
  mnemonic?: string;
  mnemonicPassphrase?: string;
  index?: number;
  language?: string;
}): string {
  if (material.kind === "secret") {
    return material.secret ?? "";
  }
  return [
    material.mnemonic ?? "",
    material.mnemonicPassphrase ? `Mnemonic passphrase: ${material.mnemonicPassphrase}` : "",
    material.index !== undefined ? `Derivation index: ${material.index}` : "",
    material.language ? `Language: ${material.language}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Honest NSH mutual-exclusion gate covering vault rotation (`runExclusive`),
 * credential registration (`runRegister`), and in-flight biometric prompts/signing
 * (`runBiometricSign`) through full native operation settlement.
 * Paired with synchronous credentialStore.assertAuthorized() and Rust protection_gate.
 */
export function createProtectionMutex() {
  let exclusiveActive = false;
  let activeCount = 0;
  let authCount = 0;

  return {
    isBusy: () => exclusiveActive || activeCount > 0,
    isAuthenticating: () => authCount > 0,
    async runExclusive<T>(work: () => Promise<T>): Promise<T> {
      if (exclusiveActive || activeCount > 0) {
        throw securityCodeError("protection-busy");
      }
      exclusiveActive = true;
      activeCount += 1;
      try {
        return await work();
      } finally {
        activeCount -= 1;
        exclusiveActive = false;
      }
    },
    async runRegister<T>(work: () => Promise<T>): Promise<T> {
      if (exclusiveActive || activeCount > 0) {
        throw securityCodeError("protection-busy");
      }
      exclusiveActive = true;
      activeCount += 1;
      try {
        return await work();
      } finally {
        activeCount -= 1;
        exclusiveActive = false;
      }
    },
    async runBiometricSign<T>(work: () => Promise<T>): Promise<T> {
      if (exclusiveActive) {
        throw securityCodeError("protection-busy");
      }
      if (authCount > 0) {
        throw securityCodeError("authentication-in-progress");
      }
      activeCount += 1;
      authCount += 1;
      try {
        return await work();
      } finally {
        authCount -= 1;
        activeCount -= 1;
      }
    },
  };
}

export function securityCodeError(code: string): Error & { readonly code: string } {
  return Object.assign(new Error(code), { code });
}
