import type { SessionAuthenticationPort } from '../ports/SessionAuthenticationPort';
import { authorizeSensitiveSetting } from './authorizeSensitiveSetting';
import {
  requiresExistingAppPassphrase,
  type ExistingAppPassphraseVerificationDependencies,
} from './verifyExistingAppPassphrase';

export type SecurityPreferences = Readonly<{
  biometricUnlock: boolean;
  biometricTransactionSigning?: boolean;
  reviewedSigningEnrollmentReceipt?: string;
  backgroundTimeoutMs: 0 | 30000 | 60000 | 300000;
  screenCaptureProtection: boolean;
}>;
export const DEFAULT_SECURITY_PREFERENCES: SecurityPreferences = Object.freeze({
  biometricUnlock: true,
  biometricTransactionSigning: false,
  backgroundTimeoutMs: 30000,
  screenCaptureProtection: true,
});
export function validateSecurityPreferences(raw: unknown): SecurityPreferences {
  if (!raw || typeof raw !== 'object') throw new Error('invalid-security-preferences');
  const value = raw as Record<string, unknown>;
  if (
    typeof value.biometricUnlock !== 'boolean' ||
    (value.biometricTransactionSigning !== undefined && typeof value.biometricTransactionSigning !== 'boolean') ||
    typeof value.screenCaptureProtection !== 'boolean' ||
    ![0, 30000, 60000, 300000].includes(value.backgroundTimeoutMs as number)
  )
    throw new Error('invalid-security-preferences');
  const receipt = typeof value.reviewedSigningEnrollmentReceipt === 'string' &&
    /^[a-f0-9]{64}$/.test(value.reviewedSigningEnrollmentReceipt)
    ? value.reviewedSigningEnrollmentReceipt : undefined;
  const signedConsent = value.biometricTransactionSigning === true && receipt !== undefined;
  return Object.freeze({
    biometricUnlock: value.biometricUnlock,
    biometricTransactionSigning: signedConsent,
    ...(signedConsent ? { reviewedSigningEnrollmentReceipt: receipt } : {}),
    backgroundTimeoutMs: value.backgroundTimeoutMs as SecurityPreferences['backgroundTimeoutMs'],
    screenCaptureProtection: value.screenCaptureProtection,
  });
}
export type SecurityPreferencePatch = Partial<Pick<SecurityPreferences,
  'biometricUnlock' | 'backgroundTimeoutMs' | 'screenCaptureProtection'>>;
type DeviceConfirmation = Readonly<{ reason: string; cancelLabel: string }>;

export function createSecuritySettings(
  deps: ExistingAppPassphraseVerificationDependencies &
    Readonly<{
      store: { load(): unknown; save(value: SecurityPreferences): void };
      assertOpen(): void;
      getAccess(): Readonly<{ foreground: boolean; locked: boolean }>;
      developerMode(): boolean;
      applyScreenProtection(required: boolean): Promise<void>;
      deviceAuth?: SessionAuthenticationPort;
      isReviewedSigningCurrent?(): Promise<boolean>;
      readRotatedReviewedSigningReceipt?(): Promise<string | null>;
      enrollReviewedSigning?(passphrase: string, reason: string, assertCurrent: () => void): Promise<string>;
    }>,
) {
  let snapshot = DEFAULT_SECURITY_PREFERENCES;
  try {
    const saved = deps.store.load();
    if (saved !== undefined) snapshot = validateSecurityPreferences(saved);
  } catch {
    /* Invalid settings retain protection. */
  }
  const listeners = new Set<() => void>();
  let closed = false,
    busy = false;
  const check = (signal: AbortSignal) => {
    deps.assertOpen();
    const access = deps.getAccess();
    if (closed || signal.aborted || !access.foreground || access.locked) throw new Error('security-setting-retired');
  };
  const update = async (
    patch: Partial<Omit<SecurityPreferences, 'reviewedSigningEnrollmentReceipt'>>,
    passphrase: string,
    signal: AbortSignal,
    enrollmentReason?: string,
    routine?: { biometric?: DeviceConfirmation },
  ) => {
      check(signal);
      if (routine && Object.keys(patch).some(key => !['biometricUnlock','backgroundTimeoutMs','screenCaptureProtection'].includes(key)))
        throw new Error('invalid-security-preference-patch');
      if (busy) throw new Error('security-setting-busy');
      busy = true;
      try {
        let receipt = snapshot.reviewedSigningEnrollmentReceipt;
        // Validate presentation fields before doing anything with native state.
        validateSecurityPreferences({ ...snapshot, ...patch, reviewedSigningEnrollmentReceipt: receipt });
        const requestedReviewedSigning = patch.biometricTransactionSigning === true;
        const requiresPassphrase = requiresExistingAppPassphrase(deps.repository);
        if (requestedReviewedSigning && !requiresPassphrase) throw new Error('protected-signer-required');
        if (routine) {
          if (!snapshot.biometricUnlock && patch.biometricUnlock === true) {
            const auth = deps.deviceAuth;
            const biometric = routine.biometric;
            if (!auth || !biometric || !(await auth.canAuthenticate())) throw new Error('session-auth-unavailable');
            check(signal);
            const cancel = () => auth.cancel();
            signal.addEventListener('abort', cancel, { once: true });
            try {
              if (!(await auth.authenticate(biometric.reason, biometric.cancelLabel)))
                throw Object.assign(new Error('session-auth-cancelled'), { code: 'session-auth-cancelled' });
            } finally {
              signal.removeEventListener('abort', cancel);
            }
          }
        } else if (requiresPassphrase) await authorizeSensitiveSetting(deps, passphrase, signal);
        if (requestedReviewedSigning && (!snapshot.biometricTransactionSigning ||
          (deps.isReviewedSigningCurrent && !(await deps.isReviewedSigningCurrent())))) {
          if (!deps.enrollReviewedSigning || !enrollmentReason) throw new Error('reviewed-signing-enrollment-unavailable');
          check(signal);
          receipt = await deps.enrollReviewedSigning(passphrase, enrollmentReason, () => check(signal));
          if (!/^[a-f0-9]{64}$/.test(receipt)) throw new Error('reviewed-signing-enrollment-invalid');
        }
        const next = validateSecurityPreferences({ ...snapshot, ...patch, reviewedSigningEnrollmentReceipt: receipt });
        check(signal);
        if (patch.screenCaptureProtection === false && !deps.developerMode())
          throw new Error('developer-mode-required');
        await deps.applyScreenProtection(next.screenCaptureProtection || !deps.developerMode());
        check(signal);
        if (patch.screenCaptureProtection === false && !deps.developerMode())
          throw new Error('developer-mode-required');
        deps.store.save(next);
        snapshot = next;
        listeners.forEach(listener => listener());
      } catch (error) {
        await deps.applyScreenProtection(true).catch(() => undefined);
        throw error;
      } finally {
        busy = false;
      }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    supportsReviewedSigningEnrollment: () => deps.enrollReviewedSigning !== undefined,
    isReviewedSigningCurrent: async () => snapshot.biometricTransactionSigning === true &&
      (await deps.isReviewedSigningCurrent?.()) === true,
    async captureReviewedSigningRotation(signal: AbortSignal) {
      const prior = snapshot;
      const readReceipt = deps.readRotatedReviewedSigningReceipt;
      if (!prior.biometricTransactionSigning || !readReceipt || busy) return;
      check(signal);
      if (!(await deps.isReviewedSigningCurrent?.())) return;
      check(signal);
      if (snapshot !== prior || busy) return;
      return async (assertCommittedInventory: () => void, restorationSignal: AbortSignal) => {
        check(restorationSignal);
        if (snapshot !== prior || busy) return;
        assertCommittedInventory();
        const receipt = await readReceipt();
        check(restorationSignal);
        assertCommittedInventory();
        if (snapshot !== prior || busy ||
          !receipt || receipt === prior.reviewedSigningEnrollmentReceipt || !/^[a-f0-9]{64}$/.test(receipt)) return;
        const next = validateSecurityPreferences({ ...prior, reviewedSigningEnrollmentReceipt: receipt });
        deps.store.save(next);
        snapshot = next;
        listeners.forEach(listener => listener());
      };
    },
    requiresPassphrase: () => requiresExistingAppPassphrase(deps.repository),
    update: (patch: Partial<Omit<SecurityPreferences, 'reviewedSigningEnrollmentReceipt'>>, passphrase: string, signal: AbortSignal, enrollmentReason?: string) =>
      update(patch, passphrase, signal, enrollmentReason),
    updatePreference: (patch: SecurityPreferencePatch, signal: AbortSignal, biometric?: DeviceConfirmation) =>
      update(patch, '', signal, undefined, { biometric }),
    close() {
      closed = true;
      listeners.clear();
    },
  };
}
export type SecuritySettings = ReturnType<typeof createSecuritySettings>;
