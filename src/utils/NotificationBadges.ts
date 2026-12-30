import { useEffect, useState } from 'react';
import { AppState, NativeEventEmitter, NativeModules } from 'react-native';

/**
 * Notification count badges on the Multi-App home grid (#428).
 *
 * NotificationBadgeListener.kt counts the active notifications per package (group summaries,
 * ongoing and foreground-service notifications and badge-less channels left out, like
 * Launcher3), NotificationBadgeModule.kt passes the counts here. Needs notification access,
 * granted in the Android settings or over ADB:
 *   adb shell cmd notification allow_listener com.freekiosk/com.freekiosk.NotificationBadgeListener
 */

/** Badge count per package name. A package with no badge is absent. */
export type BadgeCounts = Record<string, number>;

export interface NotificationAccessStatus {
  /** Notification access is given to FreeKiosk. */
  granted: boolean;
  /** The listener is bound right now (counts are live). */
  connected: boolean;
}

const EVENT = 'freekioskNotificationBadgesChanged';

const nativeModule = () => NativeModules.NotificationBadgeModule;

/** Text of the badge: '' for no badge, the count up to 99, then '99+'. */
export function formatBadgeCount(count: number | undefined): string {
  if (!count || count <= 0 || !Number.isFinite(count)) {
    return '';
  }
  return count > 99 ? '99+' : String(Math.floor(count));
}

/** Current counts. Empty without the native module (tests, iOS) or without notification access. */
export async function getBadgeCounts(): Promise<BadgeCounts> {
  const module = nativeModule();
  if (!module) {
    return {};
  }
  try {
    return (await module.getCounts()) ?? {};
  } catch {
    return {};
  }
}

export async function getNotificationAccessStatus(): Promise<NotificationAccessStatus> {
  const module = nativeModule();
  if (!module) {
    return { granted: false, connected: false };
  }
  try {
    return await module.getStatus();
  } catch {
    return { granted: false, connected: false };
  }
}

/** Opens the Android notification access screen. Resolves false when no settings screen could be opened. */
export async function openNotificationAccessSettings(): Promise<boolean> {
  const module = nativeModule();
  if (!module) {
    return false;
  }
  try {
    return await module.openAccessSettings();
  } catch {
    return false;
  }
}

/** Asks Android to bind the listener again (after access was granted while FreeKiosk ran). */
export async function requestNotificationListenerRebind(): Promise<void> {
  try {
    await nativeModule()?.requestRebind();
  } catch {
    // not fatal: the system binds it at the next start
  }
}

/** Subscribes to count changes; returns the unsubscribe function. A no-op without the native module. */
export function onBadgeCountsChange(handler: (counts: BadgeCounts) => void): () => void {
  const module = nativeModule();
  if (!module) {
    return () => {};
  }
  const subscription = new NativeEventEmitter(module).addListener(EVENT, handler);
  return () => subscription.remove();
}

/**
 * Live badge counts while `enabled`, re-read when FreeKiosk comes back to the foreground and
 * whenever `refreshKey` changes (e.g. the grid shown again after an app was closed).
 */
export function useNotificationBadges(enabled: boolean, refreshKey?: unknown): BadgeCounts {
  const [counts, setCounts] = useState<BadgeCounts>({});

  useEffect(() => {
    if (!enabled) {
      setCounts({});
      return;
    }
    let active = true;
    const refresh = () => {
      getBadgeCounts().then(next => {
        if (active) {
          setCounts(next);
        }
      });
    };
    refresh();
    requestNotificationListenerRebind();
    const unsubscribe = onBadgeCountsChange(next => {
      if (active) {
        setCounts(next ?? {});
      }
    });
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') {
        refresh();
      }
    });
    return () => {
      active = false;
      unsubscribe();
      appState.remove();
    };
  }, [enabled, refreshKey]);

  return counts;
}
