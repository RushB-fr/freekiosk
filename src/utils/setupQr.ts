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

/** The only format version this app reads. */
export const SETUP_QR_VERSION = 1;

/** Largest payload read, in characters: a real code is far smaller, anything bigger is not ours. */
export const SETUP_QR_MAX_LENGTH = 2000;

export const SETUP_QR_ORIENTATIONS = ['auto', 'portrait', 'landscape', 'reverse_portrait', 'reverse_landscape'] as const;
export type SetupQrOrientation = (typeof SETUP_QR_ORIENTATIONS)[number];

/** Longest API key accepted; keys made by the app are 32 characters. */
const API_KEY_MAX = 128;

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
}

export type SetupQrError =
  | 'notQr' // not a FreeKiosk code at all
  | 'version' // a FreeKiosk code of a version this app does not know
  | 'expired'
  | 'invalidUrl'
  | 'invalidField'; // a field is there but its value is not acceptable

export type SetupQrResult = { ok: true; config: SetupQrConfig } | { ok: false; error: SetupQrError; field?: string };

const fail = (error: SetupQrError, field?: string): SetupQrResult => ({ ok: false, error, field });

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
  if (d.freekiosk !== SETUP_QR_VERSION) return fail('version');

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

  return { ok: true, config };
}
