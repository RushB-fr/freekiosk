/**
 * FreeKiosk - Simplified Display / Schedule Tab
 * Focused strictly on: Tablet Daily Schedule (On/Off) and Brightness.
 */

import React, { useState, useEffect, useCallback } from 'react';
import KioskModule from '../../../utils/KioskModule';
import AutoBrightnessModule from '../../../utils/AutoBrightnessModule';
import { View, StyleSheet, Text, TouchableOpacity } from 'react-native';
import {
  SettingsSection,
  SettingsSwitch,
  SettingsSlider,
  SettingsInfoBox,
} from '../../../components/settings';
import DailyScheduleEditor from '../../../components/settings/DailyScheduleEditor';
import OptionalHardwarePermissions from '../../../components/settings/OptionalHardwarePermissions';
import { ScreenScheduleRule, DaySchedule } from '../../../types/screenScheduler';
import { Colors, Spacing, Typography } from '../../../theme';
import type { MediaItem } from '../../../types/mediaPlayer';

export interface DisplayTabProps {
  displayMode?: 'webview' | 'external_app' | 'media_player';
  
  // Brightness
  brightnessManagementEnabled?: boolean;
  onBrightnessManagementEnabledChange?: (value: boolean) => void;
  defaultBrightness: number;
  onDefaultBrightnessChange: (value: number) => void;
  autoBrightnessEnabled?: boolean;
  onAutoBrightnessEnabledChange?: (value: boolean) => void;
  autoBrightnessMin?: number;
  onAutoBrightnessMinChange?: (value: number) => void;
  autoBrightnessMax?: number;
  onAutoBrightnessMaxChange?: (value: number) => void;
  autoBrightnessOffset?: number;
  onAutoBrightnessOffsetChange?: (value: number) => void;
  currentLightLevel?: number;
  hasLightSensor?: boolean;
  
  // Status bar (compat)
  statusBarEnabled?: boolean;
  onStatusBarEnabledChange?: (value: boolean) => void;
  statusBarOnOverlay?: boolean;
  onStatusBarOnOverlayChange?: (value: boolean) => void;
  statusBarOnReturn?: boolean;
  onStatusBarOnReturnChange?: (value: boolean) => void;
  showBattery?: boolean;
  onShowBatteryChange?: (value: boolean) => void;
  showWifi?: boolean;
  onShowWifiChange?: (value: boolean) => void;
  showBluetooth?: boolean;
  onShowBluetoothChange?: (value: boolean) => void;
  showVolume?: boolean;
  onShowVolumeChange?: (value: boolean) => void;
  showTime?: boolean;
  onShowTimeChange?: (value: boolean) => void;
  statusBarTheme?: 'dark' | 'light';
  onStatusBarThemeChange?: (value: string) => void;
  
  // Keyboard mode (compat)
  keyboardMode?: string;
  onKeyboardModeChange?: (value: string) => void;
  
  // Zoom (compat)
  zoomLevel?: number;
  onZoomLevelChange?: (value: number) => void;
  zoomMode?: string;
  onZoomModeChange?: (value: string) => void;
  disableUserZoom?: boolean;
  onDisableUserZoomChange?: (value: boolean) => void;
  disableOverscroll?: boolean;
  onDisableOverscrollChange?: (value: boolean) => void;
  
  // Screensaver (compat)
  screensaverEnabled?: boolean;
  onScreensaverEnabledChange?: (value: boolean) => void;
  screensaverBrightness?: number;
  onScreensaverBrightnessChange?: (value: number) => void;
  inactivityEnabled?: boolean;
  onInactivityEnabledChange?: (value: boolean) => void;
  inactivityDelay?: string;
  onInactivityDelayChange?: (value: string) => void;
  motionEnabled?: boolean;
  onMotionEnabledChange?: (value: boolean) => void;
  motionAlwaysOn?: boolean;
  onMotionAlwaysOnChange?: (value: boolean) => void;
  motionCameraPosition?: 'front' | 'back';
  onMotionCameraPositionChange?: (position: 'front' | 'back') => void;
  motionSensitivity?: 'low' | 'medium' | 'high';
  onMotionSensitivityChange?: (value: string) => void;
  proximityEnabled?: boolean;
  onProximityEnabledChange?: (value: boolean) => void;
  availableCameras?: Array<{position: 'front' | 'back', id: string}>;
  screensaverType?: 'dim' | 'url' | 'video';
  onScreensaverTypeChange?: (value: 'dim' | 'url' | 'video') => void;
  screensaverUrl?: string;
  onScreensaverUrlChange?: (value: string) => void;
  screensaverVideoItems?: MediaItem[];
  onScreensaverVideoItemsChange?: (items: MediaItem[]) => void;
  screensaverVideoLoop?: boolean;
  onScreensaverVideoLoopChange?: (value: boolean) => void;
  screensaverKeepExternalApp?: boolean;
  onScreensaverKeepExternalAppChange?: (value: boolean) => void;
  
  // Screen Sleep Scheduler (PRIMARY)
  screenSchedulerEnabled: boolean;
  onScreenSchedulerEnabledChange: (value: boolean) => void;
  screenSchedulerRules?: ScreenScheduleRule[];
  onScreenSchedulerRulesChange?: (rules: ScreenScheduleRule[]) => void;
  dailySchedules?: DaySchedule[];
  onDailySchedulesChange?: (schedules: DaySchedule[]) => void;
  screenSchedulerWakeOnTouch: boolean;
  onScreenSchedulerWakeOnTouchChange: (value: boolean) => void;
  screenSchedulerSleepMode?: 'dim' | 'turn_off';
  onScreenSchedulerSleepModeChange?: (mode: 'dim' | 'turn_off') => void;
  onAddScheduleRule?: () => void;
  onEditScheduleRule?: (rule: ScreenScheduleRule) => void;
  
  // Keep Screen On
  keepScreenOn?: boolean;
  onKeepScreenOnChange?: (value: boolean) => void;
  autoWakeOnScreenOff?: boolean;
  onAutoWakeOnScreenOffChange?: (value: boolean) => void;

  // USB & OTG
  otgAlwaysOn?: boolean;
  onOtgAlwaysOnChange?: (value: boolean) => void;

  // Thermal Protection
  thermalProtectionEnabled?: boolean;
  onThermalProtectionEnabledChange?: (value: boolean) => void;
}

const DisplayTab: React.FC<DisplayTabProps> = ({
  defaultBrightness,
  onDefaultBrightnessChange,
  screenSchedulerEnabled,
  onScreenSchedulerEnabledChange,
  dailySchedules = [],
  onDailySchedulesChange = () => {},
  screenSchedulerWakeOnTouch,
  onScreenSchedulerWakeOnTouchChange,
  screenSchedulerSleepMode = 'dim',
  onScreenSchedulerSleepModeChange = () => {},
  keepScreenOn = true,
  onKeepScreenOnChange = () => {},
  autoWakeOnScreenOff = false,
  onAutoWakeOnScreenOffChange = () => {},
  otgAlwaysOn = false,
  onOtgAlwaysOnChange = () => {},
  thermalProtectionEnabled = true,
  onThermalProtectionEnabledChange = () => {},
}) => {
  const [canWriteSysBrightness, setCanWriteSysBrightness] = useState<boolean>(true);
  const [usbDeviceCount, setUsbDeviceCount] = useState<number>(0);
  const [thermalStatus, setThermalStatus] = useState<{
    temperatureC: number;
    isOverheating: boolean;
    isCharging: boolean;
    isCoolingDown: boolean;
    level?: number;
    brightnessCap?: number;
    isAccessibilityEnabled: boolean;
  } | null>(null);
  const [wakePerms, setWakePerms] = useState({
    canDrawOverlays: true,
    canScheduleExactAlarms: true,
    areNotificationsEnabled: true,
    isIgnoringBatteryOptimizations: true,
    isDeviceOwner: false,
    canUseFullScreenIntent: true,
    canTurnScreenOff: true,
  });

  const refreshWakePerms = useCallback(async () => {
    try {
      if (KioskModule?.checkWakePermissions) {
        const perms = await KioskModule.checkWakePermissions();
        if (perms && typeof perms === 'object') {
          setWakePerms({
            canDrawOverlays: Boolean(perms.canDrawOverlays),
            canScheduleExactAlarms: Boolean(perms.canScheduleExactAlarms),
            areNotificationsEnabled: Boolean(perms.areNotificationsEnabled),
            isIgnoringBatteryOptimizations: Boolean(perms.isIgnoringBatteryOptimizations),
            isDeviceOwner: Boolean(perms.isDeviceOwner),
            // Absent on an older native build: treat as granted rather than nag.
            canUseFullScreenIntent: perms.canUseFullScreenIntent !== false,
            canTurnScreenOff: perms.canTurnScreenOff !== false,
          });
        }
      }
    } catch (e) {
      console.warn('Failed to check wake permissions', e);
    }
  }, []);

  useEffect(() => {
    refreshWakePerms();
    AutoBrightnessModule?.canWriteSystemBrightness?.()
      .then((ok) => setCanWriteSysBrightness(Boolean(ok)))
      .catch(() => {});
    KioskModule?.getConnectedUsbDevicesCount?.()
      .then((count) => setUsbDeviceCount(typeof count === 'number' ? count : 0))
      .catch(() => {});
    KioskModule?.getThermalStatus?.()
      .then((st) => st && setThermalStatus(st))
      .catch(() => {});
  }, [refreshWakePerms]);

  const hasMissingPerms =
    !(wakePerms?.canDrawOverlays ?? true) ||
    !(wakePerms?.canScheduleExactAlarms ?? true) ||
    !(wakePerms?.areNotificationsEnabled ?? true) ||
    !(wakePerms?.canUseFullScreenIntent ?? true) ||
    !(wakePerms?.isIgnoringBatteryOptimizations ?? true);

  return (
    <View style={styles.container}>
      {/* 1. Penjadwalan Waktu Tablet Nyala / Mati */}
      <SettingsSection title="Jadwal Tablet Nyala / Mati" icon="power-sleep">
        <SettingsSwitch
          label="Aktifkan Penjadwalan Waktu"
          hint="Layar tablet akan otomatis hidup dan mati sesuai jadwal harian yang ditentukan di bawah."
          value={screenSchedulerEnabled}
          onValueChange={onScreenSchedulerEnabledChange}
        />

        {screenSchedulerEnabled && (
          <>
            {/* Mode Saat Jadwal Mati (Pilihan Utama: Dim vs Hybrid) */}
            <View style={styles.subSection}>
              <Text style={styles.subSectionTitle}>Mode Saat Jadwal Mati</Text>
              <Text style={styles.subSectionSubtitle}>
                Pilih apakah layar hanya diredupkan (anti-lockscreen) atau dimatikan total secara fisik.
              </Text>
              <View style={{ flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.xs }}>
                <TouchableOpacity
                  style={[
                    styles.modeChoiceBtn,
                    screenSchedulerSleepMode === 'dim' && styles.modeChoiceBtnActive
                  ]}
                  onPress={() => onScreenSchedulerSleepModeChange('dim')}
                  activeOpacity={0.7}
                >
                  <Text style={[
                    styles.modeChoiceTitle,
                    screenSchedulerSleepMode === 'dim' && styles.modeChoiceTitleActive
                  ]}>
                    ✓ Mode Dim (Hanya Redupkan)
                  </Text>
                  <Text style={styles.modeChoiceDesc}>
                    Kecerahan hardware 0%, layar hitam tapi app tetap di foreground. 100% aman dari lockscreen & selalu bangun di semua tablet.
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.modeChoiceBtn,
                    screenSchedulerSleepMode === 'turn_off' && styles.modeChoiceBtnActive
                  ]}
                  onPress={() => onScreenSchedulerSleepModeChange('turn_off')}
                  activeOpacity={0.7}
                >
                  <Text style={[
                    styles.modeChoiceTitle,
                    screenSchedulerSleepMode === 'turn_off' && styles.modeChoiceTitleActive
                  ]}>
                    ✓ Mode Hybrid (Dim + Mati Layar)
                  </Text>
                  <Text style={styles.modeChoiceDesc}>
                    Kecerahan di-dim ke 0% DULU, lalu layar dimatikan total (hemat daya IPS). Memerlukan izin bangun layar aktif.
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Status Perizinan Bangun Layar */}
            <View style={styles.subSection}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.xs }}>
                <Text style={styles.subSectionTitle}>Status Izin Bangun Layar</Text>
                <TouchableOpacity onPress={refreshWakePerms} activeOpacity={0.7}>
                  <Text style={{ ...Typography.caption, color: Colors.primary, fontWeight: '700' }}>Periksa Ulang ↻</Text>
                </TouchableOpacity>
              </View>

              {screenSchedulerSleepMode === 'dim' ? (
                <View style={styles.infoBoxDim}>
                  <Text style={styles.infoTextDim}>
                    💡 Mode Dim aktif: Tablet tidak memerlukan izin bangun khusus karena aplikasi tetap berjalan di latar depan (foreground) dan layar diredupkan ke 0%. Bebas dari risiko lockscreen dan batasan baterai Android.
                  </Text>
                  <Text style={[styles.infoTextDim, { marginTop: Spacing.xs }]}>
                    Catatan: lampu latar layar IPS tetap menyala saat diredupkan. Untuk jeda mati lebih dari 12 jam (hari libur / akhir pekan), layar akan dimatikan total secara otomatis HANYA jika tablet ini bisa mematikan dan membangunkan layarnya sendiri (Device Owner, atau semua izin Mode Hybrid aktif). Jika tidak, layar tetap diredupkan.
                  </Text>
                </View>
              ) : (
                <>
                  <Text style={styles.subSectionSubtitle}>
                    Mode Hybrid (Dim + Mati Layar) mematikan layar secara fisik, sehingga memerlukan izin sistem di bawah ini agar tablet dapat menyalakan layar otomatis di pagi hari.
                  </Text>

                  {hasMissingPerms && (
                    <View style={styles.warningBox}>
                      <Text style={styles.warningText}>
                        ⚠️ Ada izin yang belum aktif! Pada tablet ini, Mode Hybrid berisiko gagal menyalakan layar di pagi hari jika izin belum diberikan. Aktifkan izin di bawah, atau gunakan Mode Dim.
                      </Text>
                    </View>
                  )}

                  {/* Item 1: Display Over Apps */}
                  <View style={styles.permRow}>
                    <View style={{ flex: 1, marginRight: Spacing.sm }}>
                      <Text style={styles.permName}>
                        {wakePerms?.canDrawOverlays ? '✅' : '❌'} Tampil di Atas Aplikasi Lain
                      </Text>
                      <Text style={styles.permDesc}>
                        Diperlukan agar alarm dapat membuka layar aplikasi dari latar belakang.
                      </Text>
                    </View>
                    {!wakePerms?.canDrawOverlays && (
                      <TouchableOpacity
                        style={styles.grantBtn}
                        onPress={async () => {
                          await KioskModule?.requestOverlayPermission();
                          setTimeout(refreshWakePerms, 1000);
                        }}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.grantBtnText}>Aktifkan</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Item 2: Exact Alarm */}
                  <View style={styles.permRow}>
                    <View style={{ flex: 1, marginRight: Spacing.sm }}>
                      <Text style={styles.permName}>
                        {wakePerms?.canScheduleExactAlarms ? '✅' : '❌'} Alarm & Pengingat Tepat Waktu
                      </Text>
                      <Text style={styles.permDesc}>
                        Diperlukan agar jam bangun pagi tidak ditunda oleh mode hemat daya Android (Doze).
                      </Text>
                    </View>
                    {!wakePerms?.canScheduleExactAlarms && (
                      <TouchableOpacity
                        style={styles.grantBtn}
                        onPress={async () => {
                          await KioskModule?.requestScheduleExactAlarms();
                          setTimeout(refreshWakePerms, 1000);
                        }}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.grantBtnText}>Aktifkan</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Item 3: Notifications */}
                  <View style={styles.permRow}>
                    <View style={{ flex: 1, marginRight: Spacing.sm }}>
                      <Text style={styles.permName}>
                        {wakePerms?.areNotificationsEnabled ? '✅' : '❌'} Izin Notifikasi Layar Penuh
                      </Text>
                      <Text style={styles.permDesc}>
                        Diperlukan Android 13/14 untuk menyalakan panel layar saat alarm berbunyi.
                      </Text>
                    </View>
                    {!wakePerms?.areNotificationsEnabled && (
                      <TouchableOpacity
                        style={styles.grantBtn}
                        onPress={async () => {
                          await KioskModule?.requestNotificationPermission();
                          setTimeout(refreshWakePerms, 1000);
                        }}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.grantBtnText}>Aktifkan</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Item 3b: Full-screen intent (Android 14+) */}
                  <View style={styles.permRow}>
                    <View style={{ flex: 1, marginRight: Spacing.sm }}>
                      <Text style={styles.permName}>
                        {wakePerms?.canUseFullScreenIntent ? '✅' : '❌'} Notifikasi Layar Penuh (Full-Screen Intent)
                      </Text>
                      <Text style={styles.permDesc}>
                        Wajib di Android 14+: tanpa akses ini alarm bangun hanya muncul sebagai banner dan layar bisa tetap mati.
                      </Text>
                    </View>
                    {!wakePerms?.canUseFullScreenIntent && (
                      <TouchableOpacity
                        style={styles.grantBtn}
                        onPress={async () => {
                          await KioskModule?.requestFullScreenIntentPermission?.();
                          setTimeout(refreshWakePerms, 1000);
                        }}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.grantBtnText}>Aktifkan</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Item 3c: something must be able to switch the screen off */}
                  {!wakePerms?.canTurnScreenOff && (
                    <View style={styles.warningBox}>
                      <Text style={styles.warningText}>
                        ⚠️ Tablet ini belum bisa mematikan layar secara fisik (bukan Device Owner, admin perangkat belum aktif, dan layanan aksesibilitas mati). Mode Hybrid hanya akan meredupkan layar.
                      </Text>
                    </View>
                  )}

                  {/* Item 4: Battery Optimization */}
                  <View style={styles.permRow}>
                    <View style={{ flex: 1, marginRight: Spacing.sm }}>
                      <Text style={styles.permName}>
                        {wakePerms?.isIgnoringBatteryOptimizations ? '✅' : '❌'} Optimasi Baterai (Bebas Batasan)
                      </Text>
                      <Text style={styles.permDesc}>
                        Mencegah Android mematikan proses FreeKiosk saat tablet dibiarkan semalaman.
                      </Text>
                    </View>
                    {!wakePerms?.isIgnoringBatteryOptimizations && (
                      <TouchableOpacity
                        style={styles.grantBtn}
                        onPress={async () => {
                          await KioskModule?.requestIgnoreBatteryOptimizations();
                          setTimeout(refreshWakePerms, 1000);
                        }}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.grantBtnText}>Buka</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* OEM special button */}
                  <TouchableOpacity
                    style={styles.oemBtn}
                    onPress={() => KioskModule?.openOemBackgroundSettings()}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.oemBtnText}>⚙️ Buka Pengaturan Khusus Tablet (Autostart / Pop-up)</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>

            {/* Bangunkan Layar Saat Disentuh */}
            <View style={styles.subSection}>
              <SettingsSwitch
                label="Bangunkan Layar Saat Disentuh"
                hint="Jika layar sedang mati/tidur, menyentuh layar akan menyalakannya sementara."
                value={screenSchedulerWakeOnTouch}
                onValueChange={onScreenSchedulerWakeOnTouchChange}
              />
            </View>

            {/* Jadwal Harian (Senin s/d Minggu) */}
            <View style={styles.subSection}>
              <Text style={styles.subSectionTitle}>Jadwal Harian (Senin s/d Minggu)</Text>
              <Text style={styles.subSectionSubtitle}>
                Tentukan jam aktif tablet untuk setiap harinya. Di luar jam ini atau pada hari libur, layar tablet akan otomatis mati (sleep).
              </Text>
              <DailyScheduleEditor
                schedules={dailySchedules}
                onChange={onDailySchedulesChange}
              />
            </View>
          </>
        )}
      </SettingsSection>

      {/* 2. Batas Waktu Layar (Screen Timeout) */}
      <SettingsSection title="Batas Waktu Layar (Screen Timeout)" icon="monitor">
        <SettingsSwitch
          label="Biarkan Layar Tetap Menyala (Keep Screen On)"
          hint={keepScreenOn
            ? "Layar tablet akan selalu menyala terus selama jam operasional (standar kiosk)."
            : "Mengikuti batas waktu layar tablet Android (layar mati otomatis setelah tidak disentuh sesuai pengaturan Android)."}
          value={keepScreenOn}
          onValueChange={onKeepScreenOnChange}
        />

        {!keepScreenOn && (
          <SettingsInfoBox variant="warning">
            <Text style={styles.infoTitle}>Mengikuti Pengaturan Bawaan Tablet:</Text>
            <Text style={styles.infoText}>
              Layar akan mati otomatis mengikuti durasi Screen Timeout Android (misal 30 detik atau 1 menit).
              Atur durasi waktu tunggu di menu Pengaturan Tablet Android → Tampilan → Batas Waktu Layar (Screen Timeout).
            </Text>
          </SettingsInfoBox>
        )}

        <SettingsSwitch
          label="Otomatis Nyalakan Layar saat Layar Mati"
          hint={autoWakeOnScreenOff
            ? "Layar akan langsung menyala kembali jika mati (misal jika tombol power ditekan tidak sengaja)."
            : "Layar tetap mati jika dimatikan tombol power atau sistem."}
          value={autoWakeOnScreenOff}
          onValueChange={onAutoWakeOnScreenOffChange}
        />
      </SettingsSection>

      {/* 3. Kecerahan Layar */}
      <SettingsSection title="Kecerahan Layar" icon="brightness-6">
        <SettingsSlider
          label="Tingkat Kecerahan"
          value={defaultBrightness}
          onValueChange={onDefaultBrightnessChange}
          minimumValue={0.05}
          maximumValue={1}
          step={0.05}
          valueDisplay={`${Math.round(defaultBrightness * 100)}%`}
          hint="Atur kecerahan layar tablet saat sedang menyala. Perubahan diterapkan secara langsung."
        />

        {!canWriteSysBrightness && (
          <View style={styles.permRow}>
            <View style={{ flex: 1, marginRight: Spacing.sm }}>
              <Text style={styles.permName}>⚠️ Izin Ubah Kecerahan Sistem</Text>
              <Text style={styles.permDesc}>
                Aktifkan izin ini agar tingkat kecerahan tetap tersimpan di sistem Android setelah restart atau layar mati.
              </Text>
            </View>
            <TouchableOpacity
              style={styles.grantBtn}
              onPress={async () => {
                await AutoBrightnessModule?.requestWriteSystemBrightnessAccess?.();
                setTimeout(() => {
                  AutoBrightnessModule?.canWriteSystemBrightness?.()
                    .then((ok) => setCanWriteSysBrightness(Boolean(ok)))
                    .catch(() => {});
                }, 1000);
              }}
              activeOpacity={0.7}
            >
              <Text style={styles.grantBtnText}>Izinkan</Text>
            </TouchableOpacity>
          </View>
        )}
      </SettingsSection>

      {/* 4. USB & OTG */}
      <SettingsSection title="USB & OTG" icon="usb">
        <SettingsSwitch
          label="Nyalakan OTG Selalu"
          hint="Menjaga koneksi USB OTG (barcode scanner, RFID, printer) tetap aktif terus menerus dan mencegah tablet mematikan daya OTG otomatis."
          value={otgAlwaysOn}
          onValueChange={(val) => {
            onOtgAlwaysOnChange(val);
            KioskModule?.getConnectedUsbDevicesCount?.()
              .then((count) => setUsbDeviceCount(typeof count === 'number' ? count : 0))
              .catch(() => {});
          }}
        />

        <View style={styles.subSection}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.xs }}>
            <Text style={styles.permName}>
              Perangkat USB/OTG Terdeteksi: {usbDeviceCount}
            </Text>
            <TouchableOpacity
              onPress={() => {
                KioskModule?.getConnectedUsbDevicesCount?.()
                  .then((count) => setUsbDeviceCount(typeof count === 'number' ? count : 0))
                  .catch(() => {});
              }}
              activeOpacity={0.7}
            >
              <Text style={{ ...Typography.caption, color: Colors.primary, fontWeight: '700' }}>Periksa Ulang ↻</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.permDesc}>
            Catatan: Pada beberapa merk tablet (Oppo, Realme, Vivo), pastikan sakelar "Koneksi OTG" di Pengaturan Sistem juga aktif jika perangkat USB belum terdeteksi.
          </Text>
          <TouchableOpacity
            style={styles.oemBtn}
            onPress={() => KioskModule?.openOemOtgSettings?.()}
            activeOpacity={0.7}
          >
            <Text style={styles.oemBtnText}>⚙️ Buka Pengaturan OTG Tablet</Text>
          </TouchableOpacity>
        </View>
      </SettingsSection>

      {/* 5. Proteksi Panas & Overheat */}
      <SettingsSection title="Proteksi Panas & Overheat" icon="shield-alert">
        <SettingsSwitch
          label="Tutup Pop-up Panas & Mode Pendinginan"
          hint="Otomatis menutup pop-up sistem saat tablet kepanasan dan menurunkan kecerahan bertahap: maksimal 35% mulai 42°C, maksimal 15% mulai 45°C, kembali normal di 40°C."
          value={thermalProtectionEnabled}
          onValueChange={(val) => {
            onThermalProtectionEnabledChange(val);
            KioskModule?.getThermalStatus?.()
              .then((st) => st && setThermalStatus(st))
              .catch(() => {});
          }}
        />

        {thermalProtectionEnabled && (
          <View style={styles.subSection}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.xs }}>
              <Text style={styles.permName}>
                Suhu Baterai: {thermalStatus ? `${thermalStatus.temperatureC.toFixed(1)}°C` : '—'}
                {thermalStatus?.isCoolingDown
                  ? ` (Mode Pendinginan Aktif — maks ${Math.round((thermalStatus.brightnessCap ?? 1) * 100)}%)`
                  : ''}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  KioskModule?.getThermalStatus?.()
                    .then((st) => st && setThermalStatus(st))
                    .catch(() => {});
                }}
                activeOpacity={0.7}
              >
                <Text style={{ ...Typography.caption, color: Colors.primary, fontWeight: '700' }}>Periksa ↻</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.permDesc}>
              Status Pengisian: {thermalStatus ? (thermalStatus.isCharging ? '⚡ Mengisi Daya' : '⏸️ Tidak Mengisi / Dijeda') : '—'}
            </Text>

            <View style={[styles.permRow, { marginTop: Spacing.xs }]}>
              <View style={{ flex: 1, marginRight: Spacing.sm }}>
                <Text style={styles.permName}>
                  {thermalStatus?.isAccessibilityEnabled ? '✅' : '❌'} Layanan Aksesibilitas (Auto-Klik Pop-up)
                </Text>
                <Text style={styles.permDesc}>
                  Diperlukan agar aplikasi dapat otomatis menekan tombol OK/Tutup pada pop-up overheat sistem Android.
                </Text>
              </View>
              {!thermalStatus?.isAccessibilityEnabled && (
                <TouchableOpacity
                  style={styles.grantBtn}
                  onPress={async () => {
                    await KioskModule?.openAccessibilitySettings?.();
                    setTimeout(() => {
                      KioskModule?.getThermalStatus?.()
                        .then((st) => st && setThermalStatus(st))
                        .catch(() => {});
                    }, 1500);
                  }}
                  activeOpacity={0.7}
                >
                  <Text style={styles.grantBtnText}>Aktifkan</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}
      </SettingsSection>

      {/* 6. Izin perangkat keras opsional (hanya untuk fitur yang diaktifkan) */}
      <OptionalHardwarePermissions />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingBottom: Spacing.xl,
  },
  subSection: {
    marginTop: Spacing.md,
    paddingTop: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.divider,
  },
  subSectionTitle: {
    ...Typography.subtitle,
    fontWeight: '700',
    color: Colors.textPrimary,
    marginBottom: Spacing.xs,
  },
  modeChoiceBtn: {
    flex: 1,
    padding: Spacing.md,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: Colors.border,
    backgroundColor: Colors.cardBackground,
  },
  modeChoiceBtnActive: {
    borderColor: Colors.primary,
    backgroundColor: '#f0f6ff',
  },
  modeChoiceTitle: {
    ...Typography.subtitle,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textSecondary,
    marginBottom: 4,
  },
  modeChoiceTitleActive: {
    color: Colors.primary,
  },
  modeChoiceDesc: {
    ...Typography.caption,
    fontSize: 11,
    color: Colors.textSecondary,
    lineHeight: 15,
  },
  warningBox: {
    backgroundColor: '#fff3cd',
    borderColor: '#ffeeba',
    borderWidth: 1,
    borderRadius: 8,
    padding: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  warningText: {
    ...Typography.caption,
    fontSize: 12,
    color: '#856404',
    lineHeight: 17,
    fontWeight: '600',
  },
  infoBoxDim: {
    backgroundColor: '#e8f4fd',
    borderColor: '#bee3f8',
    borderWidth: 1,
    borderRadius: 8,
    padding: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  infoTextDim: {
    ...Typography.caption,
    fontSize: 12,
    color: '#2b6cb0',
    lineHeight: 17,
    fontWeight: '600',
  },
  permRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: Spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: Colors.divider,
  },
  permName: {
    ...Typography.body,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  permDesc: {
    ...Typography.caption,
    fontSize: 11,
    color: Colors.textSecondary,
    lineHeight: 15,
  },
  grantBtn: {
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: 6,
  },
  grantBtnText: {
    ...Typography.caption,
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
  oemBtn: {
    marginTop: Spacing.sm,
    padding: Spacing.sm,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.cardBackground,
    alignItems: 'center',
  },
  oemBtnText: {
    ...Typography.caption,
    color: Colors.primary,
    fontWeight: '600',
    fontSize: 12,
  },
  subSectionSubtitle: {
    ...Typography.caption,
    color: Colors.textSecondary,
    marginBottom: Spacing.md,
    lineHeight: 18,
  },
  infoTitle: {
    ...Typography.label,
    fontWeight: '700',
    color: Colors.warningDark,
    marginBottom: Spacing.xs,
  },
  infoText: {
    ...Typography.body,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
});

export default DisplayTab;
