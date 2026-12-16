/**
 * A page on the error screen is retried as soon as Android reports a new default network (a VPN
 * coming up, Wi-Fi back), with a fresh WebView, instead of waiting for the next timed retry.
 * Reported on 2.1.0 with an always-on VPN: net::ERR_NETWORK_ACCESS_DENIED after boot.
 */
export {};

const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return { ...actual, useNavigation: () => ({ navigate: () => {} }) };
});

// Real English strings, so a missing key fails the test instead of printing the key.
jest.mock('react-i18next', () => {
  const en = require('../src/i18n/locales/en.json');
  const t = (key: string, vars: Record<string, string> = {}) => {
    const text = key.split('.').reduce((o: any, k: string) => (o ? o[k] : undefined), en);
    if (typeof text !== 'string') { return key; }
    return text.replace(/\{\{(\w+)\}\}/g, (_m: string, name: string) => String(vars[name]));
  };
  return { useTranslation: () => ({ t }) };
});

// The shared mock has no native methods; the error handlers call injectJavaScript on the ref.
jest.mock('react-native-webview', () => {
  const R = require('react');
  const { View } = require('react-native');
  const WebView = R.forwardRef((props: any, ref: any) => {
    R.useImperativeHandle(ref, () => ({ injectJavaScript: () => {}, reload: () => {} }));
    return R.createElement(View, props);
  });
  return { WebView, default: WebView };
});

const { NativeModules } = require('react-native');
const { DeviceEventEmitter } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};
NativeModules.NetworkWatchModule = { addListener: jest.fn(), removeListeners: jest.fn() };

const WebViewComponent = require('../src/components/WebViewComponent').default;

let renderer: any;

async function mount(props: Record<string, unknown> = {}) {
  act(() => {
    renderer = TestRenderer.create(
      React.createElement(WebViewComponent, { url: 'http://100.64.0.1:8000/arrive', autoReload: true, ...props }),
    );
  });
  for (let i = 0; i < 5; i++) { await act(async () => {}); }
}

const webViews = () => renderer.root.findAll((n: any) => typeof n.props.onError === 'function' && n.props.source);
const fail = () => act(() => {
  webViews()[0].props.onError({ nativeEvent: { code: -10, description: 'net::ERR_NETWORK_ACCESS_DENIED', url: 'http://100.64.0.1:8000/arrive' } });
});
const networkChanged = () => act(() => {
  DeviceEventEmitter.emit('freekioskDefaultNetworkChanged', { reason: 'available', vpn: true, validated: true });
});
const texts = (): string[] => renderer.root
  .findAll((n: any) => typeof n.type === 'string' && n.type === 'Text')
  .map((n: any) => [].concat(n.props.children).join(''));

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  act(() => { renderer?.unmount(); });
  renderer = undefined;
  jest.useRealTimers();
});

describe('retry when the network comes back', () => {
  it('retries a failed page one second after a new default network, not five', async () => {
    await mount();
    fail();
    expect(texts()).toContain('Loading Error');
    networkChanged();
    act(() => { jest.advanceTimersByTime(1000); });
    expect(texts()).not.toContain('Loading Error');
  });

  it('still retries on the timer when no network event comes', async () => {
    await mount();
    fail();
    act(() => { jest.advanceTimersByTime(4900); });
    expect(texts()).toContain('Loading Error');
    act(() => { jest.advanceTimersByTime(100); });
    expect(texts()).not.toContain('Loading Error');
  });

  it('leaves a page that loads fine alone', async () => {
    await mount();
    const before = webViews()[0];
    networkChanged();
    act(() => { jest.advanceTimersByTime(6000); });
    expect(webViews()[0]).toBe(before);
  });

  it('does nothing when Reload on Error is off', async () => {
    await mount({ autoReload: false });
    fail();
    networkChanged();
    act(() => { jest.advanceTimersByTime(6000); });
    expect(texts()).toContain('Loading Error');
  });
});
