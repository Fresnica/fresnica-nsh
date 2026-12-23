/** Identity and the ledger deadline of one displayed, unsigned prepared review. */
export interface ReviewAuthorizationStamp {
  readonly scope: string;
  readonly expiresAtMs: number;
  readonly monotonicDeadline: number;
}

export function stampReviewAuthorization(
  scope: string | null,
  expiresAtUnixSeconds: number | null | undefined,
  wallNow: number,
  monotonicNow: number,
): ReviewAuthorizationStamp | null {
  if (!scope || !Number.isSafeInteger(expiresAtUnixSeconds) || !expiresAtUnixSeconds) return null;
  const expiresAtMs = expiresAtUnixSeconds * 1000;
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= wallNow) return null;
  return { scope, expiresAtMs, monotonicDeadline: monotonicNow + (expiresAtMs - wallNow) };
}

export function reviewAuthorizationRemaining(
  review: ReviewAuthorizationStamp,
  wallNow: number,
  monotonicNow: number,
): number {
  return Math.min(review.expiresAtMs - wallNow, review.monotonicDeadline - monotonicNow);
}

export function canUsePassphraseAfterBiometricError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return error.code === "ERR_BIOMETRICS_NOT_AVAILABLE" ||
    error.code === "ERR_BIOMETRICS_NOT_ENROLLED" ||
    error.code === "ERR_BIOMETRICS_LOCKED_OUT" ||
    error.code === "ERR_BIOMETRICS_PERMANENTLY_LOCKED_OUT" ||
    error.code === "ERR_BIOMETRICS_PASSCODE_NOT_SET";
}

export function mayChoosePassphraseAfterBiometricError(error: unknown): boolean {
  return canUsePassphraseAfterBiometricError(error) ||
    (!!error && typeof error === "object" && "code" in error &&
      (error.code === "ERR_BIOMETRICS_CANCELLED" || error.code === "ERR_BIOMETRICS_TIMEOUT"));
}
