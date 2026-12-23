import { expect, test } from "nsh/test";
import { shouldOfferWalletPassphrase } from "./sessionBiometricFallback";

test("lockout, absent enrollment and unavailable biometrics offer wallet passphrase", () => {
  for (const code of [
    "ERR_BIOMETRICS_NOT_AVAILABLE", "ERR_BIOMETRICS_NOT_ENROLLED",
    "ERR_BIOMETRICS_LOCKED_OUT", "ERR_BIOMETRICS_PERMANENTLY_LOCKED_OUT",
  ]) expect(shouldOfferWalletPassphrase({ code })).toBe(true);
});

test("cancellation or ambiguous biometric errors never auto-open the passphrase sheet", () => {
  for (const failure of [
    { code: "ERR_BIOMETRICS_CANCELLED" }, { code: "ERR_BIOMETRICS_TIMEOUT" },
    { code: "ERR_BIOMETRICS_BACKEND" }, { code: "ERR_BIOMETRICS_IN_PROGRESS" },
    false, null, new Error("unknown"),
  ]) expect(shouldOfferWalletPassphrase(failure)).toBe(false);
});
