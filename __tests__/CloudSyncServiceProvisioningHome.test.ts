/**
 * Which enrollment pins FreeKiosk as the persistent Home launcher:
 *
 *   - a token from the setup-wizard QR does: that device is a kiosk from its first boot
 *   - a token passed over ADB (--es cloud_token) does not: that device was set up by hand,
 *     and with FreeKiosk as Home "Exit Kiosk Mode" relaunched the kiosk at once
 *   - a token stored before the source was recorded counts as QR, the only path there was
 */
export {};

const mockSetDefaultLauncherMode = jest.fn((_enabled: boolean) => Promise.resolve(true));
const mockGetPending = jest.fn();
jest.mock('../src/utils/KioskModule', () => ({
  __esModule: true,
  default: {
    getPendingCloudEnrollment: (...args: any[]) => mockGetPending(...args),
    clearPendingCloudEnrollment: jest.fn(() => Promise.resolve()),
    setDefaultLauncherMode: (enabled: boolean) => mockSetDefaultLauncherMode(enabled),
    isIgnoringBatteryOptimizations: jest.fn(() => Promise.resolve(true)),
    requestIgnoreBatteryOptimizations: jest.fn(() => Promise.resolve()),
  },
}));

jest.mock('../src/utils/secureStorage', () => ({
  ...jest.requireActual('../src/utils/secureStorage'),
  getCloudCredentials: jest.fn(() => Promise.resolve(null)),
}));

const { CloudSyncService } = require('../src/utils/CloudSyncService');

async function enrollFrom(source: 'qr' | 'adb' | undefined) {
  mockGetPending.mockResolvedValue({
    enroll_token: 'tok',
    cloud_url: 'http://192.168.1.8:8090',
    org_id: '',
    ...(source ? { source } : {}),
  });
  jest.spyOn(CloudSyncService, 'isEnrolled').mockResolvedValue(false);
  jest.spyOn(CloudSyncService, 'enroll').mockResolvedValue({ success: true });
  await CloudSyncService.consumePendingProvisioningEnrollment();
}

afterEach(() => {
  jest.restoreAllMocks();
  mockSetDefaultLauncherMode.mockClear();
});

describe('Home launcher after enrollment', () => {
  it('pins FreeKiosk as Home for a QR-provisioned device', async () => {
    await enrollFrom('qr');
    expect(mockSetDefaultLauncherMode).toHaveBeenCalledWith(true);
  });

  it('leaves the launcher alone for an ADB enrollment', async () => {
    await enrollFrom('adb');
    expect(mockSetDefaultLauncherMode).not.toHaveBeenCalled();
  });

  it('treats a token stored without a source as QR', async () => {
    await enrollFrom(undefined);
    expect(mockSetDefaultLauncherMode).toHaveBeenCalledWith(true);
  });
});
