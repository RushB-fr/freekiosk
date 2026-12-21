/**
 * Android runtime permissions, asked when the user turns on the feature that needs them.
 *
 * The app used to ask for all of them at launch, before anyone had chosen anything (a Play
 * review called it a takeover, #499). They are asked here instead, from the settings switch or
 * the wizard, while nothing is pinned: Android suppresses the prompt in lock task, so a kiosk
 * cannot ask later. A Device Owner already holds them (MainActivity grants them silently), so the
 * request returns at once without a prompt there.
 *
 * A refusal only degrades the feature (each native module handles a missing permission), so the
 * result is informative and the callers do not block on it.
 */
import { PermissionsAndroid, Permission, Platform } from 'react-native';

const P = PermissionsAndroid.PERMISSIONS;

/** Minimum API level of each permission that did not exist on every supported Android. */
const MIN_SDK: Partial<Record<Permission, number>> = {
  [P.BLUETOOTH_CONNECT]: 31,
  [P.BLUETOOTH_SCAN]: 31,
  [P.NEARBY_WIFI_DEVICES]: 33,
  [P.POST_NOTIFICATIONS]: 33,
};

export const PERMISSION_GROUPS = {
  /** Auto Wake: on Samsung a wake lock of an app without notifications is cancelled (#317). */
  notifications: [P.POST_NOTIFICATIONS],
  /** The Wi-Fi name (REST status, MQTT sensor) and the REST location endpoint. */
  location: [P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION],
  /** REST photo endpoint; the kiosk page's own camera (getUserMedia), asked by the wizard. */
  camera: [P.CAMERA],
  /** The kiosk page's own microphone, asked by the wizard. */
  microphone: [P.RECORD_AUDIO],
  /** Lock screen Wi-Fi control: the network scan. */
  wifiScan: [P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION, P.NEARBY_WIFI_DEVICES],
  /** Lock screen Bluetooth and audio output controls, status bar Bluetooth icon. */
  bluetooth: [P.BLUETOOTH_CONNECT, P.BLUETOOTH_SCAN],
} as const;

export type PermissionGroup = keyof typeof PERMISSION_GROUPS;

/**
 * Asks for the permissions of the given groups that are still missing, in one system request.
 * Resolves true when all of them are granted (or none applies to this Android version).
 */
export async function askPermissions(...groups: PermissionGroup[]): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const sdk = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
  const wanted = Array.from(new Set(groups.flatMap((g) => PERMISSION_GROUPS[g] as readonly Permission[])))
    .filter((p) => sdk >= (MIN_SDK[p] ?? 0));
  if (wanted.length === 0) return true;
  try {
    const missing: Permission[] = [];
    for (const p of wanted) {
      if (!(await PermissionsAndroid.check(p))) missing.push(p);
    }
    if (missing.length === 0) return true;
    const result = await PermissionsAndroid.requestMultiple(missing);
    return missing.every((p) => result[p] === PermissionsAndroid.RESULTS.GRANTED);
  } catch (error) {
    console.warn('[permissions] request failed:', error);
    return false;
  }
}
