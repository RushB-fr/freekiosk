/**
 * #380: the Multi-App Home button setting is opt-in (off by default), its corner falls back to
 * bottom left, both are saved under the keys OverlayService reads (MultiAppHomeButton.kt, ADB
 * multi_app_home_button / multi_app_home_button_position), go through the config export/import,
 * are reset by clearAll and are part of the device backup.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageService } from '../src/utils/storage';
import { buildBackupJson } from '../src/utils/BackupService';
import {
  DEFAULT_HOME_BUTTON_POSITION,
  HOME_BUTTON_POSITIONS,
  normalizeHomeButtonPosition,
} from '../src/utils/multiAppHomeButton';

describe('normalizeHomeButtonPosition', () => {
  it('keeps the four corners', () => {
    for (const corner of HOME_BUTTON_POSITIONS) {
      expect(normalizeHomeButtonPosition(corner)).toBe(corner);
    }
  });

  it('falls back to bottom left for anything else', () => {
    expect(DEFAULT_HOME_BUTTON_POSITION).toBe('bottom-left');
    for (const value of [null, undefined, '', 'center', 'Top-Left', 3, {}]) {
      expect(normalizeHomeButtonPosition(value)).toBe('bottom-left');
    }
  });
});

describe('Multi-App Home button setting (#380)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('is off by default, in the bottom left corner', async () => {
    expect(await StorageService.getMultiAppHomeButton()).toBe(false);
    expect(await StorageService.getMultiAppHomeButtonPosition()).toBe('bottom-left');
  });

  it('is saved under the keys the native side reads (and the ADB keys write)', async () => {
    await StorageService.saveMultiAppHomeButton(true);
    await StorageService.saveMultiAppHomeButtonPosition('top-right');

    expect(await AsyncStorage.getItem('@kiosk_multi_app_home_button')).toBe('true');
    expect(await AsyncStorage.getItem('@kiosk_multi_app_home_button_position')).toBe('top-right');
  });

  it('reads a corner written by hand over ADB, and ignores an unknown one', async () => {
    await AsyncStorage.setItem('@kiosk_multi_app_home_button_position', 'bottom-right');
    expect(await StorageService.getMultiAppHomeButtonPosition()).toBe('bottom-right');

    await AsyncStorage.setItem('@kiosk_multi_app_home_button_position', 'middle');
    expect(await StorageService.getMultiAppHomeButtonPosition()).toBe('bottom-left');
  });

  it('goes through the config export and import', async () => {
    await StorageService.saveMultiAppHomeButton(true);
    await StorageService.saveMultiAppHomeButtonPosition('top-left');
    const exported: any = await StorageService.exportConfig();
    expect(exported.general.externalApp.homeButton).toBe(true);
    expect(exported.general.externalApp.homeButtonPosition).toBe('top-left');

    await AsyncStorage.clear();
    await StorageService.importConfig(exported);

    expect(await StorageService.getMultiAppHomeButton()).toBe(true);
    expect(await StorageService.getMultiAppHomeButtonPosition()).toBe('top-left');
  });

  it('keeps the stored values when an older export does not carry them', async () => {
    await StorageService.saveMultiAppHomeButton(true);
    await StorageService.saveMultiAppHomeButtonPosition('top-right');
    const exported: any = await StorageService.exportConfig();
    delete exported.general.externalApp.homeButton;
    delete exported.general.externalApp.homeButtonPosition;

    await StorageService.importConfig(exported);

    expect(await StorageService.getMultiAppHomeButton()).toBe(true);
    expect(await StorageService.getMultiAppHomeButtonPosition()).toBe('top-right');
  });

  it('is cleared by clearAll', async () => {
    await StorageService.saveMultiAppHomeButton(true);
    await StorageService.saveMultiAppHomeButtonPosition('top-right');

    await StorageService.clearAll();

    expect(await StorageService.getMultiAppHomeButton()).toBe(false);
    expect(await StorageService.getMultiAppHomeButtonPosition()).toBe('bottom-left');
  });

  it('is part of the device backup', async () => {
    await StorageService.saveMultiAppHomeButton(true);
    await StorageService.saveMultiAppHomeButtonPosition('top-right');

    const result = await buildBackupJson();

    expect(result.success).toBe(true);
    const settings = JSON.parse(result.json!).settings;
    expect(settings['@kiosk_multi_app_home_button']).toBe('true');
    expect(settings['@kiosk_multi_app_home_button_position']).toBe('top-right');
  });
});
