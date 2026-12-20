// Verbatim subset from ref-mobile/src/capabilities/preferences/generalPreferences.ts
export function supportsActivityFexShortcut(locale: string): boolean {
  return locale === 'zh' || locale === 'zh-TW';
}

export function prefersActivityFexShortcut(locale: string, preference?: boolean): boolean {
  return supportsActivityFexShortcut(locale) && (preference ?? true);
}

