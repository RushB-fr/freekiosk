import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {WebView} from 'react-native-webview';
import WebViewComponent from '../src/components/WebViewComponent';

jest.mock('@react-navigation/native', () => ({useNavigation: () => ({})}));
jest.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}));

test('Web NFC follows the configured origin, opt-in and kiosk visibility', async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  const url = 'https://EXAMPLE.org:8443/kiosk?query=private';
  const render = async (props: Partial<React.ComponentProps<typeof WebViewComponent>>) => {
    await act(async () => {
      const element = <WebViewComponent url={url} autoReload={false} {...props} />;
      if (tree) tree.update(element);
      else tree = TestRenderer.create(element);
    });
    return tree.root.findByType(WebView).props;
  };

  expect((await render({})).nativeID).toBeUndefined();
  for (const address of ['http://example.org/', 'file:///test.html', 'https://*.example.org/', 'https://user@example.org/']) {
    expect((await render({url: address, webNfcEnabled: true})).nativeID).toBeUndefined();
  }
  const active = await render({webNfcEnabled: true});
  expect(active.nativeID).toBe('web-nfc:active:https://example.org:8443');
  expect(active.mixedContentMode).toBe('never');
  for (const hidden of [{inactive: true}, {webNfcPaused: true}]) {
    expect((await render({webNfcEnabled: true, ...hidden})).nativeID)
      .toBe('web-nfc:paused:https://example.org:8443');
  }
  expect((await render({webNfcEnabled: false})).mixedContentMode).toBe('always');
  await act(async () => tree.unmount());
});
