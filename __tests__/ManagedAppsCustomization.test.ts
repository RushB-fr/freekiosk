/**
 * #343: each managed app can have its own name and icon on the multi-app grid. The fields are
 * optional, so a list saved by an older version, sent over ADB or by FreeKiosk Cloud without
 * them keeps working, and an invalid value is ignored rather than shown.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageService } from '../src/utils/storage';
import {
  MANAGED_APP_LABEL_MAX,
  createManagedApp,
  gridAppLabel,
  normalizeCustomIcon,
  normalizeCustomLabel,
  parseManagedApps,
  withCustomization,
} from '../src/types/managedApps';

// Built at run time: a literal script URL trips no-script-url.
const SCRIPT_URL = ['javascript', 'alert(1)'].join(':');

describe('custom name of a managed app (#343)', () => {
  it('is trimmed and cut to the maximum length', () => {
    expect(normalizeCustomLabel('  Orders  ')).toBe('Orders');
    expect(normalizeCustomLabel('x'.repeat(60))).toHaveLength(MANAGED_APP_LABEL_MAX);
  });

  it('is absent when empty, blank or not a string', () => {
    expect(normalizeCustomLabel('')).toBeUndefined();
    expect(normalizeCustomLabel('   ')).toBeUndefined();
    expect(normalizeCustomLabel(null)).toBeUndefined();
    expect(normalizeCustomLabel(42)).toBeUndefined();
  });
});

describe('custom icon of a managed app (#343)', () => {
  it('accepts a picked file and an http(s) address', () => {
    const file = 'file:///data/user/0/com.freekiosk/files/media/logo.png';
    expect(normalizeCustomIcon(file)).toBe(file);
    expect(normalizeCustomIcon(' https://example.com/logo.png ')).toBe('https://example.com/logo.png');
    expect(normalizeCustomIcon('http://intranet.local/logo.png')).toBe('http://intranet.local/logo.png');
  });

  it('refuses anything else', () => {
    for (const value of [
      '',
      'https://',
      'logo.png',
      'content://media/external/images/1',
      SCRIPT_URL,
      'data:image/png;base64,AAAA',
      'https://example.com/my logo.png',
      `https://example.com/${'a'.repeat(3000)}`,
      123,
      null,
    ]) {
      expect(normalizeCustomIcon(value)).toBeUndefined();
    }
  });
});

describe('grid label (#343)', () => {
  const app = createManagedApp('com.example.longname', 'Example Long Name');

  it('uses the custom name first', () => {
    expect(gridAppLabel({ ...app, customLabel: 'Orders' }, 'Android Label')).toBe('Orders');
  });

  it('falls back to the Android label, then the cached name, then the package', () => {
    expect(gridAppLabel({ ...app, customLabel: '  ' }, 'Android Label')).toBe('Android Label');
    expect(gridAppLabel(app, undefined)).toBe('Example Long Name');
    expect(gridAppLabel({ ...app, displayName: '' }, undefined)).toBe('longname');
  });
});

describe('withCustomization (#343)', () => {
  const app = createManagedApp('com.example.app', 'Example', { keepAlive: true });

  it('sets the name and the icon and keeps the other options', () => {
    const custom = withCustomization(app, { customLabel: ' Shop ', customIcon: 'https://example.com/a.png' });
    expect(custom).toEqual({ ...app, customLabel: 'Shop', customIcon: 'https://example.com/a.png' });
    expect(app).not.toHaveProperty('customLabel');
  });

  it('removes the fields when they are emptied, so the Android label and icon come back', () => {
    const custom = withCustomization(app, { customLabel: 'Shop', customIcon: 'https://example.com/a.png' });
    const reset = withCustomization(custom, { customLabel: '', customIcon: '' });
    expect(reset).toEqual(app);
    expect(Object.keys(reset)).not.toContain('customLabel');
    expect(Object.keys(reset)).not.toContain('customIcon');
  });
});

describe('parseManagedApps: backward compatible reading (#343)', () => {
  it('reads an old list without the new fields, with the defaults of the missing ones', () => {
    expect(parseManagedApps([{ packageName: 'com.a.one', displayName: 'One', keepAlive: true }])).toEqual([
      {
        packageName: 'com.a.one',
        displayName: 'One',
        showOnHomeScreen: true,
        launchOnBoot: false,
        keepAlive: true,
        allowAccessibility: false,
      },
    ]);
  });

  it('keeps valid custom fields and drops invalid or unknown ones', () => {
    const [app] = parseManagedApps([
      { packageName: 'com.a.one', customLabel: ' One ', customIcon: 'https://example.com/1.png', extra: 'x' },
    ]);
    expect(app.customLabel).toBe('One');
    expect(app.customIcon).toBe('https://example.com/1.png');
    expect(app.displayName).toBe('com.a.one');
    expect(app).not.toHaveProperty('extra');

    const [bad] = parseManagedApps([{ packageName: 'com.a.one', customLabel: 5, customIcon: 'ftp://x/y.png' }]);
    expect(bad).not.toHaveProperty('customLabel');
    expect(bad).not.toHaveProperty('customIcon');
  });

  it('skips entries without a package name and tolerates a non-list', () => {
    expect(parseManagedApps([null, 'x', {}, { packageName: '' }, { packageName: 'com.b.two' }]).map(a => a.packageName))
      .toEqual(['com.b.two']);
    expect(parseManagedApps({ packageName: 'com.b.two' })).toEqual([]);
    expect(parseManagedApps(null)).toEqual([]);
  });
});

describe('managed apps in storage and the config export (#343)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('reads a list saved by an older version', async () => {
    await AsyncStorage.setItem('@kiosk_managed_apps', JSON.stringify([{ packageName: 'com.a.one', displayName: 'One' }]));
    const [app] = await StorageService.getManagedApps();
    expect(app.packageName).toBe('com.a.one');
    expect(app.showOnHomeScreen).toBe(true);
    expect(app).not.toHaveProperty('customLabel');
  });

  it('keeps the name and icon through save, export and import (cloud / backup)', async () => {
    const app = withCustomization(createManagedApp('com.a.one', 'One'), {
      customLabel: 'Orders',
      customIcon: 'https://example.com/1.png',
    });
    await StorageService.saveManagedApps([app]);
    const exported: any = await StorageService.exportConfig();
    expect(exported.general.managedApps[0].customLabel).toBe('Orders');

    await AsyncStorage.clear();
    await StorageService.importConfig(exported);
    expect(await StorageService.getManagedApps()).toEqual([app]);
  });

  it('ignores an invalid icon written by an import', async () => {
    await StorageService.importConfig({
      general: { managedApps: [{ packageName: 'com.a.one', customLabel: 'Orders', customIcon: SCRIPT_URL }] },
    });
    const [app] = await StorageService.getManagedApps();
    expect(app.customLabel).toBe('Orders');
    expect(app).not.toHaveProperty('customIcon');
  });
});
