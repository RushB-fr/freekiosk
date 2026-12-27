/**
 * The Basic Auth password sits in the Keystore, which is slow on cheap devices and can throw
 * on broken ones (#258). Without a username the password is never used, so startup must not
 * read it.
 */
export {};

const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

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
const Keychain = require('react-native-keychain');
const { StorageService } = require('../src/utils/storage');
const KioskScreen = require('../src/screens/KioskScreen').default;

const K = StorageService.KEYS;
const BASIC_AUTH_SERVICE = 'freekiosk_basic_auth_password';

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

async function mount() {
  act(() => { renderer = TestRenderer.create(React.createElement(KioskScreen, { navigation })); });
  for (const cb of listeners.focus ?? []) { await act(async () => { await cb(); }); }
  for (let i = 0; i < 20; i++) { await act(async () => {}); }
}

const basicAuthReads = () =>
  (Keychain.getGenericPassword as jest.Mock).mock.calls.filter(
    ([options]: [{ service?: string } | undefined]) => options?.service === BASIC_AUTH_SERVICE,
  ).length;

beforeEach(async () => {
  jest.useFakeTimers();
  listeners = {};
  (Keychain.getGenericPassword as jest.Mock).mockClear();
  await store.clear();
  await store.multiSet([
    [K.URL, 'https://example.com'],
    [K.DISPLAY_MODE, 'webview'],
    [K.PAUSE_WEB_MEDIA_WHEN_HIDDEN, 'false'], // the WebView stand-in cannot inject scripts
  ]);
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

describe('KioskScreen startup and the Basic Auth password', () => {
  it('does not read the Keystore when no Basic Auth username is set', async () => {
    await mount();
    expect(basicAuthReads()).toBe(0);
  });

  it('reads the password when a username is set', async () => {
    await store.setItem(K.HTTP_BASIC_AUTH_USERNAME, 'kiosk');
    await mount();
    expect(basicAuthReads()).toBe(1);
  });

  // #535: the server answers 401 to a first request sent without the credential.
  it('does not load the page before the password is read', async () => {
    await store.setItem(K.HTTP_BASIC_AUTH_USERNAME, 'kiosk');
    let resolveRead: (value: unknown) => void = () => {};
    const read = Keychain.getGenericPassword as jest.Mock;
    const original = read.getMockImplementation()!;
    read.mockImplementation((options?: { service?: string }) =>
      options?.service === BASIC_AUTH_SERVICE
        ? new Promise(resolve => { resolveRead = resolve; })
        : original(options),
    );

    // Not mount(): it waits for loadSettings(), which is waiting for the read.
    act(() => { renderer = TestRenderer.create(React.createElement(KioskScreen, { navigation })); });
    act(() => { listeners.focus?.forEach(cb => { cb(); }); });
    for (let i = 0; i < 20; i++) { await act(async () => {}); }
    const page = () => renderer.root.findAll(
      (node: any) => node.type === 'View' && node.props.source?.uri === 'https://example.com',
    );
    expect(page()).toHaveLength(0);

    await act(async () => { resolveRead({ username: 'kiosk', password: 'secret' }); });
    for (let i = 0; i < 20; i++) { await act(async () => {}); }

    expect(page()).toHaveLength(1);
    expect(page()[0].props.basicAuthCredential).toEqual({ username: 'kiosk', password: 'secret' });
    read.mockImplementation(original);
  });
});
