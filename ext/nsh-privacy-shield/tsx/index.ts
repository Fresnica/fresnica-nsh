import type { ViewRef } from "nsh";
import { PrivacyShield } from "nsh-privacy-shield/native";

export interface PrivacyShieldCapabilities {
  platform: string;
  screenCaptureSupported: boolean;
  sensitiveClipboardSupported: boolean;
}

export function getPrivacyShieldCapabilities(): PrivacyShieldCapabilities {
  try {
    return JSON.parse(PrivacyShield.capabilities()) as PrivacyShieldCapabilities;
  } catch {
    return {
      platform: "unavailable",
      screenCaptureSupported: false,
      sensitiveClipboardSupported: false,
    };
  }
}

export function setScreenCaptureProtected(enabled: boolean): boolean {
  try {
    return PrivacyShield.setScreenCaptureProtected(enabled) === true;
  } catch {
    return false;
  }
}

export function applyScreenCaptureProtected(enabled: boolean): void {
  if (PrivacyShield.setScreenCaptureProtected(enabled) !== true) {
    throw new Error("screen-capture-protection-unconfirmed");
  }
}

export function clearSensitiveClipboard(): boolean {
  try { return PrivacyShield.clearSensitiveClipboard(); }
  catch { return false; }
}

export function copySensitiveText(text: string): boolean {
  try {
    return PrivacyShield.copySensitiveText(text);
  } catch {
    return false;
  }
}

export async function protectDialogOf(anchor: ViewRef): Promise<boolean> {
  try { return await PrivacyShield.protectDialogOf(anchor); }
  catch { return false; }
}
