// NSH LocalAuth 0.3.0 reports native availability/lockout separately from dismissal.
export function shouldOfferWalletPassphrase(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
  switch (code) {
    case "ERR_BIOMETRICS_NOT_AVAILABLE":
    case "ERR_BIOMETRICS_NOT_ENROLLED":
    case "ERR_BIOMETRICS_LOCKED_OUT":
    case "ERR_BIOMETRICS_PERMANENTLY_LOCKED_OUT":
    case "ERR_BIOMETRICS_PASSCODE_NOT_SET":
      return true;
    default:
      return false;
  }
}
