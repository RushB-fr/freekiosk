/**
 * #149: Android `intent:` URIs, e.g.
 * `intent://cam:554/stream#Intent;scheme=rtsp;component=org.videolan.vlc/.StartActivity;end`.
 * They start an app instead of loading a page. Parsing, sanitizing and starting are native
 * (IntentUriLauncher.kt); this is the JS side for MQTT, the cloud and links in the page.
 * POST /api/url handles them natively without going through here.
 */
import KioskModule from './KioskModule';

export interface IntentUriResult {
  /** The app was started. */
  executed: boolean;
  /** The app that opens it, when known. */
  package?: string;
  /** No app can open it: load this http(s) address instead (S.browser_fallback_url). */
  fallbackUrl?: string;
  /** invalid_uri, no_app, own_app, lock_task, launch_failed, unavailable */
  errorCode?: string;
  error?: string;
}

/** True for an `intent:` URI, whatever its case and leading spaces. */
export const isIntentUri = (value: unknown): boolean =>
  typeof value === 'string' && /^\s*intent:/i.test(value);

/** The native answer (a JSON string) as an IntentUriResult; anything unreadable is a failure. */
export const parseIntentUriResult = (raw: unknown): IntentUriResult => {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { data = null; }
  }
  if (!data || typeof data !== 'object') {
    return { executed: false, errorCode: 'unavailable', error: 'No answer from the native side' };
  }
  const d = data as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : undefined);
  const fallbackUrl = str(d.fallbackUrl);
  return {
    executed: d.executed === true,
    package: str(d.package),
    // Same rule as the native side: only an http(s) fallback is ever loaded
    fallbackUrl: fallbackUrl && /^https?:\/\//i.test(fallbackUrl) ? fallbackUrl : undefined,
    errorCode: str(d.errorCode),
    error: str(d.error),
  };
};

/** Opens [uri] natively. Never throws. */
export const openIntentUri = async (uri: string, fromWebPage: boolean): Promise<IntentUriResult> => {
  if (typeof KioskModule?.openIntentUri !== 'function') {
    return { executed: false, errorCode: 'unavailable', error: 'Intent URIs are not supported here' };
  }
  try {
    return parseIntentUriResult(await KioskModule.openIntentUri(uri, fromWebPage));
  } catch (e) {
    return { executed: false, errorCode: 'launch_failed', error: String((e as Error)?.message ?? e) };
  }
};
