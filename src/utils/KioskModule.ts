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
  isScreenOn(): Promise<boolean>;
  setKeepScreenOn(enabled: boolean): Promise<boolean>;
  setAutoWakeOnScreenOff(enabled: boolean): Promise<boolean>;
  // Screen scheduler alarms (AlarmManager — works even when screen is off)
  scheduleScreenWake(wakeTimeMs: number): Promise<boolean>;
  scheduleScreenSleep(sleepTimeMs: number): Promise<boolean>;
  cancelScheduledScreenAlarms(): Promise<boolean>;
  // #149: open an intent: URI; resolves the native answer as a JSON string (see intentUri.ts)
  openIntentUri(uri: string, fromWebPage: boolean): Promise<string>;
  // #312: scheduled reboot. Re-reads the schedule from storage and (re-)arms or cancels the
  // native alarm. Resolves with the armed time in ms, 0 when nothing is armed.
  armScheduledReboot(): Promise<number>;
  // ADB Config PIN sync
  saveAdbPinHash(pin: string): Promise<boolean>;
  clearAdbPinHash(): Promise<boolean>;
  // Broadcast that settings are loaded after ADB config
  broadcastSettingsLoaded(): Promise<boolean>;
  // Pending ADB config (SharedPreferences bridge)
  getPendingAdbConfig(): Promise<Record<string, string> | null>;
  clearPendingAdbConfig(): Promise<boolean>;
  // Pending cloud enrollment left by Device Owner provisioning (setup-wizard QR)
  getPendingCloudEnrollment(): Promise<{ enroll_token: string; cloud_url: string; org_id: string } | null>;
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
  /** Android TV: the screensaver is showing, so a remote key wakes it (see MainActivity.dispatchKeyEvent). */
  setScreensaverShowing(active: boolean): Promise<boolean>;
  // Dashboard: report two-finger swipes as 'onNavGesture' events while a tile is shown
  setNavGestureEnabled(enabled: boolean): Promise<boolean>;
  // Dashboard: React tags of the tile views a sideways drag slides (-1 none, -2 not mounted)
  setNavSlideTiles(current: number, prev: number, next: number): Promise<boolean>;
  // #135 — Dismiss the soft keyboard at the window level (works for WebView inputs too)
  hideKeyboard(): Promise<boolean>;
  // Cloud sync keep-alive: CPU + WiFi lock so the heartbeat/poll loop survives screen-off
  // (otherwise the device drops off the cloud and can't be woken remotely).
  acquireCloudWakeLock(): Promise<boolean>;
  releaseCloudWakeLock(): Promise<boolean>;
  // Exempt from Doze/battery optimization (silent on Android 14+ Device Owner, else a
  // one-time system dialog). No-op in Play builds where the permission is stripped.
  requestIgnoreBatteryOptimizations(): Promise<boolean>;
  isIgnoringBatteryOptimizations(): Promise<boolean>;
}

const { KioskModule } = NativeModules;

export default KioskModule as KioskModuleInterface;
