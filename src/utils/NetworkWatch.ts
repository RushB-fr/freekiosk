import { NativeEventEmitter, NativeModules } from 'react-native';

/**
 * The app's default network changed (NetworkWatchModule.kt): a new network such as a VPN coming
 * up, or a change of its VPN or validated state. Used to retry a failed page at once.
 */
export interface DefaultNetworkChange {
  reason: 'available' | 'capabilities';
  vpn: boolean;
  validated: boolean;
}

/** Subscribes to default network changes; returns the unsubscribe function. A no-op without the native module (tests, iOS). */
export function onDefaultNetworkChange(handler: (change: DefaultNetworkChange) => void): () => void {
  const module = NativeModules.NetworkWatchModule;
  if (!module) {
    return () => {};
  }
  const subscription = new NativeEventEmitter(module).addListener('freekioskDefaultNetworkChanged', handler);
  return () => subscription.remove();
}
