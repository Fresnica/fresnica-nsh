// Thin NSH facade backed directly by verbatim ref-mobile pure-TS modules:
// - src/core/ref/capabilities/application-security/securitySettings.ts
// - src/core/ref/capabilities/application-security/wholeTransactionProtectionGate.ts
// - src/features/security/RecoveryManagement/RecoveryMaterialScreen.tsx (recoveryExportText)
import type { RevealedBackup } from "../types";
import type { AccountSignerRepository } from "./ref/capabilities/account/AccountSignerRepository";
import type { FresnicaSdkPort } from "./ref/capabilities/ports/FresnicaSdkPort";
import {
  DEFAULT_SECURITY_PREFERENCES,
  validateSecurityPreferences,
} from "./ref/capabilities/application-security/securitySettings";
import { createWholeTransactionProtectionGate } from "./ref/capabilities/application-security/wholeTransactionProtectionGate";

export { DEFAULT_SECURITY_PREFERENCES, validateSecurityPreferences };

export const ALLOWED_AUTO_LOCK_TIMEOUT_SEC = [0, 30, 60, 300] as const;
export type AllowedAutoLockTimeoutSec = (typeof ALLOWED_AUTO_LOCK_TIMEOUT_SEC)[number];

export function isAllowedAutoLockTimeoutSec(seconds: number): seconds is AllowedAutoLockTimeoutSec {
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

/**
 * Mutual exclusion gate backed directly by verbatim ref-mobile
 * createWholeTransactionProtectionGate() (zero hand-rewritten mutex logic).
 */
export function createProtectionMutex() {
  const gate = createWholeTransactionProtectionGate();
  let pendingWork: (() => Promise<unknown>) | null = null;
  let busyCount = 0;
  let authCount = 0;

  const gateRepo: Pick<AccountSignerRepository, "listSigners"> = {
    listSigners: () => [
      {
        id: "nsh-device-gate",
        publicKey: "nsh-device-gate",
        kind: "protected-software",
        envelopeJson: "nsh-device-gate",
        createdAt: new Date(0),
        updatedAt: new Date(0),
      },
    ],
  };

  const gateSdk = {
    signMessageWithSystemAuth: async () => {
      const work = pendingWork;
      pendingWork = null;
      if (!work) return "";
      await work();
      return "";
    },
  } as unknown as FresnicaSdkPort;

  const bound = gate.bind(gateSdk, gateRepo);

  return {
    isBusy: () => busyCount > 0,
    isAuthenticating: () => authCount > 0,
    async runExclusive<T>(work: () => Promise<T>): Promise<T> {
      return gate.runExclusive(async () => {
        busyCount += 1;
        try {
          return await work();
        } finally {
          busyCount -= 1;
        }
      });
    },
    async runRegister<T>(work: () => Promise<T>): Promise<T> {
      return gate.runExclusive(async () => {
        busyCount += 1;
        try {
          return await work();
        } finally {
          busyCount -= 1;
        }
      });
    },
    async runBiometricSign<T>(work: () => Promise<T>): Promise<T> {
      let result!: T;
      let hasResult = false;
      const runSlot = async () => {
        busyCount += 1;
        authCount += 1;
        try {
          result = await work();
          hasResult = true;
        } finally {
          authCount -= 1;
          busyCount -= 1;
        }
      };
      pendingWork = runSlot;
      try {
        await bound.signMessageWithSystemAuth({
          envelopeJson: "nsh-device-gate",
          expectedSignerPublicKey: "nsh-device-gate",
          message: "",
          reason: "",
        });
      } finally {
        if (pendingWork === runSlot) pendingWork = null;
      }
      if (!hasResult) throw new Error("protection-busy");
      return result;
    },
  };
}

export function securityCodeError(code: string): Error & { readonly code: string } {
  return Object.assign(new Error(code), { code });
}
