/**
 * Optional hardware permissions (camera, microphone, Bluetooth, location).
 *
 * MainActivity used to request all of these at every start, whether or not anything
 * needed them. On a device that is not Device Owner they are now asked for here only,
 * on a tap, and a row is listed only while a feature that needs it is switched on.
 * A Device Owner still gets them granted silently at start-up.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import KioskModule, { HardwarePermissionKind } from '../../utils/KioskModule';
import { KEYS } from '../../utils/storage';
import { Colors, Spacing, Typography } from '../../theme';
import SettingsSection from './SettingsSection';

interface Row {
  kind: HardwarePermissionKind;
  label: string;
  /** Why it is listed: the feature(s) currently switched on that need it. */
  reasons: string[];
}

const isOn = (value: string | null | undefined): boolean => value === 'true';

/** Which permissions the current configuration has a use for. */
async function loadRelevantRows(): Promise<Row[]> {
  const keys = [
    KEYS.DISPLAY_MODE,
    KEYS.SCREENSAVER_MOTION_ENABLED,
    KEYS.CAMERA_STREAM_ENABLED,
    KEYS.MQTT_CAMERA_ENABLED,
    KEYS.STATUS_BAR_SHOW_BLUETOOTH,
    KEYS.LOCKSCREEN_BLUETOOTH_ENABLED,
    KEYS.STATUS_BAR_SHOW_WIFI,
    KEYS.LOCKSCREEN_WIFI_ENABLED,
    KEYS.CLOUD_ENROLLED,
  ];
  const stored = Object.fromEntries(await AsyncStorage.multiGet(keys));

  // An unset display mode is the WebView, where a page may ask for camera/microphone
  // (WebRTC, getUserMedia). There is no separate switch for that, so the mode is the flag.
  const webView = (stored[KEYS.DISPLAY_MODE] ?? 'webview') === 'webview';

  const camera: string[] = [];
  if (isOn(stored[KEYS.SCREENSAVER_MOTION_ENABLED])) camera.push('deteksi gerak');
  if (isOn(stored[KEYS.CAMERA_STREAM_ENABLED])) camera.push('streaming kamera');
  if (isOn(stored[KEYS.MQTT_CAMERA_ENABLED])) camera.push('kamera MQTT');
  if (webView) camera.push('halaman web (WebRTC)');

  const microphone: string[] = webView ? ['halaman web (WebRTC)'] : [];

  const bluetooth: string[] = [];
  if (isOn(stored[KEYS.STATUS_BAR_SHOW_BLUETOOTH])) bluetooth.push('ikon Bluetooth di status bar');
  if (isOn(stored[KEYS.LOCKSCREEN_BLUETOOTH_ENABLED])) bluetooth.push('kontrol Bluetooth');

  const location: string[] = [];
  if (isOn(stored[KEYS.STATUS_BAR_SHOW_WIFI])) location.push('nama Wi-Fi di status bar');
  if (isOn(stored[KEYS.LOCKSCREEN_WIFI_ENABLED])) location.push('kontrol Wi-Fi');
  if (isOn(stored[KEYS.CLOUD_ENROLLED])) location.push('lokasi perangkat di cloud');

  const rows: Row[] = [
    { kind: 'camera', label: 'Kamera', reasons: camera },
    { kind: 'microphone', label: 'Mikrofon', reasons: microphone },
    { kind: 'bluetooth', label: 'Bluetooth', reasons: bluetooth },
    { kind: 'location', label: 'Lokasi', reasons: location },
  ];
  return rows.filter(row => row.reasons.length > 0);
}

const OptionalHardwarePermissions: React.FC = () => {
  const [rows, setRows] = useState<Row[]>([]);
  const [granted, setGranted] = useState<Partial<Record<HardwarePermissionKind, boolean>>>({});

  const refresh = useCallback(async () => {
    try {
      setRows(await loadRelevantRows());
      if (KioskModule?.checkHardwarePermissions) {
        setGranted(await KioskModule.checkHardwarePermissions());
      }
    } catch (e) {
      console.warn('[OptionalHardwarePermissions] refresh failed', e);
    }
  }, []);

  useEffect(() => {
    refresh();
    // The runtime dialog and the app details screen both take the app out of the
    // foreground; re-read the state when it comes back.
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  if (rows.length === 0) return null;

  return (
    <SettingsSection title="Izin Perangkat Keras (Opsional)" icon="shield-check">
      <Text style={styles.intro}>
        Hanya izin yang dibutuhkan oleh fitur yang sedang aktif yang ditampilkan di sini. Aplikasi tidak lagi
        memintanya otomatis saat dibuka.
      </Text>
      {rows.map(row => {
        const ok = granted[row.kind] === true;
        return (
          <View key={row.kind} style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.name}>
                {ok ? '✅' : '❌'} {row.label}
              </Text>
              <Text style={styles.desc}>Dipakai oleh: {row.reasons.join(', ')}.</Text>
            </View>
            {!ok && (
              <TouchableOpacity
                style={styles.btn}
                activeOpacity={0.7}
                onPress={async () => {
                  await KioskModule?.requestHardwarePermission?.(row.kind).catch(() => false);
                  setTimeout(refresh, 800);
                }}
              >
                <Text style={styles.btnText}>Izinkan</Text>
              </TouchableOpacity>
            )}
          </View>
        );
      })}
    </SettingsSection>
  );
};

const styles = StyleSheet.create({
  intro: {
    ...Typography.caption,
    fontSize: 11,
    color: Colors.textSecondary,
    lineHeight: 15,
    marginBottom: Spacing.xs,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: Spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: Colors.divider,
  },
  rowText: { flex: 1, marginRight: Spacing.sm },
  name: {
    ...Typography.body,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  desc: {
    ...Typography.caption,
    fontSize: 11,
    color: Colors.textSecondary,
    lineHeight: 15,
  },
  btn: {
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: 6,
  },
  btnText: {
    ...Typography.caption,
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
});

export default OptionalHardwarePermissions;
