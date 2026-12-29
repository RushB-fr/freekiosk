/**
 * The HTTP Basic Auth password on a device whose Keystore cannot hold it (#200, #258): never
 * stored elsewhere unless the user agreed, and usable once they did.
 */
export {};

const Keychain = require('react-native-keychain');
const AsyncStorage = require('@react-native-async-storage/async-storage');
const {
  saveSecureBasicAuthPassword,
  saveBasicAuthPasswordUnprotected,
  getSecureBasicAuthPassword,
  clearSecureBasicAuthPassword,
} = require('../src/utils/secureStorage');

type Keystore = 'works' | 'throws' | 'keeps nothing';
let keystore: Keystore = 'works';
let stored: { password: string } | false = false;

const plainStorage = async (): Promise<string> =>
  JSON.stringify(await AsyncStorage.multiGet(await AsyncStorage.getAllKeys()));

beforeEach(async () => {
  await AsyncStorage.clear();
  keystore = 'works';
  stored = false;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  Keychain.setGenericPassword.mockImplementation((_u: string, password: string) => {
    if (keystore === 'throws') return Promise.reject(new Error('Keystore operation failed'));
    if (keystore === 'works') stored = { password };
    return Promise.resolve(true);
  });
  Keychain.getGenericPassword.mockImplementation(() => Promise.resolve(stored));
  Keychain.resetGenericPassword.mockImplementation(() => {
    stored = false;
    return Promise.resolve(true);
  });
});

afterEach(() => jest.restoreAllMocks());

test('a working Keystore keeps the password, and nothing is stored outside it', async () => {
  expect(await saveSecureBasicAuthPassword('s3cret')).toBe(true);
  expect(await getSecureBasicAuthPassword()).toBe('s3cret');
  expect(await plainStorage()).not.toContain('s3cret');
});

test.each<Keystore>(['throws', 'keeps nothing'])(
  'a Keystore that %s: the save fails and the password is not stored',
  async state => {
    keystore = state;
    expect(await saveSecureBasicAuthPassword('s3cret')).toBe(false);
    expect(await getSecureBasicAuthPassword()).toBe('');
    expect(await plainStorage()).not.toContain('s3cret');
  },
);

test('after the user agreed, the password is used and later changes are kept', async () => {
  keystore = 'throws';
  expect(await saveSecureBasicAuthPassword('s3cret')).toBe(false);
  expect(await saveBasicAuthPasswordUnprotected('s3cret')).toBe(true);
  expect(await getSecureBasicAuthPassword()).toBe('s3cret');
  expect(await saveSecureBasicAuthPassword('changed')).toBe(true);
  expect(await getSecureBasicAuthPassword()).toBe('changed');
});

test('clearing the password, or saving an empty one, removes the unprotected copy', async () => {
  for (const remove of [() => clearSecureBasicAuthPassword(), () => saveSecureBasicAuthPassword('')]) {
    await saveBasicAuthPasswordUnprotected('s3cret');
    await remove();
    expect(await getSecureBasicAuthPassword()).toBe('');
    expect(await plainStorage()).not.toContain('s3cret');
  }
});

test('a Keystore that works again takes over, and the unprotected copy is removed', async () => {
  await saveBasicAuthPasswordUnprotected('s3cret');
  expect(await saveSecureBasicAuthPassword('s3cret')).toBe(true);
  expect(await getSecureBasicAuthPassword()).toBe('s3cret');
  expect(await plainStorage()).not.toContain('s3cret');
});
