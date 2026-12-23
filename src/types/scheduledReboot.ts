/**
 * Scheduled device reboot (#312).
 *
 * The schedule is a time of day (device local time) and a set of days of the week, stored in
 * AsyncStorage. The reboot itself is native: ScheduledReboot.kt reads the same keys straight
 * from storage, arms an AlarmManager alarm, re-arms it at boot, and reboots through
 * DevicePolicyManager.reboot() (Device Owner only) when it fires, whatever app is in front.
 * The JS side only stores the settings, asks the native side to re-arm after a change, and
 * shows the next reboot in the settings. The functions below mirror the native parsing and
 * next-occurrence rules so the settings show what the alarm will do.
 */

/** Default time of day: the middle of the night, when a kiosk is least likely to be in use. */
export const DEFAULT_REBOOT_TIME = '03:00';

/** Every day of the week, 0 = Sunday ... 6 = Saturday (like the screen scheduler). */
export const ALL_REBOOT_DAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

/** The native side never reboots a device that has been up for less than this (reboot-loop guard). */
export const MIN_UPTIME_BEFORE_REBOOT_MS = 10 * 60_000;

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** "H:MM" or "HH:MM" (00:00-23:59) as hours and minutes, or null when it is not a time. */
export const parseRebootTime = (value: unknown): { hour: number; minute: number } | null => {
  if (typeof value !== 'string') return null;
  const m = TIME_RE.exec(value.trim());
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
};

/** A stored or typed time as "HH:MM", or the default when it is not a valid time. */
export const normalizeRebootTime = (value: unknown): string => {
  const t = parseRebootTime(value);
  if (!t) return DEFAULT_REBOOT_TIME;
  return `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
};

/**
 * Days of the week from what storage, ADB or the cloud may hold: an array of numbers, a JSON
 * array ("[1,2,3]") or a comma-separated list ("1,2,3", what `--es scheduled_reboot_days`
 * passes through). Values outside 0-6 are dropped. Nothing valid means every day, the
 * default: a schedule with no day would never run, which nobody asks for on purpose.
 */
export const parseRebootDays = (value: unknown): number[] => {
  let items: unknown[] = [];
  if (Array.isArray(value)) {
    items = value;
  } else if (typeof value === 'string') {
    const s = value.trim().replace(/^\[/, '').replace(/\]$/, '');
    items = s.length ? s.split(',') : [];
  }
  const days = new Set<number>();
  for (const item of items) {
    const n = typeof item === 'number' ? item : Number(String(item).trim());
    if (Number.isInteger(n) && n >= 0 && n <= 6) days.add(n);
  }
  return days.size ? [...days].sort((a, b) => a - b) : [...ALL_REBOOT_DAYS];
};

/**
 * The next reboot strictly after `now`, in device local time, or null when the time is not
 * valid. Same rule as ScheduledReboot.nextOccurrence() on the native side: today at the set
 * time if it is still ahead and today is a selected day, else the first selected day after.
 */
export const nextRebootOccurrence = (now: Date, time: unknown, days: unknown): Date | null => {
  const t = parseRebootTime(time);
  if (!t) return null;
  const selected = parseRebootDays(days);
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(
      now.getFullYear(), now.getMonth(), now.getDate() + offset, t.hour, t.minute, 0, 0,
    );
    if (candidate.getTime() > now.getTime() && selected.includes(candidate.getDay())) {
      return candidate;
    }
  }
  return null;
};
