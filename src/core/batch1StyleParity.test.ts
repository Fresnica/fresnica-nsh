import { expect, test } from "nsh/test";
import { appThemeOf } from "../ui/theme";
import { Platform, StyleSheet } from "../ui/refHostAdapter";
import { lockGlass } from "./ref/lockGlass";
import { createStyles as createRecoveryStyles } from "./ref/features/security/RecoveryManagement/styles";
import { createStyles as createSecurityStyles } from "./ref/features/security/SecuritySettingsScreen.styles";
import {
  createLockColors,
  createStyles as createUnlockStyles,
  lockStyles,
} from "./ref/features/security/SessionUnlockScreen/styles";
import { authorizeAccountProtection } from "./ref/capabilities/application-security/authorizeAccountProtection";

test("Batch1 R10 (S13/S14/S17): minimally-adapted upstream security styles resolve cleanly in light & dark modes", () => {
  const light = appThemeOf("light");
  const dark = appThemeOf("dark");

  // Host adapter capabilities required by S13/S14/S17
  expect(StyleSheet.hairlineWidth).toBe(1);
  expect(StyleSheet.absoluteFill).toEqual({
    position: "absolute",
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
  });
  const selectedFont = Platform.select({ ios: "Menlo", default: "monospace" });
  expect(selectedFont === "Menlo" || selectedFont === "monospace").toBe(true);

  // S13: RecoveryManagement/styles.ts
  for (const theme of [light, dark]) {
    const r = createRecoveryStyles(theme);
    expect(r.warningCard.backgroundColor).toBe(theme.colors.surface);
    expect(r.fieldsCard.borderColor).toBe(theme.colors.border);
    expect(r.error.color).toBe(theme.colors.negativeStrong);
    expect(r.error.borderColor).toBe(theme.colors.negativeStrong);
    expect(r.material.minHeight).toBe(168);
    expect(r.material.fontFamily).toBe(selectedFont);
    expect(r.input.minHeight).toBe(48);
  }

  // S14: SecuritySettingsScreen.styles.ts
  for (const theme of [light, dark]) {
    const s = createSecurityStyles(theme);
    expect(s.card.borderRadius).toBe(16);
    expect(s.card.borderColor).toBe(theme.colors.border);
    expect(s.timeout.borderBottomWidth).toBe(StyleSheet.hairlineWidth);
    expect(s.dialogActions.flexDirection).toBe("row");
    expect(s.dialogActions.flexWrap).toBe("wrap");
    expect(s.error.color).toBe(theme.colors.negativeStrong);
  }

  // S17: SessionUnlockScreen/styles.ts
  for (const theme of [light, dark]) {
    const u = createUnlockStyles(theme);
    expect(u.input.minHeight).toBe(48);
    expect(u.content.gap).toBe(theme.spacing.lg);
  }
  expect(lockStyles.backdrop.position).toBe("absolute");
  expect(lockStyles.backdrop.left).toBe(0);
  expect(lockStyles.backdrop.top).toBe(0);
  expect(lockStyles.backdrop.right).toBe(0);
  expect(lockStyles.backdrop.bottom).toBe(0);

  const cLight = createLockColors(lockGlass.light);
  const cDark = createLockColors(lockGlass.dark);
  expect(cLight.veil.opacity).toBe(0.20);
  expect(cDark.veil.opacity).toBe(0.62);
  expect(cLight.primary.color).toBe(lockGlass.light.text);
  expect(cDark.primary.color).toBe(lockGlass.dark.text);
  expect(cDark.subtitle.color).toBe(lockGlass.dark.subtitle);
});

test("Batch1 R10 (S01): verbatim authorizeAccountProtection policy enforces confirmation & short-risk independently of Rust", async () => {
  const emptyRepo = {
    listSigners: () => [],
  } as unknown as Parameters<typeof authorizeAccountProtection>[0]["repository"];
  const sdk = {} as Parameters<typeof authorizeAccountProtection>[0]["sdk"];

  let shortFailed = false;
  try {
    await authorizeAccountProtection({ repository: emptyRepo, sdk }, "river sky", "river sky", false);
  } catch (e) {
    shortFailed = String(e).includes("app-passphrase-short-risk-required");
  }
  expect(shortFailed).toBe(true);

  let mismatchFailed = false;
  try {
    await authorizeAccountProtection({ repository: emptyRepo, sdk }, "river sky", "other sky", true);
  } catch (e) {
    mismatchFailed = String(e).includes("app-passphrase-confirmation-mismatch");
  }
  expect(mismatchFailed).toBe(true);

  await authorizeAccountProtection({ repository: emptyRepo, sdk }, "river sky", "river sky", true);
});
