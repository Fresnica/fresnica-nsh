import { expect, open, test } from "nsh/test";
import {
  canUsePassphraseAfterBiometricError, mayChoosePassphraseAfterBiometricError,
  reviewAuthorizationRemaining, stampReviewAuthorization,
} from "../core/reviewAuthorization";

test("transaction review expires even if the wall clock is rolled back", () => {
  const review = stampReviewAuthorization("network/account", 101, 100_000, 500)!;
  expect(reviewAuthorizationRemaining(review, 99_000, 1500)).toBe(0);
  expect(stampReviewAuthorization("network/account", 100, 100_000, 500)).toBe(null);
  expect(stampReviewAuthorization("network/account", null, 100_000, 500)).toBe(null);
  expect(canUsePassphraseAfterBiometricError({ code: "ERR_BIOMETRICS_CANCELLED" })).toBe(false);
  expect(canUsePassphraseAfterBiometricError({ code: "ERR_BIOMETRICS_LOCKED_OUT" })).toBe(true);
  expect(mayChoosePassphraseAfterBiometricError({ code: "ERR_BIOMETRICS_CANCELLED" })).toBe(true);
  expect(mayChoosePassphraseAfterBiometricError(new Error("network timeout"))).toBe(false);
});

test("transaction review opens the passphrase only after explicit confirmation and cancel stays in review", async () => {
  const app = await open("./__fixtures__/TransactionAuthorizationFixture.tsx");
  expect(app.texts().join("\n")).not.toContain("Verify App Passphrase");
  await app.press("Confirm fixture");
  expect(app.texts().join("\n")).toContain("Verify App Passphrase");
  await app.press("Dismiss");
  expect(app.texts().join("\n")).toContain("Review fixture");
  expect(app.texts().join("\n")).toContain("not authorized");
});

test("transaction review biometric cancellation never opens a passphrase automatically, lockout does", async () => {
  const app = await open("./__fixtures__/TransactionAuthorizationFixture.tsx");
  await app.press("Enable fixture biometric");
  await app.press("Confirm fixture");
  expect(app.texts().join("\n")).toContain("Authentication was cancelled.");
  expect(app.texts().join("\n")).not.toContain("Verify App Passphrase");
  await app.press("Set fixture lockout");
  await app.press("Confirm fixture");
  expect(app.texts().join("\n")).toContain("Verify App Passphrase");
  expect(app.texts().join("\n")).toContain("not authorized");
});

test("transaction review retires biometric results after an account change", async () => {
  const app = await open("./__fixtures__/TransactionAuthorizationFixture.tsx", { clock: {} });
  await app.press("Enable fixture biometric");
  await app.press("Set fixture delay");
  await app.press("Confirm fixture");
  await app.press("Replace fixture account");
  await app.clock!.runFor(100);
  expect(app.texts().join("\n")).not.toContain("Review fixture");
  expect(app.texts().join("\n")).toContain("not authorized");
});

test("transaction review respects the caller's narrower biometric eligibility even when enrolled", async () => {
  const app = await open("./__fixtures__/TransactionAuthorizationFixture.tsx");
  await app.press("Enable fixture biometric");
  await app.press("Make fixture biometrics unavailable");
  await app.press("Confirm fixture");
  expect(app.texts().join("\n")).toContain("Verify App Passphrase");
  expect(app.texts().join("\n")).not.toContain("Authentication was cancelled.");
  expect(app.texts().join("\n")).toContain("not authorized");
});
