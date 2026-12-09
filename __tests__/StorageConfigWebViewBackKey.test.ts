/**
 * "Back key goes back in the page" (#471) travels in the config the tablet syncs with
 * FreeKiosk Cloud as general.webviewBackKey.enabled. Off by default; a config that does not
 * carry it, or carries something other than a boolean, leaves the device's own choice alone.
 */
// A module of its own: other test files declare helpers of their own, and without this
// they would collide in TypeScript's shared script scope.
export {};

const { NativeModules } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const AsyncStorage = require('@react-native-async-storage/async-storage');
const { StorageService } = require('../src/utils/storage');
declare const __dirname: string;
const fs = require('fs');
const path = require('path');

const store = AsyncStorage.default ?? AsyncStorage;

describe('webviewBackKey in the synced config', () => {
  beforeEach(async () => {
    await store.clear();
  });

  it('is off by default', async () => {
    expect(await StorageService.getWebViewBackKeyEnabled()).toBe(false);
    const config: any = await StorageService.exportConfig();
    expect(config.general.webviewBackKey).toEqual({ enabled: false });
  });

  it('imports it, and exports it back unchanged', async () => {
    await StorageService.importConfig({ general: { webviewBackKey: { enabled: true } } });

    expect(await StorageService.getWebViewBackKeyEnabled()).toBe(true);
    expect(await store.getItem('@kiosk_webview_back_key_enabled')).toBe('true');

    const config: any = await StorageService.exportConfig();
    expect(config.general.webviewBackKey.enabled).toBe(true);
  });

  it('switches it back off when the cloud says so', async () => {
    await StorageService.saveWebViewBackKeyEnabled(true);

    await StorageService.importConfig({ general: { webviewBackKey: { enabled: false } } });

    expect(await StorageService.getWebViewBackKeyEnabled()).toBe(false);
  });

  it('leaves it alone when the config does not carry it or carries a non-boolean', async () => {
    await StorageService.saveWebViewBackKeyEnabled(true);

    await StorageService.importConfig({ general: { url: 'https://example.com' } });
    expect(await StorageService.getWebViewBackKeyEnabled()).toBe(true);

    await StorageService.importConfig({ general: { webviewBackKey: { enabled: 'yes' } } });
    expect(await StorageService.getWebViewBackKeyEnabled()).toBe(true);
  });

  it('is reset by clearAll and kept by backups', async () => {
    await StorageService.saveWebViewBackKeyEnabled(true);
    await StorageService.clearAll();
    expect(await StorageService.getWebViewBackKeyEnabled()).toBe(false);

    // BackupService does not export its key list: read the source, so a missing key fails here.
    const backupSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'BackupService.ts'), 'utf8');
    expect(backupSource).toContain("'@kiosk_webview_back_key_enabled'");
  });
});
