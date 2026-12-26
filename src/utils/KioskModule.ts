import { NativeModules } from 'react-native';

interface KioskModuleInterface {
  exitKioskMode(): Promise<boolean>;
  startLockTask(externalAppPackage?: string | null, allowPowerButton?: boolean, allowNotifications?: boolean, allowSystemInfo?: boolean, allowEmergencyCall?: boolean): Promise<boolean>;
  stopLockTask(): Promise<boolean>;
  isInLockTaskMode(): Promise<boolean>;
  getLockTaskModeState(): Promise<number>;
  isDeviceOwner(): Promise<boolean>;
  hasUsageStatsPermission(): Promise<boolean>;
  requestUsageStatsPermission(): Promise<boolean>;
  shouldBlockAutoRelaunch(): Promise<boolean>;
  clearBlockAutoRelaunch(): Promise<boolean>;
  setBlockAutoRelaunch(block: boolean): Promise<boolean>;
  removeDeviceOwner(): Promise<boolean>;
  setScreenLockCompatMode(enabled: boolean): Promise<boolean>;
  // #201 — Block/unblock the factory reset option in system Settings (Device Owner user restriction)
  setFactoryResetBlocked(blocked: boolean): Promise<boolean>;
  setDefaultLauncherMode(enabled: boolean): Promise<boolean>;
  reboot(): Promise<boolean>;
  sendRemoteKey(key: string): Promise<boolean>;
  launchEmergencyDial(): Promise<boolean>;
  isSafetyHubEnabled(): Promise<boolean>;
  disableSafetyHub(): Promise<boolean>;
  // Screen control
  turnScreenOn(): Promise<boolean>;
  turnScreenOff(): Promise<boolean>;
  dimScreenForScheduledSleep(): Promise<boolean>;
  restoreScreenFromScheduledSleep(): Promise<boolean>;
  isScreenOn(): Promise<boolean>;
  setKeepScreenOn(enabled: boolean): Promise<boolean>;
  setAutoWakeOnScreenOff(enabled: boolean): Promise<boolean>;
  setScreenSchedulerSleepMode(mode: 'dim' | 'turn_off'): Promise<boolean>;
  // Wake Permissions & Diagnostics
  checkWakePermissions(): Promise<{
    canDrawOverlays: boolean;
    canScheduleExactAlarms: boolean;
    areNotificationsEnabled: boolean;
    isIgnoringBatteryOptimizations: boolean;
    isDeviceOwner: boolean;
    // USE_FULL_SCREEN_INTENT special access (Android 14+); always true below that
    canUseFullScreenIntent: boolean;
    // Device Owner, an active device admin, or the accessibility service can switch the screen off
    canTurnScreenOff: boolean;
  }>;
  // Opens the "full-screen notifications" special-access screen (Android 14+)
  requestFullScreenIntentPermission(): Promise<boolean>;
  // Optional hardware runtime permissions, asked only from the settings UI
  checkHardwarePermissions(): Promise<Record<HardwarePermissionKind, boolean>>;
  requestHardwarePermission(kind: HardwarePermissionKind): Promise<boolean>;
  canScheduleExactAlarms(): Promise<boolean>;
  requestScheduleExactAlarms(): Promise<boolean>;
  canDrawOverlays(): Promise<boolean>;
  requestOverlayPermission(): Promise<boolean>;
  areNotificationsEnabled(): Promise<boolean>;
  requestNotificationPermission(): Promise<boolean>;
  openOemBackgroundSettings(): Promise<boolean>;
  // Screen scheduler alarms (AlarmManager — works even when screen is off)
  scheduleScreenWake(wakeTimeMs: number): Promise<boolean>;
  scheduleScreenSleep(sleepTimeMs: number): Promise<boolean>;
  cancelScheduledScreenAlarms(): Promise<boolean>;
  // Mirror the schedule (DaySchedule[] as JSON, "[]" for legacy rules) so the native side
  // can chain the next alarm and restore both after a reboot without JS
  syncScreenSchedule(enabled: boolean, dailyJson: string): Promise<boolean>;
  // ADB Config PIN sync
  saveAdbPinHash(pin: string): Promise<boolean>;
  clearAdbPinHash(): Promise<boolean>;
  // Broadcast that settings are loaded after ADB config
  broadcastSettingsLoaded(): Promise<boolean>;
  // Pending ADB config (SharedPreferences bridge)
  getPendingAdbConfig(): Promise<Record<string, string> | null>;
  clearPendingAdbConfig(): Promise<boolean>;
  // Pending cloud enrollment left by Device Owner provisioning (setup-wizard QR)
  getPendingCloudEnrollment(): Promise<{
    enroll_token: string;
    cloud_url: string;
    org_id: string;
    /** 'qr' from the setup wizard, 'adb' from an ADB cloud_token. */
    source?: 'qr' | 'adb';
  } | null>;
  clearPendingCloudEnrollment(): Promise<boolean>;
  // Start the keep-alive foreground service when a feature needs the process to survive
  // being backgrounded (MQTT, or an enrolled device). No-op otherwise.
  ensureKeepAliveWatchdog(): Promise<boolean>;
  // Whether the app is already exempt from Doze. The request below is a no-op when it is,
  // so callers need this to tell "granted" from "the dialog did not open".
  isIgnoringBatteryOptimizations(): Promise<boolean>;
  // Open native Android settings
  openAndroidSettings(settingsPage?: string | null): Promise<boolean>;
  // Bring FreeKiosk's activity to foreground (used when screensaver activates in External App mode)
  bringToFront(): Promise<boolean>;
  // #180 — Gate the native tap-to-settings fallback to the kiosk screen only
  setKioskScreenActive(active: boolean): Promise<boolean>;
  // #135 — Dismiss the soft keyboard at the window level (works for WebView inputs too)
  hideKeyboard(): Promise<boolean>;
  // #177 — Pause/resume the content WebView's renderer (stops background audio/video).
  // tag is the React node handle of the WebView (from findNodeHandle).
  pauseWebView(tag: number): Promise<boolean>;
  resumeWebView(tag: number): Promise<boolean>;
  // Cloud sync keep-alive: CPU + WiFi lock so the heartbeat/poll loop survives screen-off
  // (otherwise the device drops off the cloud and can't be woken remotely).
  acquireCloudWakeLock(): Promise<boolean>;
  releaseCloudWakeLock(): Promise<boolean>;
  // Exempt from Doze/battery optimization (silent on Android 14+ Device Owner, else a
  // one-time system dialog). No-op in Play builds where the permission is stripped.
  requestIgnoreBatteryOptimizations(): Promise<boolean>;
  isIgnoringBatteryOptimizations(): Promise<boolean>;
  // Keep OTG Always On (Nyalakan OTG Selalu)
  setOtgAlwaysOn(enabled: boolean): Promise<boolean>;
  getConnectedUsbDevicesCount(): Promise<number>;
  openOemOtgSettings(): Promise<boolean>;
  // Thermal Protection (Overheat popup auto-dismiss + cool-down)
  setThermalProtectionEnabled(enabled: boolean): Promise<boolean>;
  getThermalStatus(): Promise<{
    temperatureC: number;
    isOverheating: boolean;
    isCharging: boolean;
    isCoolingDown: boolean;
    // 0 normal, 1 warm (>= 42°C, backlight capped at 35%), 2 hot (>= 45°C, capped at 15%)
    level: number;
    brightnessCap: number;
    isAccessibilityEnabled: boolean;
  }>;
  openAccessibilitySettings(): Promise<boolean>;
}

export type HardwarePermissionKind = 'camera' | 'microphone' | 'location' | 'bluetooth' | 'nearbyWifi';

const { KioskModule } = NativeModules;

export default KioskModule as KioskModuleInterface;
