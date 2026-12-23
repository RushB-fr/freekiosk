/**
 * FreeKiosk - Managed Apps Types
 * 
 * Unified data model for features:
 * - #66: Accessibility whitelist for other apps
 * - #67: Multi-app mode (multiple apps on home screen)
 * - #37: Background apps (launch on boot, keep alive)
 */

export interface ManagedApp {
  /** Android package name, e.g. "com.example.app" */
  packageName: string;

  /** Human-readable display name (cached from PackageManager) */
  displayName: string;

  // --- #67: Multi-App Mode ---
  /** Show this app on the kiosk home screen grid */
  showOnHomeScreen: boolean;

  // --- #37: Background Apps ---
  /** Launch this app in the background on device boot */
  launchOnBoot: boolean;
  /** Monitor and restart this app if it closes/crashes */
  keepAlive: boolean;

  // --- #66: Accessibility Whitelist ---
  /** Allow this app's accessibility services (DevicePolicyManager.setPermittedAccessibilityServices) */
  allowAccessibility: boolean;

  // --- #343: name and icon on the multi-app grid ---
  /** Name shown on the home grid instead of the Android label. Absent: the Android label. */
  customLabel?: string;
  /**
   * Image shown on the home grid instead of the Android icon: a file:// copy of an
   * image picked on the device, or an http(s) address. Absent: the Android icon.
   */
  customIcon?: string;
}

/** Longest custom name kept for a grid tile. */
export const MANAGED_APP_LABEL_MAX = 40;
/** Largest picked image accepted as a custom icon (a logo does not need more). */
export const MANAGED_APP_ICON_MAX_BYTES = 2 * 1024 * 1024;
const MANAGED_APP_ICON_URI_MAX = 2048;

/** Trimmed custom name, cut to MANAGED_APP_LABEL_MAX; undefined when empty or not a string. */
export function normalizeCustomLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const label = value.trim().slice(0, MANAGED_APP_LABEL_MAX).trim();
  return label || undefined;
}

/** A file://, http:// or https:// image address; undefined for anything else. */
export function normalizeCustomIcon(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const uri = value.trim();
  if (!uri || uri.length > MANAGED_APP_ICON_URI_MAX || /\s/.test(uri)) return undefined;
  return /^(file:\/\/\/|https?:\/\/[^/?#]+)/i.test(uri) ? uri : undefined;
}

/**
 * One stored / imported managed app (AsyncStorage, ADB, FreeKiosk Cloud, backup):
 * missing fields get their defaults, unknown fields are dropped, an invalid custom
 * name or icon is ignored. Null when there is no package name.
 */
export function parseManagedApp(value: unknown): ManagedApp | null {
  if (!value || typeof value !== 'object') return null;
  const app = value as Record<string, unknown>;
  if (typeof app.packageName !== 'string' || !app.packageName) return null;
  const parsed: ManagedApp = {
    packageName: app.packageName,
    displayName:
      typeof app.displayName === 'string' && app.displayName ? app.displayName : app.packageName,
    showOnHomeScreen: typeof app.showOnHomeScreen === 'boolean' ? app.showOnHomeScreen : true,
    launchOnBoot: typeof app.launchOnBoot === 'boolean' ? app.launchOnBoot : false,
    keepAlive: typeof app.keepAlive === 'boolean' ? app.keepAlive : false,
    allowAccessibility: typeof app.allowAccessibility === 'boolean' ? app.allowAccessibility : false,
  };
  return withCustomization(parsed, { customLabel: app.customLabel, customIcon: app.customIcon });
}

export function parseManagedApps(value: unknown): ManagedApp[] {
  if (!Array.isArray(value)) return [];
  return value.map(parseManagedApp).filter((app): app is ManagedApp => app !== null);
}

/** Copy of the app with this custom name and icon; an empty or invalid one removes the field. */
export function withCustomization(
  app: ManagedApp,
  custom: { customLabel?: unknown; customIcon?: unknown },
): ManagedApp {
  const next: ManagedApp = { ...app };
  delete next.customLabel;
  delete next.customIcon;
  const customLabel = normalizeCustomLabel(custom.customLabel);
  const customIcon = normalizeCustomIcon(custom.customIcon);
  if (customLabel) next.customLabel = customLabel;
  if (customIcon) next.customIcon = customIcon;
  return next;
}

/** Name under a grid tile: the custom one, else what Android reports, else the cached name. */
export function gridAppLabel(app: ManagedApp, androidLabel?: string): string {
  return (
    normalizeCustomLabel(app.customLabel) ||
    androidLabel ||
    app.displayName ||
    app.packageName.split('.').pop() ||
    '?'
  );
}

/**
 * Create a new ManagedApp with sensible defaults.
 * By default, the app is shown on the home screen.
 */
export function createManagedApp(
  packageName: string,
  displayName: string,
  overrides?: Partial<ManagedApp>,
): ManagedApp {
  return {
    packageName,
    displayName,
    showOnHomeScreen: true,
    launchOnBoot: false,
    keepAlive: false,
    allowAccessibility: false,
    ...overrides,
  };
}

/**
 * Validate a package name format
 */
export function isValidPackageName(pkg: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(pkg);
}

/**
 * Copy of the list with the app at `index` moved by `delta` places (the
 * multi-app grid shows the apps in list order). Out of range: same list.
 */
export function moveManagedApp(apps: ManagedApp[], index: number, delta: number): ManagedApp[] {
  const to = index + delta;
  if (index < 0 || index >= apps.length || to < 0 || to >= apps.length) {
    return apps;
  }
  const next = [...apps];
  const [moved] = next.splice(index, 1);
  next.splice(to, 0, moved);
  return next;
}
