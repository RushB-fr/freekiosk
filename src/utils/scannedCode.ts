/**
 * The two kinds of QR code the first launch accepts, told apart before anything is applied:
 *
 * - a setup code made on freekiosk.app/setup-qr/: a JSON object with a `freekiosk` version key,
 *   read by setupQr.ts;
 * - a FreeKiosk Cloud enrollment code: the dashboard encodes the bare token (6 characters today,
 *   up to 32 in the server model). A structured payload, JSON `{url, token}` or `url|token`, is
 *   also accepted so a later code can carry the server address too.
 */
import { parseSetupQr } from './setupQr';
import type { SetupQrResult } from './setupQr';

export type CloudEnrollmentCode = { token: string; url?: string };

export type ScannedCode =
  | { kind: 'setup'; result: SetupQrResult }
  | { kind: 'cloud'; code: CloudEnrollmentCode }
  | { kind: 'unknown' };

const TOKEN = /^[A-Za-z0-9]{4,32}$/;
const HTTP_URL = /^https?:\/\/\S+$/i;

/** A cloud enrollment code, or null when the text is not one. */
export function parseCloudEnrollmentQr(raw: string): CloudEnrollmentCode | null {
  const data = typeof raw === 'string' ? raw.trim() : '';
  if (!data) return null;

  if (data.startsWith('{')) {
    let obj: unknown;
    try {
      obj = JSON.parse(data);
    } catch {
      return null;
    }
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return null;
    const o = obj as Record<string, unknown>;
    if ('freekiosk' in o) return null; // a setup code
    const token = typeof o.token === 'string' || typeof o.token === 'number' ? String(o.token).trim() : '';
    if (!TOKEN.test(token)) return null;
    const url = typeof o.url === 'string' && HTTP_URL.test(o.url.trim()) ? o.url.trim() : undefined;
    return url ? { token, url } : { token };
  }

  if (data.includes('|')) {
    const [url, token] = data.split('|').map((part) => part.trim());
    if (!HTTP_URL.test(url) || !TOKEN.test(token)) return null;
    return { token, url };
  }

  return TOKEN.test(data) ? { token: data } : null;
}

/** Which kind of code was scanned. A setup code is always checked by parseSetupQr, valid or not. */
export function classifyScannedCode(raw: string, now: number = Date.now()): ScannedCode {
  const cloud = parseCloudEnrollmentQr(raw);
  if (cloud) return { kind: 'cloud', code: cloud };

  const setup = parseSetupQr(typeof raw === 'string' ? raw.trim() : raw, now);
  // notQr: not a setup code at all, so neither kind. Any other error is a setup code with a problem.
  if (!setup.ok && setup.error === 'notQr') return { kind: 'unknown' };
  return { kind: 'setup', result: setup };
}
