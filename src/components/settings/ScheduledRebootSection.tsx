/**
 * Scheduled reboot (#312): reboots the device at a set time on chosen days.
 * Device Owner only (DevicePolicyManager.reboot). Saved at once, like the other device-level
 * switches, and handed to the native alarm (ScheduledReboot.kt) right after each change.
 */

import React, { useEffect, useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import SettingsSection from './SettingsSection';
import SettingsSwitch from './SettingsSwitch';
import SettingsInfoBox from './SettingsInfoBox';
import TimeInput from './TimeInput';
import DaySelector from './DaySelector';
import { StorageService } from '../../utils/storage';
import { armScheduledReboot } from '../../utils/scheduledReboot';
import {
  ALL_REBOOT_DAYS,
  DEFAULT_REBOOT_TIME,
  nextRebootOccurrence,
} from '../../types/scheduledReboot';
import { Spacing, useThemedStyles, type ThemeTokens } from '../../theme';

interface ScheduledRebootSectionProps {
  isDeviceOwner: boolean;
}

/** "Tuesday 24 December 03:00" in the app language, or a plain fallback without Intl. */
export const formatNextReboot = (date: Date, language: string): string => {
  const hhmm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  try {
    const day = date.toLocaleDateString(language, { weekday: 'long', day: 'numeric', month: 'long' });
    return `${day} ${hhmm}`;
  } catch {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${hhmm}`;
  }
};

const ScheduledRebootSection: React.FC<ScheduledRebootSectionProps> = ({ isDeviceOwner }) => {
  const styles = useThemedStyles(makeStyles);
  const { t, i18n } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [time, setTime] = useState(DEFAULT_REBOOT_TIME);
  const [days, setDays] = useState<number[]>([...ALL_REBOOT_DAYS]);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [e, tm, d] = await Promise.all([
        StorageService.getScheduledRebootEnabled(),
        StorageService.getScheduledRebootTime(),
        StorageService.getScheduledRebootDays(),
      ]);
      if (cancelled) return;
      setEnabled(e);
      setTime(tm);
      setDays(d);
    })();
    return () => { cancelled = true; };
  }, []);

  // Save, then let the native side re-read storage and re-arm its alarm
  const commit = async (save: Promise<void>) => {
    await save;
    await armScheduledReboot();
    setNow(new Date());
  };

  const onEnabledChange = (value: boolean) => {
    setEnabled(value);
    commit(StorageService.saveScheduledRebootEnabled(value));
  };

  const onTimeChange = (value: string) => {
    setTime(value);
    commit(StorageService.saveScheduledRebootTime(value));
  };

  const onDaysChange = (value: number[]) => {
    // A schedule with no day would never run: keep at least one
    if (value.length === 0) return;
    setDays(value);
    commit(StorageService.saveScheduledRebootDays(value));
  };

  const next = enabled && isDeviceOwner ? nextRebootOccurrence(now, time, days) : null;

  return (
    <SettingsSection title={t('advanced.scheduledReboot.title')} icon="restart">
      {!isDeviceOwner && (
        <SettingsInfoBox variant="warning" icon="shield-off">
          {t('advanced.scheduledReboot.deviceOwnerRequired')}
        </SettingsInfoBox>
      )}
      <SettingsSwitch
        label={t('advanced.scheduledReboot.enable')}
        hint={t('advanced.scheduledReboot.enableHint')}
        value={enabled}
        onValueChange={onEnabledChange}
        disabled={!isDeviceOwner}
      />
      {enabled && (
        <>
          {/* A row: TimeInput has flex: 1, which only means "full width" in a row */}
          <View style={styles.timeRow}>
            <TimeInput
              label={t('advanced.scheduledReboot.time')}
              value={time}
              onChange={onTimeChange}
              placeholder={DEFAULT_REBOOT_TIME}
              disabled={!isDeviceOwner}
            />
          </View>
          <DaySelector selectedDays={days} onDaysChange={onDaysChange} disabled={!isDeviceOwner} />
          {next && (
            <Text style={styles.next}>
              {t('advanced.scheduledReboot.next', { date: formatNextReboot(next, i18n.language) })}
            </Text>
          )}
          <Text style={styles.hint}>{t('advanced.scheduledReboot.guard')}</Text>
        </>
      )}
    </SettingsSection>
  );
};

const makeStyles = ({ Colors, Typography }: ThemeTokens) => StyleSheet.create({
  timeRow: {
    flexDirection: 'row',
    marginVertical: Spacing.sm,
  },
  next: {
    ...Typography.body,
    color: Colors.textPrimary,
    marginTop: Spacing.sm,
  },
  hint: {
    ...Typography.caption,
    color: Colors.textSecondary,
    marginTop: Spacing.xs,
  },
});

export default ScheduledRebootSection;
