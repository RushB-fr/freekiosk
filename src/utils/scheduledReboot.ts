/**
 * Scheduled device reboot (#312): the bridge to the native alarm. The schedule itself and its
 * rules are in src/types/scheduledReboot.ts; the alarm, the boot re-arm and the reboot are in
 * ScheduledReboot.kt.
 */
import KioskModule from './KioskModule';

/**
 * Asks the native side to re-read the schedule from storage and (re-)arm or cancel its alarm.
 * Safe to call any time and as often as needed; never throws. Resolves with the time of the
 * armed alarm in ms, or null when nothing is armed (off, not Device Owner, or unavailable).
 */
export const armScheduledReboot = async (): Promise<number | null> => {
  try {
    if (typeof KioskModule?.armScheduledReboot !== 'function') return null;
    const at = await KioskModule.armScheduledReboot();
    return typeof at === 'number' && at > 0 ? at : null;
  } catch (e) {
    console.warn('[ScheduledReboot] Could not arm the alarm:', e);
    return null;
  }
};
