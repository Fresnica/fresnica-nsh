import { TrustedWebViewNative } from "nsh-trusted-webview";
import type { BridgeResponse, DappNotificationResponse } from "./ref/freighterSession";
import type { NotificationNativePort } from "./dappNotificationOwner";

const MAX_LEASE_AGE_MS = 125_000;

/**
 * Native runtime adapter backed by `ext/nsh-trusted-webview` (AndroidX WebKit
 * `WebMessageListener` + one-shot `JavaScriptReplyProxy` + `SystemClock.elapsedRealtime()`).
 * Only a source-origin/main-frame/document-bound native callback can create this lease.
 * Page-provided tokens or current URL are never accepted. Replies must use the originating
 * native reply handle.
 */
export type TrustedDappMessage = Readonly<{
  raw: string;
  origin: string;
  deadlineMonotonicMs: number;
  isCurrent: () => boolean;
  reply: (result: BridgeResponse | DappNotificationResponse) => void;
}>;

export type NativeTrustedDappTransport = Readonly<{
  verifyNativeEvent: (event: unknown) => TrustedDappMessage | undefined;
  notification?: NotificationNativePort;
}>;

type RawTrustedWebViewEvent = {
  viewId?: unknown;
  leaseId?: unknown;
  documentGeneration?: unknown;
  origin?: unknown;
  isMainFrame?: unknown;
  data?: unknown;
  monotonicMs?: unknown;
};

function isFiniteSafeInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

/**
 * Returns the verified native trusted WebView transport ONLY when the platform
 * WebView natively supports `WEB_MESSAGE_LISTENER` (AndroidX WebKit 1.14.0) or
 * the headless test fake has explicitly enabled it. Fails closed (`undefined`)
 * on unsupported platforms/providers.
 */
export function getNativeTrustedDappTransport(): NativeTrustedDappTransport | undefined {
  try {
    if (!TrustedWebViewNative.available()) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  return {
    notification: {
      now: () => TrustedWebViewNative.monotonicNowMs(),
      show: (origin: string, title: string, body: string, expiresAt: number): boolean =>
        TrustedWebViewNative.deliverNotification(origin, title, body, expiresAt),
    },
    verifyNativeEvent(event: unknown): TrustedDappMessage | undefined {
      if (!event || typeof event !== "object") return undefined;
      const e = event as RawTrustedWebViewEvent;
      if (
        !isFiniteSafeInt(e.viewId) ||
        typeof e.leaseId !== "string" ||
        e.leaseId.length === 0 ||
        !isFiniteSafeInt(e.documentGeneration) ||
        typeof e.origin !== "string" ||
        !e.origin.startsWith("https://") ||
        e.isMainFrame !== true ||
        typeof e.data !== "string" ||
        !isFiniteSafeInt(e.monotonicMs)
      ) {
        return undefined;
      }

      const viewId = e.viewId;
      const leaseId = e.leaseId;
      const documentGeneration = e.documentGeneration;
      const origin = e.origin;
      const issuedNativeMs = e.monotonicMs;
      const raw = e.data;

      const checkNativeLease = (): boolean => {
        try {
          if (!TrustedWebViewNative.available()) return false;
          const nativeNow = TrustedWebViewNative.monotonicNowMs();
          if (!Number.isSafeInteger(nativeNow) || nativeNow < issuedNativeMs || nativeNow - issuedNativeMs >= MAX_LEASE_AGE_MS) {
            return false;
          }
          return TrustedWebViewNative.isLeaseCurrent(viewId, leaseId, documentGeneration, origin);
        } catch {
          return false;
        }
      };

      if (!checkNativeLease()) {
        return undefined;
      }

      let consumed = false;
      const deadlineMonotonicMs = performance.now() + MAX_LEASE_AGE_MS;

      return {
        raw,
        origin,
        deadlineMonotonicMs,
        isCurrent: () => !consumed && checkNativeLease(),
        reply: (result: BridgeResponse | DappNotificationResponse) => {
          if (consumed) {
            throw new Error("Trusted WebView lease already consumed");
          }
          consumed = true;
          const delivered = TrustedWebViewNative.reply(
            viewId,
            leaseId,
            documentGeneration,
            origin,
            JSON.stringify(result),
          );
          if (!delivered) {
            throw new Error("Trusted WebView native reply rejected (retired, expired, or mismatch)");
          }
        },
      };
    },
  };
}

export function readTrustedDappMessage(
  port: NativeTrustedDappTransport | undefined,
  event: unknown,
  origin: string,
  now = performance.now(),
): TrustedDappMessage | undefined {
  try {
    const message = port?.verifyNativeEvent(event);
    if (
      !message ||
      message.origin !== origin ||
      !message.isCurrent() ||
      !Number.isFinite(message.deadlineMonotonicMs) ||
      message.deadlineMonotonicMs <= now
    ) {
      return undefined;
    }
    return message;
  } catch {
    return undefined;
  }
}

export function replyTrustedDappMessage(
  message: TrustedDappMessage | undefined,
  response: BridgeResponse | DappNotificationResponse,
  now = performance.now(),
): boolean {
  try {
    if (!message || !message.isCurrent() || message.deadlineMonotonicMs <= now) {
      return false;
    }
    message.reply(response);
    return true;
  } catch {
    return false;
  }
}
