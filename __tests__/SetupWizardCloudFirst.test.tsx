/**
 * The first launch puts FreeKiosk Cloud forward and the QR scan in a corner:
 * - "Connect to FreeKiosk Cloud" opens Advanced > Cloud at once, with no PIN to choose or type;
 * - the corner icon explains the two kinds of code, then one scanner reads both;
 * - a cloud code goes straight to the enrollment, a setup code to its summary.
 */
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../src/components/Icon', () => 'Icon');
// The scanner is a camera: keep its props so a test can hand it a scanned text.
jest.mock('../src/components/QrScannerModal', () => 'QrScannerModal');

import SetupWizardScreen from '../src/screens/SetupWizardScreen';
import { hasSettingsAccess, revokeSettingsAccess } from '../src/utils/authState';

const render = async () => {
  const navigation = { reset: jest.fn(), navigate: jest.fn() };
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<SetupWizardScreen navigation={navigation as any} />);
  });
  return { renderer, navigation };
};

const texts = (renderer: ReactTestRenderer.ReactTestRenderer): string[] =>
  renderer.root.findAllByType(Text).map((n) => [].concat(n.props.children).join(''));

const pressTitle = async (renderer: ReactTestRenderer.ReactTestRenderer, title: string) => {
  const nodes = renderer.root.findAll((n) => n.props.title === title && typeof n.props.onPress === 'function');
  expect(nodes.length).toBeGreaterThan(0);
  await act(async () => nodes[0].props.onPress());
};

const openScanner = async (renderer: ReactTestRenderer.ReactTestRenderer) => {
  const corner = renderer.root.findAll((n) => n.props.testID === 'setup-scan-corner' && typeof n.props.onPress === 'function');
  // The touchable and its host view both carry the testID.
  expect(corner.length).toBeGreaterThan(0);
  await act(async () => corner[0].props.onPress());
};

const scan = async (renderer: ReactTestRenderer.ReactTestRenderer, raw: string) => {
  const scanner = renderer.root.findByType('QrScannerModal' as any);
  await act(async () => scanner.props.onScanned(raw));
};

describe('First launch: cloud first, QR in a corner', () => {
  beforeEach(() => revokeSettingsAccess());

  it('no longer offers the setup QR as a main button', async () => {
    const { renderer } = await render();
    expect(renderer.root.findAll((n) => n.props.title === 'setup.welcome.scanQr')).toHaveLength(0);
    expect(renderer.root.findAll((n) => n.props.testID === 'setup-scan-corner')).not.toHaveLength(0);
  });

  it('opens Advanced > Cloud at once, with the settings unlocked and no PIN step', async () => {
    const { renderer, navigation } = await render();

    await pressTitle(renderer, 'setup.welcome.cloudConnect');

    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Settings', params: { initialTab: 'advanced', cloudToken: undefined, cloudUrl: undefined } }],
    });
    expect(hasSettingsAccess()).toBe(true);
    expect(texts(renderer)).not.toContain('setup.pin.titleChoose');
  });

  it('explains both kinds of code before opening the camera', async () => {
    const { renderer } = await render();
    await openScanner(renderer);
    const shown = texts(renderer);
    expect(shown).toContain('setup.scan.setupTitle');
    expect(shown).toContain('setup.scan.cloudTitle');
  });

  it('takes a scanned cloud code straight to the enrollment', async () => {
    const { renderer, navigation } = await render();
    await openScanner(renderer);

    await scan(renderer, 'A1B2C3');

    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Settings', params: { initialTab: 'advanced', cloudToken: 'A1B2C3', cloudUrl: undefined } }],
    });
    expect(hasSettingsAccess()).toBe(true);
  });

  it('shows the summary of a scanned setup code, as before', async () => {
    const { renderer, navigation } = await render();
    await openScanner(renderer);

    await scan(renderer, '{"freekiosk":1,"url":"https://example.com"}');

    expect(texts(renderer)).toContain('setup.qr.title');
    expect(navigation.reset).not.toHaveBeenCalled();
  });

  it('says so when a code is neither kind', async () => {
    const { renderer, navigation } = await render();
    await openScanner(renderer);

    await scan(renderer, 'hello world');

    expect(texts(renderer)).toContain('setup.scan.unknown');
    expect(navigation.reset).not.toHaveBeenCalled();
    expect(hasSettingsAccess()).toBe(false);
  });
});
