/// <reference path="./stellarDemoNotificationTypes.d.ts" />
export const DAPP_NOTIFICATION_REQUEST_SOURCE = 'FRESNICA_DAPP_MSG_REQUEST';
export const DAPP_NOTIFICATION_RESPONSE_SOURCE = 'FRESNICA_DAPP_MSG_RESPONSE';
export const DAPP_NOTIFICATION_TYPE = 'SHOW_SYSTEM_NOTIFICATION';

const MESSAGE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export function createSystemNotificationRequest(messageId: string, expiresAt: number) {
  if (!MESSAGE_ID_PATTERN.test(messageId)) throw new Error('Invalid notification message ID');
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    throw new Error('Invalid notification deadline');
  }

  return {
    source: DAPP_NOTIFICATION_REQUEST_SOURCE,
    messageId,
    type: DAPP_NOTIFICATION_TYPE,
    title: 'Fresnica DApp Demo',
    body: '钱包已自动连接，可以开始使用。',
    expiresAt,
    clock: 'android-elapsed-realtime',
  } as const;
}

type NotificationBridgeTarget = {
  location: { origin: string };
  stellar?: { notificationNow?: () => number };
  postMessage(payload: unknown, targetOrigin: string): void;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void;
};

export function sendSystemNotificationRequest(
  target: NotificationBridgeTarget = window,
  messageId?: string,
  timeoutMs = 5_000,
): Promise<boolean> {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 5_000) {
    throw new Error('Invalid notification timeout');
  }
  const randomPart = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const clock = target.stellar?.notificationNow;
  const readTime = () => {
    const now = clock?.();
    if (typeof now !== 'number' || !Number.isSafeInteger(now) || now < 0) {
      throw new Error('Notification clock unavailable');
    }
    return now;
  };
  const request = createSystemNotificationRequest(messageId ?? `notification-${randomPart}`, readTime() + timeoutMs);

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (shown: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      target.removeEventListener('message', onMessage);
      resolve(shown);
    };
    const onMessage = (event: MessageEvent) => {
      const response = event.data as Record<string, unknown> | null;
      if (
        event.source !== target ||
        event.origin !== target.location.origin ||
        !response ||
        response.source !== DAPP_NOTIFICATION_RESPONSE_SOURCE ||
        response.messagedId !== request.messageId
      ) {
        return;
      }
      finish(readTime() < request.expiresAt && response.shown === true);
    };

    target.addEventListener('message', onMessage);
    const scheduleExpiry = () => {
      const remainingMs = request.expiresAt - readTime();
      if (remainingMs <= 0) finish(false);
      else timer = setTimeout(scheduleExpiry, remainingMs);
    };
    scheduleExpiry();
    if (!settled) target.postMessage(request, target.location.origin);
  });
}
