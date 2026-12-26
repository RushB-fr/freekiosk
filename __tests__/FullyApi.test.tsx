/**
 * The opt-in subset of Fully Kiosk Browser's window.fully: what the page gets, which messages
 * are accepted, and what they do to the screensaver.
 */
export {};

const vm = require('vm');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;
const { StyleSheet } = require('react-native');

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  const R = require('react');
  return {
    ...actual,
    useIsFocused: () => true,
    useNavigation: () => ({ addListener: () => () => {}, navigate: () => {} }),
    useFocusEffect: (effect: () => void | (() => void)) => { R.useEffect(effect, [effect]); },
  };
});

// The shared stub makes a new function on every access, so its calls cannot be counted
jest.mock('../src/utils/KioskModule', () => {
  const { NativeModules } = require('react-native');
  const own: Record<string, unknown> = {
    isScreenOn: jest.fn(() => Promise.resolve(true)),
    turnScreenOn: jest.fn(() => Promise.resolve(true)),
    turnScreenOff: jest.fn(() => Promise.resolve(true)),
  };
  return {
    __esModule: true,
    default: new Proxy(own, { get: (target, prop: string) => target[prop] ?? NativeModules.KioskModule[prop] }),
  };
});

const AsyncStorageModule = require('@react-native-async-storage/async-storage');
const store = AsyncStorageModule.default ?? AsyncStorageModule;
const { StorageService } = require('../src/utils/storage');
const { fullyApiScript, fullyStateScript, parseFullyCommand } = require('../src/utils/fullyApi');
const KioskScreen = require('../src/screens/KioskScreen').default;
const KioskModule = require('../src/utils/KioskModule').default;
const RNBrightness = require('../src/utils/BrightnessModule').default;
const K = StorageService.KEYS;

/** Runs a document-start script as a page would see it; returns its window and what it posted. */
function loadPage(script: string, frame = false) {
  const posted: string[] = [];
  const window: any = {
    devicePixelRatio: 1.5,
    screen: { width: 800, height: 533.33, orientation: { angle: 90 } },
    ReactNativeWebView: { postMessage: (message: string) => posted.push(message) },
  };
  window.top = frame ? {} : window;
  vm.runInNewContext(script, { window, navigator: { userAgent: 'Mozilla/5.0 Chrome/125.0.6422.3 Safari' } });
  return { window, posted, run: (js: string) => vm.runInNewContext(js, { window }) };
}

describe('window.fully', () => {
  const script = fullyApiScript('secret', '9', { screenOn: true, brightness: 0.5 });

  it('answers the getters at once', () => {
    const { fully } = loadPage(script).window;
    expect(fully.getDisplayWidth()).toBe(1200);
    expect(fully.getDisplayHeight()).toBe(800);
    expect(fully.getScreenOrientation()).toBe(90);
    expect(fully.getScreenBrightness()).toBe(128);
    expect(fully.getAndroidVersion()).toBe('9');
    expect(fully.getWebviewVersion()).toBe('125.0.6422.3');
    expect(fully.getStringSetting('screensaverBrightness')).toBe('');
    expect(fully.getBooleanSetting('screensaverDaydream')).toBe('false');
  });

  it('answers with the state FreeKiosk pushes', () => {
    const { window, run } = loadPage(script);
    expect(window.fully.getScreenOn()).toBe(true);
    run(fullyStateScript({ screenOn: false, brightness: 1 }));
    expect(window.fully.getScreenOn()).toBe(false);
    expect(window.fully.getScreenBrightness()).toBe(255);
  });

  it('clamps the brightness and refuses one that is not a number', () => {
    const { window, posted } = loadPage(script);
    window.fully.setScreenBrightness(51);
    window.fully.setScreenBrightness(999);
    window.fully.setScreenBrightness('dark');
    expect(posted.map(message => parseFullyCommand(JSON.parse(message), 'secret'))).toEqual([
      { command: 'setScreenBrightness', level: 0.2 }, { command: 'setScreenBrightness', level: 1 }, null,
    ]);
  });

  it('is missing in a frame', () => {
    expect(loadPage(script, true).window.fully).toBeUndefined();
  });

  it('posts commands that only the right token gets through', () => {
    const { window, posted } = loadPage(script);
    window.fully.startScreensaver();
    window.fully.stopScreensaver();
    window.fully.showToast('Hi');
    window.fully.setStringSetting('screensaverBrightness', '0');
    const messages = posted.map(message => JSON.parse(message));
    expect(messages.map(m => parseFullyCommand(m, 'secret'))).toEqual([
      { command: 'startScreensaver' }, { command: 'stopScreensaver' }, { command: 'showToast', text: 'Hi' },
    ]);
    expect(parseFullyCommand(messages[0], 'other')).toBeNull();
    expect(parseFullyCommand({ ...messages[0], command: 'reboot' }, 'secret')).toBeNull();
  });
});

describe('the setting', () => {
  beforeEach(() => store.clear());

  it('is off by default and goes through the config export and import', async () => {
    expect(await StorageService.getFullyApiEnabled()).toBe(false);
    await StorageService.saveFullyApiEnabled(true);
    expect(await store.getItem('@kiosk_fully_api_enabled')).toBe('true');
    const exported = await StorageService.exportConfig();
    await store.clear();
    await StorageService.importConfig(exported);
    expect(await StorageService.getFullyApiEnabled()).toBe(true);
  });
});

describe('KioskScreen', () => {
  let renderer: any;
  let listeners: Record<string, Array<() => unknown>> = {};
  const navigation = {
    addListener: (event: string, cb: () => unknown) => {
      (listeners[event] ??= []).push(cb);
      return () => { listeners[event] = listeners[event].filter(l => l !== cb); };
    },
    navigate: jest.fn(),
    reset: jest.fn(),
    isFocused: () => true,
  };

  async function mount(enabled: boolean) {
    await store.clear();
    await store.multiSet([
      [K.URL, 'https://example.com'],
      [K.DISPLAY_MODE, 'webview'],
      [K.SCREENSAVER_ENABLED, 'false'],
      [K.PAUSE_WEB_MEDIA_WHEN_HIDDEN, 'false'], // the WebView stand-in cannot inject scripts
      [K.FULLY_API_ENABLED, String(enabled)],
    ]);
    act(() => { renderer = TestRenderer.create(React.createElement(KioskScreen, { navigation })); });
    for (const cb of listeners.focus ?? []) { await act(async () => { await cb(); }); }
    for (let i = 0; i < 20; i++) { await act(async () => {}); }
  }

  const webView = () => renderer.root.findAll(
    (n: any) => n.props.onMessage && 'injectedJavaScriptBeforeContentLoadedForMainFrameOnly' in n.props)[0];
  const send = (data: string) =>
    act(async () => { await webView().props.onMessage({ nativeEvent: { data, url: 'https://example.com' } }); });
  const overlay = () => renderer.root.findAll((n: any) =>
    typeof n.type === 'string' && StyleSheet.flatten(n.props.style)?.zIndex === 1000);

  beforeEach(() => {
    jest.useFakeTimers();
    KioskModule.turnScreenOn.mockClear();
    KioskModule.turnScreenOff.mockClear();
    listeners = {};
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    act(() => { renderer?.unmount(); });
    renderer = null;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('starts and stops the screensaver for the page, with the automatic one off', async () => {
    await mount(true);
    const { window, posted } = loadPage(webView().props.injectedJavaScriptBeforeContentLoaded);
    window.fully.startScreensaver();
    window.fully.stopScreensaver();

    await send(posted[0]);
    expect(overlay().length).toBeGreaterThan(0);
    await send(posted[1]);
    expect(overlay()).toHaveLength(0);
    expect(await StorageService.getScreensaverEnabled()).toBe(false);
  });

  /** Calls window.fully in the page and hands what it posted to the app. */
  const call = async (method: string, ...args: unknown[]) => {
    const { window, posted } = loadPage(webView().props.injectedJavaScriptBeforeContentLoaded);
    window.fully[method](...args);
    for (const message of posted) await send(message);
  };
  const read = (getter: string) =>
    loadPage(webView().props.injectedJavaScriptBeforeContentLoaded).window.fully[getter]();

  it('turns the screen off, keeps it dark, and wakes it on a touch', async () => {
    const level = jest.spyOn(RNBrightness, 'setBrightnessLevel').mockResolvedValue(undefined);
    await mount(true);
    await call('turnScreenOff');
    expect(KioskModule.turnScreenOff).toHaveBeenCalledTimes(1);
    expect(read('getScreenOn')).toBe(false);

    level.mockClear();
    await call('setScreenBrightness', 51);
    expect(level).not.toHaveBeenCalled();

    await send(JSON.stringify({ type: 'FIVE_TAP_CLICK', x: 1, y: 1 }));
    expect(level).toHaveBeenLastCalledWith(0.2);
    expect(read('getScreenOn')).toBe(true);
  });

  it('turns the screen on again for the page', async () => {
    await mount(true);
    await call('turnScreenOff');
    await call('turnScreenOn');
    expect(KioskModule.turnScreenOn).toHaveBeenCalledTimes(1);
    expect(read('getScreenOn')).toBe(true);
  });

  it('sets the brightness without storing it', async () => {
    const level = jest.spyOn(RNBrightness, 'setBrightnessLevel').mockResolvedValue(undefined);
    await mount(true);
    const stored = await StorageService.getDefaultBrightness();
    await call('setScreenBrightness', 51);
    expect(level).toHaveBeenLastCalledWith(0.2);
    expect(read('getScreenBrightness')).toBe(51);
    expect(await StorageService.getDefaultBrightness()).toBe(stored);
  });

  it('ignores a message without the token', async () => {
    await mount(true);
    await send(JSON.stringify({ type: 'FULLY_API', command: 'startScreensaver' }));
    expect(overlay()).toHaveLength(0);
  });

  it('gives the page nothing while the setting is off', async () => {
    await mount(false);
    expect(webView().props.injectedJavaScriptBeforeContentLoaded).toBeUndefined();
  });
});
