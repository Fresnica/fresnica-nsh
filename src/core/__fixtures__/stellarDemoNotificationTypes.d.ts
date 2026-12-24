// Browser types needed only by the exact external Demo sender test fixture.
// The NSH runtime deliberately does not expose an application window.
export {};
declare global {
  interface MessageEvent {
    readonly source:unknown;
    readonly origin:string;
    readonly data:unknown;
  }
  const window:NonNullable<Parameters<typeof import('./stellarDemoNotification').sendSystemNotificationRequest>[0]>;
}
