/**
 * Nothing is asked at launch any more (#499): the wizard asks, right after the page address,
 * whether the page itself uses the camera, the microphone or the location, and requests only the
 * ticked ones, while Android can still show its prompt (it cannot once the kiosk is pinned).
 */
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../src/components/Icon', () => 'Icon');
jest.mock('../src/components/QrScannerModal', () => 'QrScannerModal');
jest.mock('../src/utils/runtimePermissions', () => ({
  askPermissions: jest.fn(() => Promise.resolve(true)),
}));

import SetupWizardScreen from '../src/screens/SetupWizardScreen';
import { askPermissions } from '../src/utils/runtimePermissions';

const asked = askPermissions as jest.Mock;
type R = ReactTestRenderer.ReactTestRenderer;

const texts = (r: R): string[] => r.root.findAllByType(Text).map((n) => [].concat(n.props.children).join(''));

const pressTitle = async (r: R, title: string) => {
  const nodes = r.root.findAll((n) => n.props.title === title && typeof n.props.onPress === 'function');
  expect(nodes.length).toBeGreaterThan(0);
  await act(async () => nodes[0].props.onPress());
};

const pressTestId = async (r: R, id: string) => {
  const nodes = r.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function');
  expect(nodes.length).toBeGreaterThan(0);
  await act(async () => nodes[0].props.onPress());
};

/** Welcome > Set up > a valid address > Next: the page step. */
const toPageStep = async (): Promise<R> => {
  let r!: R;
  await act(async () => {
    r = ReactTestRenderer.create(<SetupWizardScreen navigation={{ reset: jest.fn(), navigate: jest.fn() } as any} />);
  });
  await pressTitle(r, 'setup.welcome.start');
  const input = r.root.findAll((n) => n.props.label === 'setup.url.label' && typeof n.props.onChangeText === 'function');
  await act(async () => input[0].props.onChangeText('https://example.com'));
  await pressTitle(r, 'setup.next');
  expect(texts(r)).toContain('setup.page.title');
  return r;
};

describe('First launch: what the page needs', () => {
  beforeEach(() => asked.mockClear());

  it('asks nothing when nothing is ticked, and goes on to the PIN', async () => {
    const r = await toPageStep();
    await pressTitle(r, 'setup.next');

    expect(asked).not.toHaveBeenCalled();
    expect(texts(r)).toContain('setup.pin.titleChoose');
  });

  it('asks only for what is ticked, then goes on to the PIN', async () => {
    const r = await toPageStep();
    await pressTestId(r, 'setup-page-camera');
    await pressTestId(r, 'setup-page-location');
    await pressTestId(r, 'setup-page-location'); // unticked again
    await pressTestId(r, 'setup-page-microphone');

    await pressTitle(r, 'setup.page.allow');

    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledWith('camera', 'microphone');
    expect(texts(r)).toContain('setup.pin.titleChoose');
  });

  it('goes on even when Android refuses', async () => {
    asked.mockResolvedValueOnce(false);
    const r = await toPageStep();
    await pressTestId(r, 'setup-page-camera');
    await pressTitle(r, 'setup.page.allow');

    expect(texts(r)).toContain('setup.pin.titleChoose');
  });
});
