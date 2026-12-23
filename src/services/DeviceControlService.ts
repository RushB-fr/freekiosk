/**
 * FreeKiosk v1.2 - DeviceControlService
 * Centralized device control layer - used by REST API and future MDM
 */

import { NativeModules, DeviceEventEmitter } from 'react-native';
import RNBrightness from '../utils/BrightnessModule';
import UpdateModule from '../utils/UpdateModule';

const { KioskModule, SystemInfoModule } = NativeModules;

export interface BatteryStatus {
  level: number;
  charging: boolean;
  plugged: 'usb' | 'ac' | 'wireless' | 'none';
  /** False on a device with no battery (a TV or a box); level and charging are then meaningless. */
  present: boolean;
}

export interface ScreenStatus {
  on: boolean;
  brightness: number;
  screensaverActive: boolean;
  scheduledSleep: boolean;
}

export interface WebViewStatus {
  currentUrl: string;
  canGoBack: boolean;
  loading: boolean;
}

export interface DeviceInfo {
  ip: string;
  hostname: string;
  uptime: number;
  version: string;
  isDeviceOwner: boolean;
  kioskMode: boolean;
  freeStorageMb: number;
  freeMemoryMb: number;
  model: string;
  manufacturer: string;
  androidVersion: string;
  /** #300: Settings.Secure.ANDROID_ID, a stable identifier per tablet. Absent when unreadable. */
  androidId?: string;
  /** #442: hardware serial number (Build.getSerial()). Device Owner only, absent otherwise. */
  serialNumber?: string;
  /** #442: IMEI of the first slot (MEID on CDMA-only). Device Owner with telephony only. */
  imei?: string;
}

export interface WifiStatus {
  ssid: string;
  signalStrength: number;
  connected: boolean;
  /** True when the active network is Ethernet (a TV box often has no Wi-Fi). */
  ethernet?: boolean;
}

/**
 * Cellular state, deliberately shaped like WifiStatus.
 *
 * `networkType` is '' and `signalDbm` is null whenever READ_PHONE_STATE is not held,
 * which is every Play Store build: the src/playstore overlay strips it. `connected`,
 * `carrier` and `airplaneMode` need no permission and are always reported, so a Play
 * build still shows whether the tablet has mobile data and whether someone put it in
 * airplane mode.
 */
export interface CellularStatus {
  connected: boolean;
  carrier: string;
  networkType: string;
  signalDbm: number | null;
  airplaneMode: boolean;
}

export interface DeviceStatus {
  battery: BatteryStatus;
  screen: ScreenStatus;
  webview: WebViewStatus;
  device: DeviceInfo;
  wifi: WifiStatus;
  cellular: CellularStatus;
  timestamp: number;
}

// Callbacks for WebView control (set by KioskScreen)
type WebViewReloadCallback = () => void;
type WebViewNavigateCallback = (url: string) => void;
type WebViewGetUrlCallback = () => string;
type ScreensaverCallback = (active: boolean) => void;
type GetScreensaverCallback = () => boolean;

class DeviceControlServiceClass {
  private webViewReloadCallback: WebViewReloadCallback | null = null;
  private webViewNavigateCallback: WebViewNavigateCallback | null = null;
  private webViewGetUrlCallback: WebViewGetUrlCallback | null = null;
  private screensaverCallback: ScreensaverCallback | null = null;
  private getScreensaverCallback: GetScreensaverCallback | null = null;
  private currentBrightness: number = 0.5;
  private kioskModeEnabled: boolean = false;
  private appVersion: string = '';
  private scheduledSleep: boolean = false;

  constructor() {
    // Source the version from the installed APK (same native source as the update
    // checker), so it's never a hardcoded literal that drifts from build.gradle.
    UpdateModule.getCurrentVersion()
      .then(info => { this.appVersion = info.versionName; })
      .catch(() => { /* leave empty if unavailable */ });
  }

  // Register callbacks from KioskScreen
  registerWebViewCallbacks(
    reload: WebViewReloadCallback,
    navigate: WebViewNavigateCallback,
    getUrl: WebViewGetUrlCallback
  ) {
    this.webViewReloadCallback = reload;
    this.webViewNavigateCallback = navigate;
    this.webViewGetUrlCallback = getUrl;
  }

  registerScreensaverCallbacks(
    setActive: ScreensaverCallback,
    getActive: GetScreensaverCallback
  ) {
    this.screensaverCallback = setActive;
    this.getScreensaverCallback = getActive;
  }

  setKioskMode(enabled: boolean) {
    this.kioskModeEnabled = enabled;
  }

  setAppVersion(version: string) {
    this.appVersion = version;
  }

  setScheduledSleep(sleeping: boolean) {
    this.scheduledSleep = sleeping;
  }

  // ==================== READ OPERATIONS ====================

  async getStatus(): Promise<DeviceStatus> {
    const [battery, screen, webview, device, wifi, cellular] = await Promise.all([
      this.getBatteryStatus(),
      this.getScreenStatus(),
      this.getWebViewStatus(),
      this.getDeviceInfo(),
      this.getWifiStatus(),
      this.getCellularStatus(),
    ]);

    return {
      battery,
      screen,
      webview,
      device,
      wifi,
      cellular,
      timestamp: Math.floor(Date.now() / 1000),
    };
  }

  async getBatteryStatus(): Promise<BatteryStatus> {
    try {
      if (KioskModule?.getBatteryStatus) {
        const status = await KioskModule.getBatteryStatus();
        return {
          level: status.level || 0,
          charging: status.charging || false,
          plugged: status.plugged || 'none',
          present: status.present !== false,
        };
      }
    } catch (error) {
      console.warn('DeviceControlService: getBatteryStatus error', error);
    }
    return { level: 0, charging: false, plugged: 'none', present: true };
  }

  async getScreenStatus(): Promise<ScreenStatus> {
    const screensaverActive = this.getScreensaverCallback?.() || false;

    // #242: read the brightness actually in effect. This used to report
    // this.currentBrightness, which only setBrightness() below ever wrote and which
    // nothing calls, so the value was the 0.5 initialiser for the whole life of the
    // process. Every cloud heartbeat therefore reported 50% for every device
    // (CloudSyncService sends status.screen.brightness), regardless of the panel.
    let brightness = this.currentBrightness;
    try {
      const actual = await RNBrightness.getBrightnessLevel();
      if (typeof actual === 'number') {
        brightness = actual;
        this.currentBrightness = actual;
      }
    } catch (error) {
      console.warn('DeviceControlService: getBrightnessLevel error', error);
    }

    return {
      on: !screensaverActive,
      brightness: Math.round(brightness * 100),
      screensaverActive,
      scheduledSleep: this.scheduledSleep,
    };
  }

  async getWebViewStatus(): Promise<WebViewStatus> {
    return {
      currentUrl: this.webViewGetUrlCallback?.() || '',
      canGoBack: false, // TODO: implement
      loading: false, // TODO: implement
    };
  }

  async getDeviceInfo(): Promise<DeviceInfo> {
    let isDeviceOwner = false;
    try {
      if (KioskModule?.isDeviceOwner) {
        isDeviceOwner = await KioskModule.isDeviceOwner();
      }
    } catch (error) {
      console.warn('DeviceControlService: isDeviceOwner error', error);
    }

    const ip = await this.getLocalIpAddress();

    let freeStorageMb = 0;
    let freeMemoryMb = 0;
    let model = '';
    let manufacturer = '';
    let androidVersion = '';
    let androidId = '';
    let serialNumber = '';
    let imei = '';
    let uptime = 0;
    try {
      if (KioskModule?.getStorageInfo) {
        const storage = await KioskModule.getStorageInfo();
        freeStorageMb = storage.availableMB || 0;
      }
      if (KioskModule?.getMemoryInfo) {
        const memory = await KioskModule.getMemoryInfo();
        freeMemoryMb = memory.availableMB || 0;
      }
      if (KioskModule?.getSystemInfo) {
        const sys = await KioskModule.getSystemInfo();
        model = sys.model || '';
        manufacturer = sys.manufacturer || '';
        androidVersion = sys.androidVersion || '';
        androidId = sys.androidId || '';
        serialNumber = sys.serialNumber || '';
        imei = sys.imei || '';
        uptime = sys.uptimeSeconds || 0;
      }
    } catch (error) {
      console.warn('DeviceControlService: storage/memory/system error', error);
    }

    return {
      ip,
      hostname: 'freekiosk',
      uptime,
      version: this.appVersion,
      isDeviceOwner,
      kioskMode: this.kioskModeEnabled,
      freeStorageMb,
      freeMemoryMb,
      model,
      manufacturer,
      androidVersion,
      ...(androidId ? { androidId } : {}),
      ...(serialNumber ? { serialNumber } : {}),
      ...(imei ? { imei } : {}),
    };
  }

  async getWifiStatus(): Promise<WifiStatus> {
    try {
      if (KioskModule?.getWifiInfo) {
        const info = await KioskModule.getWifiInfo();
        return {
          ssid: info.ssid || '',
          signalStrength: info.rssi || 0,
          connected: info.connected || false,
          ethernet: info.ethernet || false,
        };
      }
    } catch (error) {
      console.warn('DeviceControlService: getWifiInfo error', error);
    }
    return { ssid: '', signalStrength: 0, connected: false };
  }

  async getCellularStatus(): Promise<CellularStatus> {
    try {
      if (SystemInfoModule?.getCellularInfo) {
        const info = await SystemInfoModule.getCellularInfo();
        return {
          connected: info.isConnected || false,
          carrier: info.carrier || '',
          networkType: info.networkType || '',
          signalDbm: typeof info.signalDbm === 'number' ? info.signalDbm : null,
          airplaneMode: info.airplaneMode || false,
        };
      }
    } catch (error) {
      console.warn('DeviceControlService: getCellularInfo error', error);
    }
    return {
      connected: false,
      carrier: '',
      networkType: '',
      signalDbm: null,
      airplaneMode: false,
    };
  }

  async getLocalIpAddress(): Promise<string> {
    try {
      if (KioskModule?.getLocalIpAddress) {
        return await KioskModule.getLocalIpAddress();
      }
    } catch (error) {
      console.warn('DeviceControlService: getLocalIpAddress error', error);
    }
    return '0.0.0.0';
  }

  // ==================== CONTROL OPERATIONS ====================

  async setBrightness(value: number): Promise<boolean> {
    try {
      // Clamp value between 0 and 100
      const clamped = Math.max(0, Math.min(100, value));
      const normalized = clamped / 100;
      
      // #242: a caller asking this layer for a brightness means it to last, so it
      // goes through setDefaultBrightness and reaches the native mirror plus
      // Settings.System, rather than a window override the next wake would drop.
      await RNBrightness.setDefaultBrightness(normalized);
      this.currentBrightness = normalized;
      
      // Emit event for UI updates
      DeviceEventEmitter.emit('brightnessChanged', normalized);
      
      return true;
    } catch (error) {
      console.error('DeviceControlService: setBrightness error', error);
      return false;
    }
  }

  async screenOn(): Promise<boolean> {
    try {
      // Use native method to turn screen ON with WakeLock
      if (KioskModule?.turnScreenOn) {
        await KioskModule.turnScreenOn();
      } else {
        // Fallback: deactivate screensaver and restore brightness
        if (this.screensaverCallback) {
          this.screensaverCallback(false);
        }
        await RNBrightness.setBrightnessLevel(this.currentBrightness);
      }
      
      return true;
    } catch (error) {
      console.error('DeviceControlService: screenOn error', error);
      return false;
    }
  }

  async screenOff(): Promise<boolean> {
    try {
      // Use native method to turn screen OFF (dim to minimum)
      if (KioskModule?.turnScreenOff) {
        await KioskModule.turnScreenOff();
      } else {
        // Fallback: activate screensaver (dims screen)
        if (this.screensaverCallback) {
          this.screensaverCallback(true);
        }
      }
      
      return true;
    } catch (error) {
      console.error('DeviceControlService: screenOff error', error);
      return false;
    }
  }

  async reloadWebView(): Promise<boolean> {
    try {
      if (this.webViewReloadCallback) {
        this.webViewReloadCallback();
        return true;
      }
      return false;
    } catch (error) {
      console.error('DeviceControlService: reloadWebView error', error);
      return false;
    }
  }

  async navigateToUrl(url: string): Promise<boolean> {
    try {
      if (this.webViewNavigateCallback) {
        this.webViewNavigateCallback(url);
        return true;
      }
      return false;
    } catch (error) {
      console.error('DeviceControlService: navigateToUrl error', error);
      return false;
    }
  }

  async speak(text: string): Promise<boolean> {
    try {
      if (KioskModule?.speak) {
        await KioskModule.speak(text);
        return true;
      }
      return false;
    } catch (error) {
      console.error('DeviceControlService: speak error', error);
      return false;
    }
  }

  // ==================== BRIGHTNESS TRACKING ====================

  updateCurrentBrightness(value: number) {
    this.currentBrightness = value;
  }
}

// Singleton instance
const DeviceControlService = new DeviceControlServiceClass();
export default DeviceControlService;
