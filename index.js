/**
 * @format
 */

import 'react-native-gesture-handler';
import { AppRegistry, AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import App from './App';
import { name as appName } from './app.json';
import { CLOUD_ENABLED } from './src/config/features';
import { CloudSyncService } from './src/utils/CloudSyncService';

/**
 * Global JS error handler.
 *
 * A fatal JS error in a release build makes React Native throw on the native side, which
 * used to end in the system "app has stopped" dialog on a kiosk nobody is watching. The
 * error is now recorded first (readable after the restart under @last_js_crash), then
 * handed to the default handler: the native crash that follows is caught by CrashGuard
 * (MainApplication), which logs it and schedules a clean restart on an unattended device.
 * Swallowing the error instead would leave a half-broken UI on screen with no restart.
 *
 * Non-fatal errors and development builds keep React Native's own behaviour (redbox).
 */
const defaultErrorHandler = ErrorUtils.getGlobalHandler();
ErrorUtils.setGlobalHandler((error, isFatal) => {
  if (isFatal && !__DEV__) {
    try {
      AsyncStorage.setItem(
        '@last_js_crash',
        JSON.stringify({
          at: new Date().toISOString(),
          message: String(error?.message ?? error),
          stack: String(error?.stack ?? '').slice(0, 4000),
        }),
      ).catch(() => {});
    } catch {
      // Recording the crash must never be what prevents the restart.
    }
    // Give the write a moment to reach the disk before the process goes down.
    setTimeout(() => defaultErrorHandler?.(error, isFatal), 300);
    return;
  }
  defaultErrorHandler?.(error, isFatal);
});

AppRegistry.registerComponent(appName, () => App);

/**
 * Cloud heartbeat for when FreeKiosk is backgrounded (External App mode).
 *
 * React Native stops dispatching JS timers once the activity pauses, so the 30s
 * heartbeat interval in CloudSyncService simply stops running and the cloud reports the
 * device offline after two minutes. KioskWatchdogService starts this task on its own
 * native ticker instead; running as a headless task is what re-arms JS timers, so the
 * heartbeat (and the command poll it triggers) executes normally.
 */
AppRegistry.registerHeadlessTask(
  'CloudHeartbeat',
  () => async () => {
    if (!CLOUD_ENABLED) return;
    // In the foreground the JS interval sends the heartbeat. The task is allowed to start
    // there only so a service restart cannot crash the app (CloudHeartbeatTaskService).
    if (AppState.currentState === 'active') return;
    try {
      await CloudSyncService.sendHeartbeat();
    } catch {
      // Never throw out of a headless task: it would be logged as a crash and the
      // next tick retries anyway.
    }
  },
);
