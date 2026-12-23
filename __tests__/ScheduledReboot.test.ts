/**
 * #312: scheduled reboot. The schedule rules (shared with ScheduledReboot.kt) and the storage
 * format the native side and the ADB keys rely on.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageService } from '../src/utils/storage';
import {
  ALL_REBOOT_DAYS,
  DEFAULT_REBOOT_TIME,
  nextRebootOccurrence,
  normalizeRebootTime,
  parseRebootDays,
  parseRebootTime,
} from '../src/types/scheduledReboot';

// Local dates, so the tests hold in any time zone. 2026-12-23 is a Wednesday (day 3).
const at = (d: number, h: number, m: number, month = 11, year = 2026) => new Date(year, month, d, h, m, 0, 0);

describe('scheduled reboot time', () => {
  it('reads HH:MM and H:MM', () => {
    expect(parseRebootTime('03:00')).toEqual({ hour: 3, minute: 0 });
    expect(parseRebootTime('3:05')).toEqual({ hour: 3, minute: 5 });
    expect(parseRebootTime(' 23:59 ')).toEqual({ hour: 23, minute: 59 });
  });

  it('refuses anything that is not a time', () => {
    for (const v of ['24:00', '12:60', '3', '', 'abc', '03:00:00', null, undefined, 300]) {
      expect(parseRebootTime(v)).toBeNull();
    }
  });

  it('normalizes to HH:MM, and falls back to the default', () => {
    expect(normalizeRebootTime('4:30')).toBe('04:30');
    expect(normalizeRebootTime('25:00')).toBe(DEFAULT_REBOOT_TIME);
    expect(normalizeRebootTime(null)).toBe(DEFAULT_REBOOT_TIME);
  });
});

describe('scheduled reboot days', () => {
  it('reads an array, a JSON array and the comma list ADB passes', () => {
    expect(parseRebootDays([5, 1, 3])).toEqual([1, 3, 5]);
    expect(parseRebootDays('[1,2,3]')).toEqual([1, 2, 3]);
    expect(parseRebootDays('1, 2,3')).toEqual([1, 2, 3]);
    expect(parseRebootDays('0')).toEqual([0]);
  });

  it('drops values outside 0-6 and duplicates', () => {
    expect(parseRebootDays('1,1,7,-1,x,6')).toEqual([1, 6]);
  });

  it('means every day when nothing valid is left', () => {
    for (const v of [null, undefined, '', '[]', '9', [], 'abc', {}]) {
      expect(parseRebootDays(v)).toEqual([...ALL_REBOOT_DAYS]);
    }
  });
});

describe('next scheduled reboot', () => {
  it('is today when the time is still ahead', () => {
    expect(nextRebootOccurrence(at(23, 1, 0), '03:00', ALL_REBOOT_DAYS)).toEqual(at(23, 3, 0));
  });

  it('is tomorrow when the time has passed, or is exactly now', () => {
    expect(nextRebootOccurrence(at(23, 3, 1), '03:00', ALL_REBOOT_DAYS)).toEqual(at(24, 3, 0));
    // Strictly after now: right after a reboot at 03:00 the next one is the next day
    expect(nextRebootOccurrence(at(23, 3, 0), '03:00', ALL_REBOOT_DAYS)).toEqual(at(24, 3, 0));
  });

  it('skips the days that are not selected', () => {
    // Wednesday 23rd, weekdays only at 03:00 after the slot: Thursday
    expect(nextRebootOccurrence(at(23, 4, 0), '03:00', [1, 2, 3, 4, 5])).toEqual(at(24, 3, 0));
    // Friday 25th after the slot, weekdays only: Monday 28th
    expect(nextRebootOccurrence(at(25, 4, 0), '03:00', [1, 2, 3, 4, 5])).toEqual(at(28, 3, 0));
    // Sunday only, from Wednesday: Sunday 27th
    expect(nextRebootOccurrence(at(23, 1, 0), '03:00', [0])).toEqual(at(27, 3, 0));
  });

  it('is a week later when the only day is today and the time has passed', () => {
    expect(nextRebootOccurrence(at(23, 4, 0), '03:00', [3])).toEqual(at(30, 3, 0));
  });

  it('crosses a month and a year', () => {
    expect(nextRebootOccurrence(at(31, 23, 0), '03:00', ALL_REBOOT_DAYS)).toEqual(new Date(2027, 0, 1, 3, 0, 0, 0));
  });

  it('accepts the stored formats directly', () => {
    expect(nextRebootOccurrence(at(23, 1, 0), '3:30', '[3]')).toEqual(at(23, 3, 30));
  });

  it('is null for an invalid time', () => {
    expect(nextRebootOccurrence(at(23, 1, 0), 'nope', ALL_REBOOT_DAYS)).toBeNull();
  });
});

describe('scheduled reboot storage', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('is off, at 03:00, every day by default', async () => {
    expect(await StorageService.getScheduledRebootEnabled()).toBe(false);
    expect(await StorageService.getScheduledRebootTime()).toBe('03:00');
    expect(await StorageService.getScheduledRebootDays()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('is stored in the format ScheduledReboot.kt reads', async () => {
    await StorageService.saveScheduledRebootEnabled(true);
    await StorageService.saveScheduledRebootTime('4:30');
    await StorageService.saveScheduledRebootDays([5, 1]);

    expect(await AsyncStorage.getItem('@kiosk_scheduled_reboot_enabled')).toBe('true');
    expect(await AsyncStorage.getItem('@kiosk_scheduled_reboot_time')).toBe('04:30');
    expect(await AsyncStorage.getItem('@kiosk_scheduled_reboot_days')).toBe('[1,5]');
  });

  it('reads what the ADB keys write through as raw strings', async () => {
    await AsyncStorage.setItem('@kiosk_scheduled_reboot_enabled', 'true');
    await AsyncStorage.setItem('@kiosk_scheduled_reboot_time', '04:30');
    await AsyncStorage.setItem('@kiosk_scheduled_reboot_days', '1,2,3,4,5');

    expect(await StorageService.getScheduledRebootEnabled()).toBe(true);
    expect(await StorageService.getScheduledRebootTime()).toBe('04:30');
    expect(await StorageService.getScheduledRebootDays()).toEqual([1, 2, 3, 4, 5]);
  });

  it('goes through the config export and import', async () => {
    await StorageService.saveScheduledRebootEnabled(true);
    await StorageService.saveScheduledRebootTime('02:15');
    await StorageService.saveScheduledRebootDays([0, 6]);
    const exported: any = await StorageService.exportConfig();
    expect(exported.advanced.scheduledReboot).toEqual({ enabled: true, time: '02:15', days: [0, 6] });

    await AsyncStorage.clear();
    await StorageService.importConfig(exported);

    expect(await StorageService.getScheduledRebootEnabled()).toBe(true);
    expect(await StorageService.getScheduledRebootTime()).toBe('02:15');
    expect(await StorageService.getScheduledRebootDays()).toEqual([0, 6]);
  });

  it('is left alone by a config that does not carry it', async () => {
    await StorageService.saveScheduledRebootEnabled(true);
    const exported: any = await StorageService.exportConfig();
    delete exported.advanced.scheduledReboot;

    await StorageService.importConfig(exported);

    expect(await StorageService.getScheduledRebootEnabled()).toBe(true);
  });

  it('is cleared by clearAll', async () => {
    await StorageService.saveScheduledRebootEnabled(true);
    await StorageService.clearAll();
    expect(await StorageService.getScheduledRebootEnabled()).toBe(false);
  });
});
