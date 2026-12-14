/**
 * #475: "Clear Cache on Return" (now "Reset the session on return") was saved but never read
 * by the inactivity timer. On return it must wipe the WebView session the way the Session
 * Reset button does, and leave it alone when the setting is off. On the start page it wipes
 * only after a tap, so an untouched page is not reloaded every time the delay runs out.
 */
// A module of its own so the helpers do not collide with another test file's
export {};

const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;
const { NativeModules } = require('react-native');

// KioskScreen reads HttpServerModule once at import: give it a spy before requiring it.
const clearWebViewSession = jest.fn(() => Promise.resolve(true));
const httpServerStub = NativeModules.HttpServerModule;
NativeModules.HttpServerModule = new Proxy({}, {
  get: (_t, prop) => (prop === 'clearWebViewSession' ? clearWebViewSession : httpServerStub[prop]),
});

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

const AsyncStorageModule = require('@react-native-async-storage/async-storage');
const store = AsyncStorageModule.default ?? AsyncStorageModule;
const { StorageService } = require('../src/utils/storage');
const KioskScreen = require('../src/screens/KioskScreen').default;

const K = StorageService.KEYS;
const START = 'https://example.com';
const DELAY_S = 10;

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

let renderer: any;

const settle = async () => { for (let i = 0; i < 20; i++) { await act(async () => {}); } };
const advance = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); };

async function mount() {
  act(() => { renderer = TestRenderer.create(React.createElement(KioskScreen, { navigation })); });
  for (const cb of listeners.focus ?? []) { await act(async () => { await cb(); }); }
  await settle();
}

const pageWebView = () =>
  renderer.root.findAll((n: any) => typeof n.props.onUserInteraction === 'function'
    && typeof n.props.onPageNavigated === 'function')[0];
const navigateTo = (url: string) => act(async () => { pageWebView().props.onPageNavigated(url); });
const tap = () => act(async () => { await pageWebView().props.onUserInteraction({ isTap: true, x: 10, y: 10 }); });

async function setUp(clearOnReturn: boolean) {
  await store.multiSet([
    [K.URL, START],
    [K.DISPLAY_MODE, 'webview'],
    [K.INACTIVITY_RETURN_ENABLED, 'true'],
    [K.INACTIVITY_RETURN_DELAY, String(DELAY_S)],
    [K.INACTIVITY_RETURN_CLEAR_CACHE, String(clearOnReturn)],
    [K.INACTIVITY_RETURN_SCROLL_TOP, 'false'], // the WebView stand-in cannot inject scripts
    [K.PAUSE_WEB_MEDIA_WHEN_HIDDEN, 'false'],
  ]);
  await mount();
}

beforeEach(async () => {
  jest.useFakeTimers();
  listeners = {};
  clearWebViewSession.mockClear();
  await store.clear();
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

describe('Inactivity return with "Reset the session on return" (#475)', () => {
  it('wipes the session before going back to the start page', async () => {
    await setUp(true);
    await navigateTo('https://example.com/account');
    await advance(DELAY_S * 1000);
    expect(clearWebViewSession).toHaveBeenCalledTimes(1);
  });

  it('does not wipe anything when the setting is off', async () => {
    await setUp(false);
    await navigateTo('https://example.com/account');
    await advance(DELAY_S * 1000);
    expect(clearWebViewSession).not.toHaveBeenCalled();
  });

  it('on the start page, wipes only after someone tapped it', async () => {
    await setUp(true);
    await advance(DELAY_S * 1000);
    expect(clearWebViewSession).not.toHaveBeenCalled();

    await tap();
    await advance(DELAY_S * 1000);
    expect(clearWebViewSession).toHaveBeenCalledTimes(1);

    // Untouched since that wipe: the next delay leaves the page alone
    await advance(3000 + DELAY_S * 1000);
    expect(clearWebViewSession).toHaveBeenCalledTimes(1);
  });
});
