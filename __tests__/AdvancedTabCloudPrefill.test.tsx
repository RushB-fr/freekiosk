/**
 * A FreeKiosk Cloud code scanned at the first launch reaches Settings > Advanced as a prefill:
 * the tab fills the fields and asks to enroll at once, so the person only confirms.
 */
import React from 'react';
import { Alert } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../src/components/Icon', () => 'Icon');
jest.mock('../src/components/QrScannerModal', () => 'QrScannerModal');
// Sections below the Cloud one, with their own storage: not under test here.
jest.mock('../src/components/TrustedCertificatesSection', () => ({ TrustedCertificatesSection: 'TrustedCertificatesSection' }));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ reset: jest.fn(), navigate: jest.fn() }) }));
jest.mock('../src/utils/CloudSyncService', () => ({
  CloudSyncService: {
    getCredentials: jest.fn(() => Promise.resolve(null)),
    enroll: jest.fn(() => Promise.resolve({ success: false, error: 'test' })),
  },
}));

import AdvancedTab from '../src/screens/settings/tabs/AdvancedTab';
import { CloudSyncService } from '../src/utils/CloudSyncService';

const props = {
  displayMode: 'webview',
  isDeviceOwner: false,
  enableSelfUpdate: false,
  currentVersion: '0.0.0',
  checkingUpdate: false,
  downloading: false,
  updateAvailable: false,
  updateInfo: null,
  betaUpdatesEnabled: false,
  onBetaUpdatesChange: jest.fn(),
  onCheckForUpdates: jest.fn(),
  onDownloadUpdate: jest.fn(),
  certificates: [],
  onRemoveCertificate: jest.fn(),
  onResetSettings: jest.fn(),
  onExitKioskMode: jest.fn(),
  onRemoveDeviceOwner: jest.fn(),
  kioskEnabled: false,
} as any;

const render = async (extra: object) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<AdvancedTab {...props} {...extra} />);
  });
  return renderer;
};

describe('Advanced > Cloud with a scanned code', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => {
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (CloudSyncService.enroll as jest.Mock).mockClear();
  });
  afterEach(() => alert.mockRestore());

  it('fills the token and asks to enroll at once, on the default cloud', async () => {
    const renderer = await render({ cloudPrefill: { token: 'A1B2C3' } });

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toBe('advanced.cloud.enrollConfirmTitle');
    const token = renderer.root.findAll((n) => n.props.label === 'advanced.cloud.enrollmentToken' && n.props.value !== undefined);
    expect(token[0].props.value).toBe('A1B2C3');

    // "Enroll" in the dialog enrolls with the scanned token, not with the fields' earlier state.
    const enroll = alert.mock.calls[0][2].find((b: { text: string }) => b.text === 'advanced.cloud.enroll');
    await act(async () => enroll.onPress());
    expect(CloudSyncService.enroll).toHaveBeenCalledWith('https://cloud.freekiosk.app', 'A1B2C3', expect.any(Object));
  });

  it('uses the server address the code carries', async () => {
    await render({ cloudPrefill: { token: 'A1B2C3', url: 'https://cloud.example.com' } });
    const enroll = alert.mock.calls[0][2].find((b: { text: string }) => b.text === 'advanced.cloud.enroll');
    await act(async () => enroll.onPress());
    expect(CloudSyncService.enroll).toHaveBeenCalledWith('https://cloud.example.com', 'A1B2C3', expect.any(Object));
  });

  it('asks nothing when opened without a code', async () => {
    await render({});
    expect(alert).not.toHaveBeenCalled();
  });

  it('asks nothing when the device is already enrolled', async () => {
    (CloudSyncService.getCredentials as jest.Mock).mockResolvedValueOnce({ organizationName: 'Org' });
    await render({ cloudPrefill: { token: 'A1B2C3' } });
    expect(alert).not.toHaveBeenCalled();
  });
});
