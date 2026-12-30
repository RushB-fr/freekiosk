import React, { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { SettingsButton, SettingsInfoBox, SettingsSection, SettingsSwitch } from './index';
import { StorageService } from '../../utils/storage';
import {
  NotificationAccessStatus,
  getNotificationAccessStatus,
  openNotificationAccessSettings,
  requestNotificationListenerRebind,
} from '../../utils/NotificationBadges';
import { useThemedStyles, type ThemeTokens } from '../../theme';

const ADB_GRANT_COMMAND =
  'adb shell cmd notification allow_listener com.freekiosk/com.freekiosk.NotificationBadgeListener';

/**
 * Settings > General, Multi-App mode: notification count badges on the home grid tiles (#428).
 * Saved at once (like the appearance setting), read by the kiosk screen when it opens.
 */
const NotificationBadgesSection: React.FC = () => {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<NotificationAccessStatus>({ granted: false, connected: false });

  const refreshStatus = useCallback(async () => {
    const next = await getNotificationAccessStatus();
    if (next.granted && !next.connected) {
      await requestNotificationListenerRebind();
    }
    setStatus(next);
  }, []);

  useEffect(() => {
    StorageService.getNotificationBadgesEnabled().then(setEnabled);
    refreshStatus();
    // Back from the Android notification access screen
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        refreshStatus();
      }
    });
    return () => sub.remove();
  }, [refreshStatus]);

  const onToggle = async (value: boolean) => {
    setEnabled(value);
    await StorageService.saveNotificationBadgesEnabled(value);
    if (value) {
      refreshStatus();
    }
  };

  return (
    <SettingsSection title={t('general.notificationBadges.title')} icon="numeric">
      <SettingsSwitch
        label={t('general.notificationBadges.enable')}
        icon="numeric"
        hint={t('general.notificationBadges.enableHint')}
        value={enabled}
        onValueChange={onToggle}
      />
      {enabled && status.granted && (
        <SettingsInfoBox variant="success">
          <Text style={styles.infoText}>
            {status.connected
              ? t('general.notificationBadges.accessGranted')
              : t('general.notificationBadges.accessConnecting')}
          </Text>
        </SettingsInfoBox>
      )}
      {enabled && !status.granted && (
        <>
          <SettingsInfoBox variant="warning">
            <Text style={styles.infoText}>{t('general.notificationBadges.accessMissing')}</Text>
            <Text style={styles.code} selectable>
              {ADB_GRANT_COMMAND}
            </Text>
          </SettingsInfoBox>
          <SettingsButton
            title={t('general.notificationBadges.openAccess')}
            icon="cog"
            variant="outline"
            onPress={() => openNotificationAccessSettings()}
          />
        </>
      )}
    </SettingsSection>
  );
};

const makeStyles = ({ Colors }: ThemeTokens) =>
  StyleSheet.create({
    infoText: { color: Colors.textPrimary },
    code: { color: Colors.textPrimary, fontFamily: 'monospace', fontSize: 12, marginTop: 8 },
  });

export default NotificationBadgesSection;
