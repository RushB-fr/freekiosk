/**
 * Setup QR code: a configuration read from a QR code at the first launch (see SetupWizardScreen).
 *
 * The QR code is made on the website (freekiosk.app/setup-qr/). It holds a small JSON object:
 *
 *   {"freekiosk":1,"url":"https://...","kiosk":true,"autoLaunch":true,"orientation":"auto",
 *    "brightness":60,"statusBar":false,"pin":"1234","apiKey":"...","expires":"2026-12-31T22:59:59Z"}
 *
 * Only `freekiosk` and `url` are required. Every other field is optional: what is missing is left
 * to the wizard (the PIN is asked on the device when the code does not carry one). Unknown fields
 * are ignored, so a newer website never breaks an older app, and a version this app does not know
 * is refused with a clear reason.
 *
 * The code is not signed: `expires` keeps an old printed code from configuring a tablet months
 * later, it is not a protection against someone who can edit a code. A code that carries a PIN or
 * an API key is a password on paper; the website says so next to the check boxes.
 */
import { isValidWizardPin, normalizeWizardUrl } from './setupWizard';

/**
 * The format versions this app reads. Version 2 adds the optional `settings` object (see
 * SETUP_QR_SETTINGS); a version-1 reader refuses a version-2 code, so nothing is half applied.
 */
export const SETUP_QR_VERSIONS: readonly number[] = [1, 2];

/** Largest payload read, in characters: a real code is far smaller, anything bigger is not ours. */
export const SETUP_QR_MAX_LENGTH = 2000;

export const SETUP_QR_ORIENTATIONS = ['auto', 'portrait', 'landscape', 'reverse_portrait', 'reverse_landscape'] as const;
export type SetupQrOrientation = (typeof SETUP_QR_ORIENTATIONS)[number];

/** Longest API key accepted; keys made by the app are 32 characters. */
const API_KEY_MAX = 128;

/**
 * The settings a version-2 code may carry in `settings`, named like the structured config the app
 * sends to the cloud (groups `general`, `display`, `security`; the iOS app maps the same names).
 * The ranges are the ones both platforms accept, so a code is never refused on one of them only.
 * Keep this list, the website's table and the iOS app in step (RushB-fr/freekiosk#460).
 */
export type SetupQrSettingSpec =
  | { path: string; kind: 'boolean' }
  | { path: string; kind: 'integer'; min: number; max: number }
  | { path: string; kind: 'enum'; values: readonly string[] };

export const SETUP_QR_SETTINGS: readonly SetupQrSettingSpec[] = [
  { path: 'general.autoReload', kind: 'boolean' },
  { path: 'general.hideErrorUrl', kind: 'boolean' },
  { path: 'general.alwaysLoadFromNetwork', kind: 'boolean' },
  { path: 'general.inactivityReturn.enabled', kind: 'boolean' },
  { path: 'general.inactivityReturn.delay', kind: 'integer', min: 5, max: 3600 },
  { path: 'display.pullToRefresh', kind: 'boolean' },
  { path: 'display.disableOverscroll', kind: 'boolean' },
  { path: 'display.zoom.level', kind: 'integer', min: 50, max: 200 },
  { path: 'display.zoom.mode', kind: 'enum', values: ['standard', 'fit'] },
  { path: 'display.zoom.disableUserZoom', kind: 'boolean' },
  { path: 'security.returnTapCount', kind: 'integer', min: 3, max: 10 },
  { path: 'security.returnTapTimeout', kind: 'integer', min: 1000, max: 5000 },
  { path: 'security.pinMaxAttempts', kind: 'integer', min: 3, max: 10 },
];

export type SetupQrSettingValue = boolean | number | string;

export interface SetupQrConfig {
  /** Page to show (already normalised: scheme added, checked against the blocked schemes). */
  url: string;
  /** Lock the device (kiosk mode) at the end of the setup. */
  kiosk?: boolean;
  /** Start FreeKiosk when the device boots. */
  autoLaunch?: boolean;
  orientation?: SetupQrOrientation;
  /** Default brightness, 0 to 100 (percent). */
  brightness?: number;
  /** Show the status bar. */
  statusBar?: boolean;
  /** The PIN to set; absent means "ask on the device". */
  pin?: string;
  /** REST API key; when present the REST API is enabled with this key. */
  apiKey?: string;
  /** Instant after which the code is refused (UTC, from the website). */
  expires?: string;
  /** Version 2: the settings of SETUP_QR_SETTINGS the code carries, by dotted path. */
  settings?: Record<string, SetupQrSettingValue>;
  /** Version 2: dotted paths in `settings` this app does not apply (iOS-only or newer settings). */
  unusedSettings?: string[];
}

export type SetupQrError =
  | 'notQr' // not a FreeKiosk code at all
  | 'version' // a FreeKiosk code of a version this app does not know
  | 'expired'
  | 'invalidUrl'
  | 'invalidField'; // a field is there but its value is not acceptable

export type SetupQrResult = { ok: true; config: SetupQrConfig } | { ok: false; error: SetupQrError; field?: string };

const fail = (error: SetupQrError, field?: string): SetupQrResult => ({ ok: false, error, field });

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Dotted paths of every value (not object) in `node`, to find the ones this app does not know. */
function leafPaths(node: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(node).flatMap(([key, value]) =>
    isPlainObject(value) ? leafPaths(value, `${prefix}${key}.`) : [`${prefix}${key}`],
  );
}

/** Reads `settings` of a version-2 code; the failing field is a dotted path. */
function parseSettings(raw: unknown): { settings: Record<string, SetupQrSettingValue>; unused: string[] } | string {
  if (!isPlainObject(raw)) return 'settings';
  const settings: Record<string, SetupQrSettingValue> = {};
  for (const spec of SETUP_QR_SETTINGS) {
    let value: unknown = raw;
    for (const part of spec.path.split('.')) {
      value = isPlainObject(value) ? value[part] : undefined;
    }
    if (value === undefined) continue;
    if (spec.kind === 'boolean') {
      if (typeof value !== 'boolean') return spec.path;
    } else if (spec.kind === 'integer') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < spec.min || value > spec.max) return spec.path;
    } else if (typeof value !== 'string' || !spec.values.includes(value)) {
      return spec.path;
    }
    settings[spec.path] = value as SetupQrSettingValue;
  }
  const known = new Set(SETUP_QR_SETTINGS.map((spec) => spec.path));
  return { settings, unused: leafPaths(raw).filter((path) => !known.has(path)) };
}

/** True when the code carries a secret (PIN or API key), to warn before applying it. */
export function carriesSecrets(config: SetupQrConfig): boolean {
  return config.pin !== undefined || config.apiKey !== undefined;
}

/**
 * Reads and checks the text of a scanned QR code. `now` is injectable for tests.
 * Nothing is applied here: the result is what the wizard shows for confirmation.
 */
export function parseSetupQr(raw: string, now: number = Date.now()): SetupQrResult {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > SETUP_QR_MAX_LENGTH) return fail('notQr');

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return fail('notQr');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return fail('notQr');
  const d = data as Record<string, unknown>;
  if (!('freekiosk' in d)) return fail('notQr');
  if (typeof d.freekiosk !== 'number' || !SETUP_QR_VERSIONS.includes(d.freekiosk)) return fail('version');

  if (d.expires !== undefined) {
    if (typeof d.expires !== 'string') return fail('invalidField', 'expires');
    const at = Date.parse(d.expires);
    if (Number.isNaN(at)) return fail('invalidField', 'expires');
    if (now > at) return fail('expired');
  }

  if (typeof d.url !== 'string') return fail('invalidUrl');
  const check = normalizeWizardUrl(d.url);
  if (!check.ok) return fail('invalidUrl');

  const config: SetupQrConfig = { url: check.url };

  for (const field of ['kiosk', 'autoLaunch', 'statusBar'] as const) {
    if (d[field] === undefined) continue;
    if (typeof d[field] !== 'boolean') return fail('invalidField', field);
    config[field] = d[field] as boolean;
  }

  if (d.orientation !== undefined) {
    if (typeof d.orientation !== 'string' || !(SETUP_QR_ORIENTATIONS as readonly string[]).includes(d.orientation)) {
      return fail('invalidField', 'orientation');
    }
    config.orientation = d.orientation as SetupQrOrientation;
  }

  if (d.brightness !== undefined) {
    if (typeof d.brightness !== 'number' || !Number.isFinite(d.brightness) || d.brightness < 0 || d.brightness > 100) {
      return fail('invalidField', 'brightness');
    }
    config.brightness = Math.round(d.brightness);
  }

  if (d.pin !== undefined) {
    if (typeof d.pin !== 'string' || !isValidWizardPin(d.pin)) return fail('invalidField', 'pin');
    config.pin = d.pin;
  }

  if (d.apiKey !== undefined) {
    if (typeof d.apiKey !== 'string' || d.apiKey.length < 8 || d.apiKey.length > API_KEY_MAX || /\s/.test(d.apiKey)) {
      return fail('invalidField', 'apiKey');
    }
    config.apiKey = d.apiKey;
  }

  if (typeof d.expires === 'string') config.expires = d.expires;

  // Only a version-2 code carries `settings`; in a version-1 code the field is unknown and ignored.
  if (d.freekiosk === 2 && d.settings !== undefined) {
    const parsed = parseSettings(d.settings);
    if (typeof parsed === 'string') return fail('invalidField', parsed);
    if (Object.keys(parsed.settings).length > 0) config.settings = parsed.settings;
    if (parsed.unused.length > 0) config.unusedSettings = parsed.unused;
  }

  return { ok: true, config };
}
