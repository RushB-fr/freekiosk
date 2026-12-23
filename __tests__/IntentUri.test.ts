/**
 * #149: Android intent: URIs. POST /api/url opens them natively (IntentUriLauncher.kt); MQTT goes
 * through ApiService's setUrl, and links in the page through the WebView, both via intentUri.ts.
 */
// A module of its own so the helpers do not collide with another test file's
export {};

const { NativeModules } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const mockOpenIntentUri = jest.fn();
jest.mock('../src/utils/KioskModule', () => ({
  __esModule: true,
  default: { openIntentUri: (...args: unknown[]) => mockOpenIntentUri(...args) },
}));

const AsyncStorage = require('@react-native-async-storage/async-storage');
const { isIntentUri, parseIntentUriResult, openIntentUri } = require('../src/utils/intentUri');
const { ApiService } = require('../src/utils/ApiService');
const { StorageService } = require('../src/utils/storage');
const { webViewOriginWhitelist } = require('../src/components/WebViewComponent');

const VLC =
  'intent://192.168.1.20:554/stream_01#Intent;action=android.intent.action.VIEW;scheme=rtsp;' +
  'launchFlags=0x10000000;component=org.videolan.vlc/org.videolan.vlc.StartActivity;end';

describe('isIntentUri', () => {
  it('recognises intent: URIs, whatever the case and leading spaces', () => {
    expect(isIntentUri(VLC)).toBe(true);
    expect(isIntentUri('intent:#Intent;package=com.example;end')).toBe(true);
    expect(isIntentUri('  INTENT://x#Intent;end')).toBe(true);
  });

  it('leaves every other address alone', () => {
    for (const v of ['https://example.com', 'http://intent.example', 'file:///x', 'myintent://x', '', null, undefined, 42]) {
      expect(isIntentUri(v)).toBe(false);
    }
  });
});

describe('parseIntentUriResult', () => {
  it('reads the native JSON answer', () => {
    expect(parseIntentUriResult('{"executed":true,"command":"openIntentUri","package":"org.videolan.vlc"}'))
      .toEqual({ executed: true, package: 'org.videolan.vlc', fallbackUrl: undefined, errorCode: undefined, error: undefined });
    expect(parseIntentUriResult('{"executed":false,"errorCode":"lock_task","error":"not allowed"}'))
      .toMatchObject({ executed: false, errorCode: 'lock_task', error: 'not allowed' });
  });

  it('keeps an http(s) fallback only', () => {
    expect(parseIntentUriResult({ executed: false, fallbackUrl: 'https://example.com/app' }).fallbackUrl)
      .toBe('https://example.com/app');
    expect(parseIntentUriResult({ executed: false, fallbackUrl: 'javascript:alert(1)' }).fallbackUrl).toBeUndefined();
    expect(parseIntentUriResult({ executed: false, fallbackUrl: 'file:///sdcard/x.html' }).fallbackUrl).toBeUndefined();
  });

  it('treats an unreadable answer as a failure', () => {
    for (const raw of ['not json', null, undefined, 3]) {
      expect(parseIntentUriResult(raw)).toMatchObject({ executed: false, errorCode: 'unavailable' });
    }
  });
});

describe('openIntentUri', () => {
  beforeEach(() => mockOpenIntentUri.mockReset());

  it('passes the URI and where it came from to the native side', async () => {
    mockOpenIntentUri.mockResolvedValue('{"executed":true,"package":"org.videolan.vlc"}');
    expect(await openIntentUri(VLC, true)).toMatchObject({ executed: true, package: 'org.videolan.vlc' });
    expect(mockOpenIntentUri).toHaveBeenCalledWith(VLC, true);
  });

  it('never throws', async () => {
    mockOpenIntentUri.mockRejectedValue(new Error('boom'));
    expect(await openIntentUri(VLC, false)).toMatchObject({ executed: false, errorCode: 'launch_failed', error: 'boom' });
  });
});

describe('setUrl with an intent: URI (MQTT)', () => {
  const onSetUrl = jest.fn();

  beforeEach(() => {
    mockOpenIntentUri.mockReset();
    onSetUrl.mockReset();
    (ApiService as any).callbacks = { onSetUrl };
  });

  it('starts the app and leaves the page alone', async () => {
    mockOpenIntentUri.mockResolvedValue('{"executed":true,"package":"org.videolan.vlc"}');
    const result = await ApiService.executeAction('setUrl', { url: VLC });
    expect(result).toEqual({ ok: true, result: { package: 'org.videolan.vlc' } });
    expect(mockOpenIntentUri).toHaveBeenCalledWith(VLC, false);
    expect(onSetUrl).not.toHaveBeenCalled();
  });

  it('loads the fallback when no app can open it', async () => {
    mockOpenIntentUri.mockResolvedValue('{"executed":false,"fallbackUrl":"https://example.com/get-the-app"}');
    const result = await ApiService.executeAction('setUrl', { url: VLC });
    expect(result.ok).toBe(true);
    expect(onSetUrl).toHaveBeenCalledWith('https://example.com/get-the-app');
  });

  it('fails with the native reason otherwise', async () => {
    mockOpenIntentUri.mockResolvedValue('{"executed":false,"errorCode":"lock_task","error":"Lock Mode is on"}');
    const result = await ApiService.executeAction('setUrl', { url: VLC });
    expect(result).toEqual({ ok: false, error: 'Lock Mode is on' });
    expect(onSetUrl).not.toHaveBeenCalled();
  });

  it('still loads a normal address in the page', async () => {
    const result = await ApiService.executeAction('setUrl', { url: 'https://example.com' });
    expect(result.ok).toBe(true);
    expect(onSetUrl).toHaveBeenCalledWith('https://example.com');
    expect(mockOpenIntentUri).not.toHaveBeenCalled();
  });
});

describe('links to apps in the page (allow_intent_links)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('lets intent: reach the page handler only when the setting is on', () => {
    expect(webViewOriginWhitelist(false, false)).toEqual(['http://*', 'https://*']);
    expect(webViewOriginWhitelist(false, true)).toEqual(['http://*', 'https://*', 'intent:*']);
    expect(webViewOriginWhitelist(true, true)).toContain('content://*');
    expect(webViewOriginWhitelist(true, true)).toContain('intent:*');
  });

  it('is off by default and stored under the key the ADB key allow_intent_links writes', async () => {
    expect(await StorageService.getAllowIntentLinks()).toBe(false);
    await StorageService.saveAllowIntentLinks(true);
    expect(await AsyncStorage.getItem('@kiosk_allow_intent_links')).toBe('true');
    expect(await StorageService.getAllowIntentLinks()).toBe(true);
  });

  it('goes through the config export and import', async () => {
    await StorageService.saveAllowIntentLinks(true);
    const exported: any = await StorageService.exportConfig();
    expect(exported.security.allowIntentLinks).toBe(true);

    await AsyncStorage.clear();
    await StorageService.importConfig(exported);
    expect(await StorageService.getAllowIntentLinks()).toBe(true);
  });

  it('is cleared by clearAll', async () => {
    await StorageService.saveAllowIntentLinks(true);
    await StorageService.clearAll();
    expect(await StorageService.getAllowIntentLinks()).toBe(false);
  });
});
