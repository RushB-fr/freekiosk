/**
 * Appearance of FreeKiosk's own screens (Settings > General > Appearance, #164): light, dark,
 * or the device's theme. It covers the settings and the PIN screen; the page, the media player
 * and the Multi-App home screen (which has its own background colour) are not affected.
 *
 * Kept free of React and storage so the resolution can be tested on its own.
 */

export type AppThemeSetting = 'light' | 'dark' | 'system';
export type ResolvedAppTheme = 'light' | 'dark';

export const APP_THEME_SETTINGS: readonly AppThemeSetting[] = ['light', 'dark', 'system'];

/**
 * Light by default: it is how the settings always looked, and following the device instead
 * would turn them dark by surprise on every tablet already set to the system dark theme.
 */
export const DEFAULT_APP_THEME: AppThemeSetting = 'light';

/** A stored, imported or ADB value, back to one of the three settings (anything else: light). */
export function normalizeAppTheme(value: unknown): AppThemeSetting {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (APP_THEME_SETTINGS as readonly string[]).includes(text)
    ? (text as AppThemeSetting)
    : DEFAULT_APP_THEME;
}

/**
 * The theme to draw with. `systemScheme` is what React Native's useColorScheme() reports:
 * 'dark', 'light', or null/undefined when the device does not say, which counts as light.
 */
export function resolveAppTheme(
  setting: unknown,
  systemScheme: string | null | undefined,
): ResolvedAppTheme {
  const normalized = normalizeAppTheme(setting);
  if (normalized === 'system') {
    return systemScheme === 'dark' ? 'dark' : 'light';
  }
  return normalized;
}

// The setting in memory, shared by every themed screen. It is read from the storage at start-up
// and replaced when the Settings screen, a cloud config or a backup changes it.
let currentSetting: AppThemeSetting = DEFAULT_APP_THEME;
const listeners = new Set<(setting: AppThemeSetting) => void>();

export function getAppThemeSetting(): AppThemeSetting {
  return currentSetting;
}

export function publishAppThemeSetting(value: unknown): void {
  const next = normalizeAppTheme(value);
  if (next === currentSetting) return;
  currentSetting = next;
  listeners.forEach((listener) => listener(next));
}

export function subscribeAppThemeSetting(
  listener: (setting: AppThemeSetting) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
