/**
 * At the first launch nothing is a kiosk yet, so the wizard must not trap anyone:
 * - the status and navigation bars are shown while it is on screen and hidden when it leaves;
 * - Back on the welcome screen leaves the app (the handler lets it through), and still goes one
 *   step back further in.
 */
import React from 'react';
import { BackHandler, NativeModules } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../src/components/Icon', () => 'Icon');
jest.mock('../src/components/QrScannerModal', () => 'QrScannerModal');

const setSystemBarsVisible = jest.fn(() => Promise.resolve(true));
// The screen reads NativeModules.KioskModule when it is loaded, so the stub goes in first.
NativeModules.KioskModule = new Proxy(
  { setSystemBarsVisible },
  {
    get: (target: Record<string, unknown>, prop) =>
      prop in target ? target[prop as string] : jest.fn(() => Promise.resolve(null)),
  },
);
const SetupWizardScreen = require('../src/screens/SetupWizardScreen').default;

const backHandlers: Array<() => boolean> = [];
jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
  backHandlers.push(handler as () => boolean);
  return { remove: () => backHandlers.splice(backHandlers.indexOf(handler as () => boolean), 1) } as any;
});
const pressBack = (): boolean => backHandlers[backHandlers.length - 1]();

const render = async () => {
  const navigation = { reset: jest.fn(), navigate: jest.fn() };
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<SetupWizardScreen navigation={navigation as any} />);
  });
  return renderer;
};

describe('First launch wizard does not trap the user', () => {
  beforeEach(() => setSystemBarsVisible.mockClear());

  it('shows the system bars while on screen and hides them when it leaves', async () => {
    const renderer = await render();
    expect(setSystemBarsVisible).toHaveBeenLastCalledWith(true);

    await act(async () => renderer.unmount());
    expect(setSystemBarsVisible).toHaveBeenLastCalledWith(false);
  });

  it('lets Back leave the app from the welcome screen', async () => {
    const renderer = await render();
    expect(pressBack()).toBe(false);
    await act(async () => renderer.unmount());
  });

  it('still goes one step back further in', async () => {
    const renderer = await render();
    const start = renderer.root.findAll((n) => n.props.title === 'setup.welcome.start' && typeof n.props.onPress === 'function');
    expect(start.length).toBeGreaterThan(0);
    await act(async () => start[0].props.onPress());

    let handled = false;
    await act(async () => {
      handled = pressBack();
    });
    expect(handled).toBe(true);
    await act(async () => renderer.unmount());
  });
});
