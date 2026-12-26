import type { ImageStyle, TextStyle, ViewStyle } from "nsh";
import { appTheme } from "../state/wallet";
import { locale, t, tPlural } from "../i18n";
import type { FresnicaAppTheme } from "./theme";

type AnyStyle = ViewStyle | TextStyle | ImageStyle;
type NamedStyles<T> = { [P in keyof T]: AnyStyle };
type AnyNamedStyles<T> = NamedStyles<T> | NamedStyles<Record<string, AnyStyle>>;

export const StyleSheet = {
  hairlineWidth: 1,
  create<T extends AnyNamedStyles<T>>(styles: T): T {
    return styles;
  },
};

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
