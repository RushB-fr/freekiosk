/**
 * Runtime permissions are asked when a feature is turned on, not at launch (#499):
 * - only what is still missing is asked, in one request;
 * - nothing is asked when everything is held (a Device Owner grants them silently);
 * - a permission newer than the device's Android is left out.
 */
import { PermissionsAndroid, Platform } from 'react-native';
import { askPermissions } from '../src/utils/runtimePermissions';

const P = PermissionsAndroid.PERMISSIONS;
const GRANTED = PermissionsAndroid.RESULTS.GRANTED;

const setSdk = (sdk: number) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
  Object.defineProperty(Platform, 'Version', { configurable: true, get: () => sdk });
};

describe('askPermissions', () => {
  let held: Set<string>;
  let check: jest.SpyInstance;
  let requestMultiple: jest.SpyInstance;

  beforeEach(() => {
    held = new Set();
    check = jest.spyOn(PermissionsAndroid, 'check').mockImplementation(async (p) => held.has(p));
    requestMultiple = jest.spyOn(PermissionsAndroid, 'requestMultiple').mockImplementation(async (ps) =>
      Object.fromEntries(ps.map((p) => [p, GRANTED])) as any,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('asks only for what is missing, in one request', async () => {
    setSdk(34);
    held.add(P.ACCESS_FINE_LOCATION);

    await expect(askPermissions('wifiScan')).resolves.toBe(true);

    expect(requestMultiple).toHaveBeenCalledTimes(1);
    expect(requestMultiple).toHaveBeenCalledWith([P.ACCESS_COARSE_LOCATION, P.NEARBY_WIFI_DEVICES]);
  });

  it('asks nothing when every permission is already held', async () => {
    setSdk(34);
    [P.BLUETOOTH_CONNECT, P.BLUETOOTH_SCAN].forEach((p) => held.add(p));

    await expect(askPermissions('bluetooth')).resolves.toBe(true);

    expect(requestMultiple).not.toHaveBeenCalled();
  });

  it('leaves out permissions the device Android does not have', async () => {
    setSdk(29);

    await expect(askPermissions('notifications', 'bluetooth')).resolves.toBe(true);

    expect(check).not.toHaveBeenCalled();
    expect(requestMultiple).not.toHaveBeenCalled();
  });

  it('reports a refusal without throwing', async () => {
    setSdk(34);
    requestMultiple.mockResolvedValueOnce({ [P.CAMERA]: PermissionsAndroid.RESULTS.DENIED });

    await expect(askPermissions('camera')).resolves.toBe(false);
  });
});
