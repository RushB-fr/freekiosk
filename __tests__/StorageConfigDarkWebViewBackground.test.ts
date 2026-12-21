/**
 * Pull to refresh travels in the config the tablet syncs with FreeKiosk Cloud: out through
 * exportConfig(), in through importConfig(). A config that does not carry it (an older cloud)
 * must leave it alone.
 */
export {};

const { NativeModules } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const AsyncStorage = require('@react-native-async-storage/async-storage');
const { StorageService } = require('../src/utils/storage');

const store = AsyncStorage.default ?? AsyncStorage;

describe('black page background in the synced config', () => {
  beforeEach(async () => {
    await store.clear();
  });

  it('exports it as off by default, so nothing changes until it is turned on', async () => {
    const config: any = await StorageService.exportConfig();
    expect(config.display.darkWebViewBackground).toBe(false);
  });

  it('imports it, and exports it back unchanged', async () => {
    await StorageService.importConfig({ display: { darkWebViewBackground: true } });

    expect(await StorageService.getDarkWebViewBackground()).toBe(true);
    const config: any = await StorageService.exportConfig();
    expect(config.display.darkWebViewBackground).toBe(true);
  });

  it('leaves it alone when the pushed config does not carry it', async () => {
    await StorageService.saveDarkWebViewBackground(true);

    await StorageService.importConfig({ general: { url: 'https://example.com' }, display: {} });

    expect(await StorageService.getDarkWebViewBackground()).toBe(true);
  });

  it('is removed by clearAll()', async () => {
    await StorageService.saveDarkWebViewBackground(true);

    await StorageService.clearAll();

    expect(await StorageService.getDarkWebViewBackground()).toBe(false);
  });
});
