/**
 * #442: a Device Owner reports its hardware serial number (and IMEI) to the cloud, for an asset
 * register keyed by the serial printed on the device.
 *
 *   - every heartbeat sends them in `system.serial_number` and `system.imei`
 *   - enrollment fills `device_info.serial_number`, which the callers always sent empty
 *   - a device that cannot read them (no Device Owner, a Play Store build, a Wi-Fi-only tablet
 *     for the IMEI) sends no such key, so nothing changes for it
 */
// A module of its own: other test files declare helpers of the same name.
export {};

const { NativeModules } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const mockGetStatus = jest.fn();
jest.mock('../src/services/DeviceControlService', () => ({
  __esModule: true,
  default: { getStatus: (...args: any[]) => mockGetStatus(...args) },
}));

jest.mock('../src/utils/capabilities', () => ({
  getCapabilities: () => Promise.resolve(['brightness']),
}));

jest.mock('../src/utils/secureStorage', () => ({
  ...jest.requireActual('../src/utils/secureStorage'),
  getCloudCredentials: jest.fn(),
  saveCloudCredentials: jest.fn(() => Promise.resolve(true)),
  clearCloudCredentials: jest.fn(() => Promise.resolve()),
}));

const { CloudSyncService } = require('../src/utils/CloudSyncService');

const CREDS = {
  deviceId: 'dev-1',
  apiKey: 'fk_test',
  cloudUrl: 'https://cloud.test',
  organizationName: 'Test Org',
};

function status(ids: { serialNumber?: string; imei?: string } = {}) {
  return {
    battery: { level: 80, charging: false, plugged: 'none', present: true },
    screen: { on: true, brightness: 50 },
    webview: { currentUrl: 'https://example.test' },
    device: {
      ip: '192.168.1.20',
      kioskMode: true,
      isDeviceOwner: true,
      version: '2.2.1',
      model: 'Test',
      manufacturer: 'Test',
      androidVersion: '15',
      freeStorageMb: 1000,
      freeMemoryMb: 500,
      uptime: 10,
      ...ids,
    },
    wifi: { ssid: 'home', signalStrength: -50, connected: true, ethernet: false },
    cellular: { connected: false, carrier: '', networkType: '', signalDbm: 0, airplaneMode: false },
    timestamp: 0,
  };
}

async function heartbeatBody(ids?: { serialNumber?: string; imei?: string }) {
  mockGetStatus.mockResolvedValue(status(ids));
  let body: any;
  (globalThis as any).fetch = jest.fn((_url: string, init: any) => {
    body = JSON.parse(init.body);
    return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ config_version: 0 }) });
  });
  await CloudSyncService.sendHeartbeat(CREDS, { force: true });
  return body;
}

async function enrollBody(getSystemInfo: any) {
  NativeModules.KioskModule = getSystemInfo === undefined ? {} : { getSystemInfo };
  let body: any;
  (globalThis as any).fetch = jest.fn((_url: string, init: any) => {
    body = JSON.parse(init.body);
    return Promise.resolve({
      ok: true,
      status: 201,
      json: () => Promise.resolve({ device_id: 'dev-1', api_key: 'fk_secret', organization_name: 'Test Org' }),
    });
  });
  // What AdvancedTab and the provisioning auto-enroll pass
  await CloudSyncService.enroll('https://cloud.test/', 'tok', { model: 'RK3568', serial_number: '' });
  return body;
}

describe('serial number and IMEI in the heartbeat', () => {
  it('sends both with the system telemetry', async () => {
    const body = await heartbeatBody({ serialNumber: 'R52N1234567', imei: '356938035643809' });

    expect(body.system.serial_number).toBe('R52N1234567');
    expect(body.system.imei).toBe('356938035643809');
    expect(body.system.model).toBe('Test');
  });

  it('sends the serial alone on a Wi-Fi-only tablet', async () => {
    const body = await heartbeatBody({ serialNumber: 'R52N1234567' });

    expect(body.system.serial_number).toBe('R52N1234567');
    expect(body.system).not.toHaveProperty('imei');
  });

  it('sends no key when the device could not read them', async () => {
    const body = await heartbeatBody();

    expect(body.system).not.toHaveProperty('serial_number');
    expect(body.system).not.toHaveProperty('imei');
    expect(body.system.model).toBe('Test');
  });
});

describe('serial number at enrollment', () => {
  it('fills serial_number, which the callers send empty', async () => {
    const body = await enrollBody(() => Promise.resolve({ androidId: 'a1b2c3d4e5f60718', serialNumber: 'R52N1234567' }));

    expect(body.device_info.serial_number).toBe('R52N1234567');
    expect(body.device_info.android_id).toBe('a1b2c3d4e5f60718');
    expect(body.device_info.model).toBe('RK3568');
  });

  it.each([
    ['an empty serial', () => Promise.resolve({ serialNumber: '' })],
    ['no serial', () => Promise.resolve({})],
    ['a native call that fails', () => Promise.reject(new Error('boom'))],
  ])('keeps the empty serial_number for %s', async (_label, getSystemInfo) => {
    const body = await enrollBody(getSystemInfo);

    expect(body.device_info.serial_number).toBe('');
    expect(body.device_info.model).toBe('RK3568');
  });

  it('keeps the empty serial_number when the native module has no getSystemInfo', async () => {
    const body = await enrollBody(undefined);

    expect(body.device_info.serial_number).toBe('');
  });
});
