/**
 * #468: when another Device Owner (an MDM) allowlists FreeKiosk for lock task, Android starts a full
 * lock task, so the Security tab must not warn that Back + Recent Apps can exit.
 */
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../src/components/Icon', () => 'Icon');

import SecurityTab from '../src/screens/settings/tabs/SecurityTab';

const base = {
  displayMode: 'webview',
  isDeviceOwner: false,
  kioskEnabled: true,
  onKioskEnabledChange: jest.fn(),
  urlFilterList: [],
  externalAppPackages: [],
} as any;

const textsOf = async (extra: object): Promise<string> => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<SecurityTab {...base} {...extra} />);
  });
  return JSON.stringify(renderer.toJSON());
};

describe('Security tab, lock warning (#468)', () => {
  it('warns when FreeKiosk can only pin the screen', async () => {
    const out = await textsOf({ lockTaskPermitted: false });
    expect(out).toContain('security.lockMode.noDeviceOwnerWarning');
    expect(out).not.toContain('security.lockMode.managedLockInfo');
  });

  it('says the MDM locks the device when another Device Owner allowlists FreeKiosk', async () => {
    const out = await textsOf({ lockTaskPermitted: true });
    expect(out).not.toContain('security.lockMode.noDeviceOwnerWarning');
    expect(out).toContain('security.lockMode.managedLockInfo');
  });

  it('shows neither when FreeKiosk is Device Owner itself', async () => {
    const out = await textsOf({ isDeviceOwner: true, lockTaskPermitted: true });
    expect(out).not.toContain('security.lockMode.noDeviceOwnerWarning');
    expect(out).not.toContain('security.lockMode.managedLockInfo');
  });

  it('keeps the warning when the prop is missing (older caller)', async () => {
    const out = await textsOf({});
    expect(out).toContain('security.lockMode.noDeviceOwnerWarning');
  });
});
