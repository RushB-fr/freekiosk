/**
 * Web page zoom (#188): the injected script sets a scaled mobile viewport below 100% in both modes
 * (#382) and above 100% in 'fit' mode (#439), so 100vh stays the screen height. 'standard' above
 * 100% zooms <html>. The zoom block of the injected script is run against a minimal document.
 */
export {};

const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return { ...actual, useNavigation: () => ({ navigate: () => {} }) };
});

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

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
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const WebViewComponent = require('../src/components/WebViewComponent').default;

async function runZoom(zoomLevel: number, zoomMode: string) {
  let renderer: any;
  act(() => {
    renderer = TestRenderer.create(
      React.createElement(WebViewComponent, { url: 'http://10.0.2.2:9201/', autoReload: false, zoomLevel, zoomMode }),
    );
  });
  for (let i = 0; i < 5; i++) { await act(async () => {}); }
  const script: string = renderer.root.findAll((n: any) => n.props.source && n.props.injectedJavaScript)[0]
    .props.injectedJavaScript;
  const block = script.slice(script.indexOf('// ===== Web page zoom'), script.indexOf('// Ensure storage'));

  let meta: { content?: string } | null = null;
  const html = { style: {} as Record<string, string>, appendChild: () => {} };
  const body = { style: {} as Record<string, string> };
  const document = {
    readyState: 'complete',
    documentElement: html,
    body,
    head: { appendChild: (el: any) => { meta = el; } },
    querySelector: () => meta,
    createElement: () => {
      const attrs: Record<string, string> = {};
      return { setAttribute: (k: string, v: string) => { attrs[k] = v; }, getAttribute: (k: string) => attrs[k], attrs };
    },
    addEventListener: () => {},
  };
  const window = { addEventListener: () => {} };
  const screen = { width: 960 };
  // eslint-disable-next-line no-new-func -- runs the injected script the way the page would
  new Function('document', 'window', 'screen', block)(document, window, screen);
  return { viewport: (meta as any)?.attrs.content, htmlZoom: html.style.zoom, bodyZoom: body.style.zoom };
}

test("'fit' above 100% narrows the viewport instead of zooming the body (#439)", async () => {
  const r = await runZoom(115, 'fit');
  expect(r.viewport).toBe('width=835, initial-scale=1.15, minimum-scale=1.15');
  expect(r.bodyZoom).toBeUndefined();
  expect(r.htmlZoom).toBeUndefined();
});

test("'standard' above 100% zooms <html>", async () => {
  const r = await runZoom(150, 'standard');
  expect(r.htmlZoom).toBe('1.5');
  expect(r.viewport).toBeUndefined();
});

test('below 100% both modes widen the viewport (#382)', async () => {
  for (const mode of ['standard', 'fit']) {
    const r = await runZoom(50, mode);
    expect(r.viewport).toBe('width=1920, initial-scale=0.5, minimum-scale=0.5');
    expect(r.htmlZoom).toBeUndefined();
  }
});

test('100% touches nothing', async () => {
  expect(await runZoom(100, 'fit')).toEqual({ viewport: undefined, htmlZoom: undefined, bodyZoom: undefined });
});
