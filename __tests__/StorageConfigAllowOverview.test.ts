/**
 * #378: the "allow Recents in Multi-App mode" setting is opt-in (off by default), is saved under
 * the key the native side reads (LockTaskOverview.STORAGE_KEY, ADB allow_overview), survives the
 * config export/import round trip, is reset by clearAll and is part of the device backup.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageService } from '../src/utils/storage';
import { buildBackupJson } from '../src/utils/BackupService';

describe('allow Recents in Multi-App mode (#378)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('is off by default', async () => {
    expect(await StorageService.getAllowOverview()).toBe(false);
  });

  it('is saved under the key the native side reads (and the ADB key allow_overview writes)', async () => {
    await StorageService.saveAllowOverview(true);

    expect(await AsyncStorage.getItem('@kiosk_allow_overview')).toBe('true');
    expect(await StorageService.getAllowOverview()).toBe(true);
  });

  it('goes through the config export and import', async () => {
    await StorageService.saveAllowOverview(true);
    const exported: any = await StorageService.exportConfig();
    expect(exported.security.allowOverview).toBe(true);

    await AsyncStorage.clear();
    expect(await StorageService.getAllowOverview()).toBe(false);

    await StorageService.importConfig(exported);
    expect(await StorageService.getAllowOverview()).toBe(true);
  });

  it('is not imported when an older export does not carry it', async () => {
    await StorageService.saveAllowOverview(true);
    const exported: any = await StorageService.exportConfig();
    delete exported.security.allowOverview;

    await StorageService.importConfig(exported);

    expect(await StorageService.getAllowOverview()).toBe(true);
  });

  it('is cleared by clearAll', async () => {
    await StorageService.saveAllowOverview(true);

    await StorageService.clearAll();

    expect(await StorageService.getAllowOverview()).toBe(false);
  });

  it('is part of the device backup', async () => {
    await StorageService.saveAllowOverview(true);

    const result = await buildBackupJson();

    expect(result.success).toBe(true);
    expect(JSON.parse(result.json!).settings['@kiosk_allow_overview']).toBe('true');
  });
});
