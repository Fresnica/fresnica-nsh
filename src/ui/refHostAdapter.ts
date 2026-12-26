import { effect, lifecycle, platform, signal, type ImageStyle, type TextStyle, type ViewStyle } from "nsh";
import { appTheme } from "../state/wallet";
import { locale, t, tPlural } from "../i18n";
import type { FresnicaAppTheme } from "./theme";

type AnyStyle =
  | ViewStyle
  | (TextStyle & { textAlignVertical?: "auto" | "top" | "bottom" | "center" })
  | ImageStyle;
type NamedStyles<T> = { [P in keyof T]: AnyStyle };
type AnyNamedStyles<T> = NamedStyles<T> | NamedStyles<Record<string, AnyStyle>>;

export const Platform = {
  get OS() {
    return platform.os;
  },
  select<T>(
    spec: { ios?: T; android?: T; default?: T } & Record<string, T | undefined>,
  ): T | undefined {
    const os = platform.os;
    return os in spec ? spec[os] : spec.default;
  },
};

export const StyleSheet = {
  hairlineWidth: 1,
  absoluteFill: {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
  },
  create<T extends AnyNamedStyles<T>>(styles: T): T {
    return styles;
  },
};

// --- AccessibilityInfo adapter (with deterministic test listener hook) ---
type AnnounceListener = (message: string) => void;
let announceListener: AnnounceListener | null = null;
const recentAnnouncements: string[] = [];

export function setAccessibilityAnnouncementListener(listener: AnnounceListener | null): void {
  announceListener = listener;
}

export function getRecentAccessibilityAnnouncements(): readonly string[] {
  return [...recentAnnouncements];
}

export function clearRecentAccessibilityAnnouncements(): void {
  recentAnnouncements.length = 0;
}

export const AccessibilityInfo = {
  announceForAccessibility(message: string): void {
    recentAnnouncements.push(message);
    if (recentAnnouncements.length > 64) recentAnnouncements.shift();
    announceListener?.(message);
  },
};

// --- FeedbackContext adapter ---
let feedbackHandler: (() => void) | null = null;
export function setFeedbackHandler(fn: (() => void) | null): void {
  feedbackHandler = fn;
}
export function triggerFeedback(): void {
  try {
    feedbackHandler?.();
  } catch {
    // non-fatal when haptics unavailable
  }
}

// --- AppState adapter backed by NSH lifecycle() ---
export type AppStateStatus = "active" | "background" | "inactive";
let testAppStateOverride: AppStateStatus | null = null;
const appStateListeners = new Set<(state: AppStateStatus) => void>();

export function setAppStateForTest(state: AppStateStatus | null): void {
  testAppStateOverride = state;
  if (state !== null) {
    for (const cb of [...appStateListeners]) cb(state);
  }
}

export const AppState = {
  get currentState(): AppStateStatus {
    if (testAppStateOverride !== null) return testAppStateOverride;
    const raw = lifecycle();
    if (raw === "background") return "background";
    if (raw === "inactive") return "inactive";
    return "active";
  },
  addEventListener(event: "change", cb: (state: AppStateStatus) => void): { remove(): void } {
    if (event !== "change") return { remove() {} };
    appStateListeners.add(cb);
    let last = AppState.currentState;
    let disposed = false;
    try {
      effect(() => {
        const cur = testAppStateOverride !== null ? testAppStateOverride : (lifecycle() as AppStateStatus);
        if (!disposed && cur !== last) {
          last = cur;
          cb(cur);
        }
      });
    } catch {
      // Called outside reactive owner; still responds to setAppStateForTest
    }
    return {
      remove() {
        disposed = true;
        appStateListeners.delete(cb);
      },
    };
  },
};

// --- PassphraseInputHandle & useReviewAuthorization (upstream-matching symbol tickets) ---
export interface PassphraseInputHandle {
  read(): string;
  consume(): string;
  clear(notify?: boolean): void;
}

export interface RefHolder<T> {
  current: T | null;
}

export function createReviewAuthorization(
  inputRef: RefHolder<PassphraseInputHandle>,
  onPresenceChange: (present: boolean) => void,
) {
  const ticket = signal<symbol | undefined>(undefined);
  const open = () => {
    const next = Symbol("review-auth");
    ticket.set(next);
    return next;
  };
  const clear = () => {
    ticket.set(undefined);
    inputRef.current?.clear(false);
    onPresenceChange(false);
  };
  const owns = (candidate: symbol | undefined): boolean =>
    candidate !== undefined && ticket() === candidate;
  return { ticket, open, clear, owns };
}

export function useAppTheme(): FresnicaAppTheme {
  return appTheme();
}

export function useThemedStyles<T extends Record<string, unknown>>(
  factory: (theme: FresnicaAppTheme) => T,
): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const current = factory(appTheme());
      return current[prop as keyof T];
    },
    has(_target, prop) {
      return prop in factory(appTheme());
    },
    ownKeys() {
      return Reflect.ownKeys(factory(appTheme()));
    },
    getOwnPropertyDescriptor(_target, prop) {
      const desc = Object.getOwnPropertyDescriptor(factory(appTheme()), prop);
      return desc ? { ...desc, configurable: true } : undefined;
    },
  });
}

export function useLocalization() {
  return { t, tPlural, locale: locale() };
}
