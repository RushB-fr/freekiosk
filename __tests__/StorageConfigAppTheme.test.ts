/**
 * Settings > General > Appearance (#164) is stored as @kiosk_app_theme (the key ADB writes,
 * app_theme), travels in the config synced with FreeKiosk Cloud as display.appTheme, and in
 * backups. A change shows at once on the themed screens.
 */
export {};

const { NativeModules } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const AsyncStorage = require('@react-native-async-storage/async-storage');
const { StorageService } = require('../src/utils/storage');
const { getAppThemeSetting, publishAppThemeSetting } = require('../src/theme/appTheme');
const { buildBackupJson, importBackupFromContent } = require('../src/utils/BackupService');

const store = AsyncStorage.default ?? AsyncStorage;

describe('Appearance in the storage and the synced config', () => {
  beforeEach(async () => {
    await store.clear();
    publishAppThemeSetting('light');
  });

  it('is light until it is set, and exported as light', async () => {
    expect(await StorageService.getAppTheme()).toBe('light');
    const config: any = await StorageService.exportConfig();
    expect(config.display.appTheme).toBe('light');
  });

  it('reads the plain string ADB writes', async () => {
    await store.setItem('@kiosk_app_theme', 'dark');
    expect(await StorageService.getAppTheme()).toBe('dark');
    await StorageService.loadAppTheme();
    expect(getAppThemeSetting()).toBe('dark');
  });

  it('applies at once when saved from the settings', async () => {
    await StorageService.saveAppTheme('system');
    expect(await store.getItem('@kiosk_app_theme')).toBe('system');
    expect(getAppThemeSetting()).toBe('system');
  });

  it('imports it, applies it, and exports it back unchanged', async () => {
    await StorageService.importConfig({ display: { appTheme: 'dark' } });

    expect(await StorageService.getAppTheme()).toBe('dark');
    expect(getAppThemeSetting()).toBe('dark');
    const config: any = await StorageService.exportConfig();
    expect(config.display.appTheme).toBe('dark');
  });

  it('stores an unknown imported value as light', async () => {
    await StorageService.saveAppTheme('dark');
    await StorageService.importConfig({ display: { appTheme: 'sepia' } });
    expect(await store.getItem('@kiosk_app_theme')).toBe('light');
    expect(getAppThemeSetting()).toBe('light');
  });

  it('leaves it alone when the pushed config does not carry it', async () => {
    await StorageService.saveAppTheme('dark');

    await StorageService.importConfig({ general: { url: 'https://example.com' }, display: {} });

    expect(await StorageService.getAppTheme()).toBe('dark');
    expect(getAppThemeSetting()).toBe('dark');
  });

  it('is removed by clearAll(), and the screens go back to light', async () => {
    await StorageService.saveAppTheme('dark');

    await StorageService.clearAll();

    expect(await StorageService.getAppTheme()).toBe('light');
    expect(getAppThemeSetting()).toBe('light');
  });

  it('is part of the backups, and a restored one shows at once', async () => {
    await StorageService.saveAppTheme('dark');
    const result = await buildBackupJson();
    expect(result.success).toBe(true);
    expect(JSON.parse(result.json).settings['@kiosk_app_theme']).toBe('dark');

    await StorageService.saveAppTheme('light');
    const restored = await importBackupFromContent(result.json);
    expect(restored.success).toBe(true);
    expect(getAppThemeSetting()).toBe('dark');
  });
});
