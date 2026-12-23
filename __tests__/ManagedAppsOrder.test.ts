import { createManagedApp, moveManagedApp } from '../src/types/managedApps';

const names = (apps: { packageName: string }[]) => apps.map(a => a.packageName);

describe('moveManagedApp (multi-app grid order)', () => {
  const apps = ['com.a.one', 'com.b.two', 'com.c.three'].map(p => createManagedApp(p, p));

  it('moves an app up and down', () => {
    expect(names(moveManagedApp(apps, 2, -1))).toEqual(['com.a.one', 'com.c.three', 'com.b.two']);
    expect(names(moveManagedApp(apps, 0, 1))).toEqual(['com.b.two', 'com.a.one', 'com.c.three']);
  });

  it('keeps the options of the moved app', () => {
    const custom = apps.map((a, i) => (i === 1 ? { ...a, keepAlive: false, showOnHomeScreen: true } : a));
    const moved = moveManagedApp(custom, 1, -1)[0];
    expect(moved.packageName).toBe('com.b.two');
    expect(moved.keepAlive).toBe(false);
    expect(moved.showOnHomeScreen).toBe(true);
  });

  it('does not change the list past either end, nor mutate the input', () => {
    expect(moveManagedApp(apps, 0, -1)).toBe(apps);
    expect(moveManagedApp(apps, 2, 1)).toBe(apps);
    moveManagedApp(apps, 1, 1);
    expect(names(apps)).toEqual(['com.a.one', 'com.b.two', 'com.c.three']);
  });
});
