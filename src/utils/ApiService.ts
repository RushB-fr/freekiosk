/**
 * ApiService.ts
 * Service pour connecter l'API REST à l'application React Native
 * Gère les commandes reçues et fournit le statut en temps réel
 *
 * The command dispatch logic lives in `executeAction()` so it can be reused by
 * BOTH the local REST/MQTT server (native `onApiCommand` events) AND the cloud
 * command channel (CloudCommandService). A single source of truth for actions.
 */

import { NativeModules, NativeEventEmitter, Platform } from 'react-native';
import { httpServer } from './HttpServerModule';
import { mqttClient } from './MqttModule';
import { StorageService } from './storage';
import { getSecureMqttPassword, readSecureApiKey } from './secureStorage';
import { isIntentUri, openIntentUri } from './intentUri';

const { HttpServerModule, MqttModule, SoundPlayer } = NativeModules;

export interface ApiCallbacks {
  onSetBrightness?: (value: number) => void;
  onScreenOn?: () => void;
  onScreenOff?: () => void;
  onScreensaverOn?: () => void;
  onScreensaverOff?: () => void;
  onWake?: () => void;
  onReload?: () => void;
  onSetUrl?: (url: string) => void;
  onTts?: (text: string) => void;
  onSetVolume?: (value: number) => Promise<boolean>;
  onRotationStart?: () => void;
  onRotationStop?: () => void;
  onToast?: (text: string) => void;
  onLaunchApp?: (packageName: string) => void;
  onExecuteJs?: (code: string) => void;
  onReboot?: () => void;
  onClearCache?: () => void;
  onOpenSettings?: () => void;
  onRemoteKey?: (key: string) => void;
  onAutoBrightnessEnable?: (min: number, max: number, offset?: number) => void;
  onAutoBrightnessDisable?: () => void;
  onSetMotionAlwaysOn?: (value: boolean) => void;
  onSetMode?: (mode: 'webview' | 'external_app' | 'media_player', target?: string) => void;
  /**
   * A live camera stream started (true) or ended (false). Motion detection must release the
   * camera while a stream is running: only one client can hold the sensor.
   */
  onCameraStreamStateChanged?: (streaming: boolean) => void;
  /**
   * Movement seen in the live camera stream. While a stream runs it is the only motion source:
   * the regular detector cannot open the same sensor.
   */
  onCameraStreamMotion?: () => void;
  onSetMqttImageAuto?: (stream: MqttImageStream, value: boolean) => void;
  onSetMqttImageInterval?: (stream: MqttImageStream, seconds: number) => void;
}

/**
 * Result of dispatching a single action. `ok=false` carries an error string so
 * the cloud command channel can report a meaningful failure back to the server.
 */
export interface ActionResult {
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

/** Image streams that can be published over MQTT. */
export type MqttImageStream = 'screenshot' | 'camera';

export interface AppStatus {
  currentUrl: string;
  canGoBack: boolean;
  loading: boolean;
  brightness: number;
  screensaverActive: boolean;
  screenOn?: boolean; // Track actual screen state (from power button)
  kioskMode: boolean;
  volume?: number;
  rotationEnabled?: boolean;
  rotationUrls?: string[];
  rotationInterval?: number;
  rotationCurrentIndex?: number;
  autoBrightnessEnabled?: boolean;
  autoBrightnessMin?: number;
  autoBrightnessMax?: number;
  scheduledSleep?: boolean;
  motionDetected?: boolean;
  motionAlwaysOn?: boolean;
  /** Sensitivity used by the stream-based motion detection */
  motionSensitivity?: 'low' | 'medium' | 'high';
}

const ok = (result?: Record<string, unknown>): ActionResult => ({ ok: true, result });
const fail = (error: string): ActionResult => ({ ok: false, error });

function isMqttImageStream(value: unknown): value is MqttImageStream {
  return value === 'screenshot' || value === 'camera';
}

class ApiServiceClass {
  private callbacks: ApiCallbacks = {};
  private eventEmitter: NativeEventEmitter | null = null;
  private commandSubscription: any = null;
  private cameraStreamSubscription: any = null;
  private cameraStreamMotionSubscription: any = null;
  private appStatus: AppStatus = {
    currentUrl: '',
    canGoBack: false,
    loading: false,
    brightness: 50,
    screensaverActive: false,
    screenOn: true, // Assume screen is ON by default
    kioskMode: false,
    scheduledSleep: false,
    motionDetected: false,
  };
  private isInitialized = false;
  // The kiosk screens relying on the service (see retain() / release()).
  private owners = 0;

  /** A kiosk screen starts relying on the service (pair with release()). */
  retain(): void {
    this.owners += 1;
  }

  /**
   * That screen is gone: the command listener and MQTT stop with the last one only. The kiosk
   * screen can be mounted twice in a row (an ADB config restarts the activity) and the first
   * one's cleanup runs after the second one's start, which must not cut what the second uses.
   */
  release(): void {
    this.owners = Math.max(0, this.owners - 1);
    if (this.owners === 0) {
      this.stopMqtt();
      this.destroy();
    }
  }

  /**
   * Initialize the API service and start listening for commands
   */
  async initialize(callbacks: ApiCallbacks): Promise<void> {
    // #231: always adopt the callbacks of the caller, even when already initialized.
    // The previous early return kept the ones captured on the very first mount, so if
    // KioskScreen was ever remounted (a new instance mounting before the old one runs its
    // cleanup), every REST/MQTT command kept driving the dead component tree: the command
    // was accepted, the state updated somewhere invisible, and nothing happened on screen.
    this.callbacks = callbacks;

    // Re-subscribe when the listener is gone (destroy() clears it), otherwise keep the
    // existing one so commands are not delivered twice.
    if (this.isInitialized && this.commandSubscription) {
      console.log('ApiService: Already initialized, callbacks refreshed');
      return;
    }

    if (Platform.OS === 'android' && HttpServerModule) {
      this.eventEmitter = new NativeEventEmitter(HttpServerModule);

      // Listen for API commands from native module
      // Defer to next tick to avoid CalledFromWrongThreadException
      // when react-native-screens manipulates views during commit on native thread
      this.commandSubscription?.remove();
      this.commandSubscription = this.eventEmitter.addListener(
        'onApiCommand',
        (event: { command: string; params: string }) => {
          setTimeout(() => this.handleCommand(event), 0);
        }
      );

      // Camera arbitration: the native stream manager tells us when it needs the camera
      this.cameraStreamSubscription = this.eventEmitter.addListener(
        'onCameraStreamState',
        (event: { streaming: boolean }) => {
          console.log('ApiService: Camera stream state', event.streaming);
          this.callbacks.onCameraStreamStateChanged?.(event.streaming === true);
        }
      );

      this.cameraStreamMotionSubscription = this.eventEmitter.addListener(
        'onCameraStreamMotion',
        () => {
          console.log('ApiService: Motion detected in camera stream');
          this.callbacks.onCameraStreamMotion?.();
        }
      );

      console.log('ApiService: Initialized and listening for commands');
    }

    this.isInitialized = true;

    // A stream may already be running (the kiosk screen remounts on settings reload, losing
    // its state). Ask the native side for the truth so motion detection stays out of the way.
    try {
      const streaming = await httpServer.isCameraStreaming();
      if (streaming) {
        console.log('ApiService: A camera stream is already running');
        this.callbacks.onCameraStreamStateChanged?.(true);
      }
    } catch (error) {
      // Older native module without the method, or server not started yet
    }
  }

  /**
   * Start the API server if enabled in settings
   */
  async autoStart(): Promise<void> {
    try {
      const enabled = await StorageService.getRestApiEnabled();
      if (!enabled) {
        console.log('ApiService: REST API disabled in settings');
        return;
      }

      const port = await StorageService.getRestApiPort();
      const { value: apiKey, readFailed } = await readSecureApiKey();
      const allowControl = await StorageService.getRestApiAllowControl();

      // Fail closed. KioskHttpServer skips its auth check entirely when no key is set,
      // which is the right behaviour for someone who deliberately runs without one. But
      // a key we could not read is not a key that is not there: on a device whose
      // Keystore is broken (#258) every read throws, and starting here would put an
      // unauthenticated server on the LAN for an owner who had set a key and had no way
      // of knowing. Refusing to start is visible; serving everything is not.
      if (readFailed) {
        console.error(
          'ApiService: refusing to start the REST server. The API key could not be read ' +
          'from secure storage, and starting without it would serve every endpoint ' +
          'unauthenticated on the local network. Re-enter the key in Settings > API, or ' +
          'clear it to run deliberately without authentication.',
        );
        return;
      }

      const result = await httpServer.startServer(port, apiKey || null, allowControl);
      console.log(`ApiService: Server started on ${result.ip}:${result.port}`);

      await this.pushCameraStreamSettings();
    } catch (error) {
      console.error('ApiService: Failed to auto-start server', error);
    }
  }

  /**
   * Push the live camera stream settings to the running server. Called on start and whenever
   * the settings change, so toggling the stream takes effect without restarting the server.
   */
  async pushCameraStreamSettings(): Promise<void> {
    try {
      await httpServer.updateCameraStreamSettings({
        enabled: await StorageService.getCameraStreamEnabled(),
        camera: await StorageService.getCameraStreamCamera(),
        fps: await StorageService.getCameraStreamFps(),
        quality: await StorageService.getCameraStreamQuality(),
        width: await StorageService.getCameraStreamWidth(),
        rotate: await StorageService.getCameraStreamRotate(),
      });
    } catch (error) {
      console.log('ApiService: Could not push camera stream settings', error);
    }
  }

  /**
   * Start the MQTT client if enabled in settings
   */
  async autoStartMqtt(): Promise<void> {
    const enabled = await StorageService.getMqttEnabled();
    if (!enabled) {
      throw new Error('MQTT is not enabled');
    }

    const brokerUrl = await StorageService.getMqttBrokerUrl();
    if (!brokerUrl) {
      throw new Error('Broker URL not configured');
    }

    const port = await StorageService.getMqttPort();
    const username = await StorageService.getMqttUsername();
    const password = await getSecureMqttPassword();
    const clientId = await StorageService.getMqttClientId();
    const baseTopic = await StorageService.getMqttBaseTopic();
    const discoveryPrefix = await StorageService.getMqttDiscoveryPrefix();
    const statusInterval = await StorageService.getMqttStatusInterval();
    const allowControl = await StorageService.getMqttAllowControl();
    const deviceName = await StorageService.getMqttDeviceName();

    // Image publishing (screenshot / camera snapshots) — all opt-in
    const screenshotEnabled = await StorageService.getMqttScreenshotEnabled();
    const screenshotAuto = await StorageService.getMqttScreenshotAuto();
    const screenshotInterval = await StorageService.getMqttScreenshotInterval();
    const screenshotQuality = await StorageService.getMqttScreenshotQuality();
    const screenshotMaxWidth = await StorageService.getMqttScreenshotMaxWidth();
    const cameraEnabled = await StorageService.getMqttCameraEnabled();
    const cameraAuto = await StorageService.getMqttCameraAuto();
    const cameraInterval = await StorageService.getMqttCameraInterval();
    const cameraQuality = await StorageService.getMqttCameraQuality();

    await mqttClient.start({
      brokerUrl,
      port,
      username: username || undefined,
      password: password || undefined,
      clientId: clientId || undefined,
      baseTopic,
      discoveryPrefix,
      statusInterval: statusInterval * 1000, // Convert seconds to ms
      allowControl,
      deviceName: deviceName || undefined,
      useTls: port === 8883,
      screenshotEnabled,
      screenshotAuto,
      screenshotInterval,
      screenshotQuality,
      screenshotMaxWidth,
      cameraEnabled,
      cameraAuto,
      cameraInterval,
      cameraQuality,
    });

    console.log(`ApiService: MQTT client started for ${brokerUrl}:${port}`);
  }

  /**
   * Stop MQTT client
   */
  async stopMqtt(): Promise<void> {
    try {
      await mqttClient.stop();
      console.log('ApiService: MQTT client stopped');
    } catch (error) {
      console.error('ApiService: Failed to stop MQTT', error);
    }
  }

  /**
   * Handle incoming API commands from the native HTTP/MQTT server.
   * Thin wrapper over executeAction() — the local server is fire-and-forget.
   */
  private handleCommand(event: { command: string; params: string }): void {
    console.log('ApiService: Received command', event.command);
    let params: Record<string, any> = {};
    try {
      params = JSON.parse(event.params || '{}');
    } catch (error) {
      console.error('ApiService: Invalid command params', error);
      return;
    }
    this.executeAction(event.command, params)
      .then(r => {
        if (!r.ok) console.warn('ApiService: action not applied', event.command, r.error);
      })
      .catch(error => console.error('ApiService: Error handling command', error));
  }

  /**
   * Dispatch a single action by command name. Shared by the local REST/MQTT
   * server and the cloud command channel. Returns a structured result so the
   * caller can report success/failure (the cloud needs this).
   *
   * Note: execution flows through the callbacks registered by KioskScreen, so a
   * meaningful result requires that screen to be mounted (the normal runtime).
   *
   * This is the single source of truth for action *names*, not for execution. The
   * local REST server runs a good part of them natively before ever emitting to JS
   * (HttpServerModule.handleCommand), and the cloud channel now asks that same native
   * handler first. MQTT does so only for the commands that have no case here
   * (MqttModule.REST_HANDLED); its other commands still depend on the JS thread being
   * alive. Worth aligning, with its own testing.
   */
  async executeAction(command: string, params: Record<string, any> = {}): Promise<ActionResult> {
    const cb = this.callbacks;
    const p = params || {};

    switch (command) {
      case 'setBrightness':
        if (p.value === undefined) return fail('Missing brightness value');
        if (!cb.onSetBrightness) return fail('Handler unavailable');
        cb.onSetBrightness(p.value);
        return ok();

      case 'screenOn':
        if (!cb.onScreenOn) return fail('Handler unavailable');
        cb.onScreenOn();
        return ok();

      case 'screenOff':
        if (!cb.onScreenOff) return fail('Handler unavailable');
        cb.onScreenOff();
        return ok();

      case 'screensaverOn':
        if (!cb.onScreensaverOn) return fail('Handler unavailable');
        cb.onScreensaverOn();
        return ok();

      case 'screensaverOff':
        if (!cb.onScreensaverOff) return fail('Handler unavailable');
        cb.onScreensaverOff();
        return ok();

      case 'wake':
        if (!cb.onWake) return fail('Handler unavailable');
        cb.onWake();
        return ok();

      case 'reload':
        if (!cb.onReload) return fail('Handler unavailable');
        cb.onReload();
        return ok();

      case 'setUrl':
        if (!p.url) return fail('Missing url');
        // #149: an intent: URI (MQTT, cloud) starts an app; its fallback, if any, is a page
        if (isIntentUri(p.url)) {
          const opened = await openIntentUri(p.url, false);
          if (opened.executed) return ok(opened.package ? { package: opened.package } : undefined);
          if (!opened.fallbackUrl) return fail(opened.error ?? 'Could not open the intent URI');
          if (!cb.onSetUrl) return fail('Handler unavailable');
          cb.onSetUrl(opened.fallbackUrl);
          return ok({ url: opened.fallbackUrl, fallback: true });
        }
        if (!cb.onSetUrl) return fail('Handler unavailable');
        cb.onSetUrl(p.url);
        return ok();

      case 'tts':
        if (!p.text) return fail('Missing text');
        if (!cb.onTts) return fail('Handler unavailable');
        cb.onTts(p.text);
        return ok();

      case 'setVolume':
        if (p.value === undefined) return fail('Missing volume value');
        if (!cb.onSetVolume) return fail('Handler unavailable');

        try {
          const applied = await cb.onSetVolume(p.value);

          if (!applied) {
            return fail('Volume change blocked by volume policy');
          }

          return ok();
        } catch (error) {
          return fail('Failed to change volume');
        }

      case 'rotationStart':
        if (!cb.onRotationStart) return fail('Handler unavailable');
        cb.onRotationStart();
        return ok();

      case 'rotationStop':
        if (!cb.onRotationStop) return fail('Handler unavailable');
        cb.onRotationStop();
        return ok();

      case 'toast':
        if (!p.text) return fail('Missing toast text');
        if (!cb.onToast) return fail('Handler unavailable');
        cb.onToast(p.text);
        return ok();

      case 'launchApp':
        if (!p.package) return fail('Missing package name');
        if (!cb.onLaunchApp) return fail('Handler unavailable');
        cb.onLaunchApp(p.package);
        return ok();

      case 'executeJs':
        if (!p.code) return fail('Missing JS code');
        if (!cb.onExecuteJs) return fail('Handler unavailable');
        cb.onExecuteJs(p.code);
        return ok();

      case 'reboot':
        if (!cb.onReboot) return fail('Handler unavailable');
        cb.onReboot();
        return ok();

      case 'clearCache':
        if (!cb.onClearCache) return fail('Handler unavailable');
        cb.onClearCache();
        return ok();

      case 'openSettings':
        if (!cb.onOpenSettings) return fail('Handler unavailable');
        cb.onOpenSettings();
        return ok();

      case 'remoteKey':
        if (!p.key) return fail('Missing key');
        if (!cb.onRemoteKey) return fail('Handler unavailable');
        cb.onRemoteKey(p.key);
        return ok();

      case 'autoBrightnessEnable': {
        if (!cb.onAutoBrightnessEnable) return fail('Handler unavailable');
        // MQTT's switch sends no levels: keep the configured ones (stored as 0-1, the API takes 0-100).
        // REST always sends both, with 10 and 100 as its defaults.
        const min = p.min !== undefined ? p.min : Math.round((await StorageService.getAutoBrightnessMin()) * 100);
        const max = p.max !== undefined ? p.max : Math.round((await StorageService.getAutoBrightnessMax()) * 100);
        cb.onAutoBrightnessEnable(min, max, p.offset !== undefined ? p.offset : undefined);
        return ok();
      }

      case 'autoBrightnessDisable':
        if (!cb.onAutoBrightnessDisable) return fail('Handler unavailable');
        cb.onAutoBrightnessDisable();
        return ok();

      case 'setMotionAlwaysOn':
        if (!cb.onSetMotionAlwaysOn) return fail('Handler unavailable');
        cb.onSetMotionAlwaysOn(p.value === true);
        return ok();

      // Image publishing (MQTT). The capture runs natively, so these only persist the
      // setting changed from Home Assistant — same pattern as setMotionAlwaysOn.
      case 'setImageAutoPublish':
        if (!isMqttImageStream(p.stream)) return fail('Invalid image stream');
        if (!cb.onSetMqttImageAuto) return fail('Handler unavailable');
        cb.onSetMqttImageAuto(p.stream, p.value === true);
        return ok();

      case 'setImageInterval':
        if (!isMqttImageStream(p.stream)) return fail('Invalid image stream');
        if (typeof p.seconds !== 'number') return fail('Missing interval seconds');
        if (!cb.onSetMqttImageInterval) return fail('Handler unavailable');
        cb.onSetMqttImageInterval(p.stream, p.seconds);
        return ok();

      // Captured and published natively by MqttImagePublisher, nothing to do here.
      case 'publishScreenshot':
      case 'publishCameraPhoto':
        return ok();

      case 'setMode':
        if (p.mode !== 'webview' && p.mode !== 'external_app' && p.mode !== 'media_player') return fail('Invalid mode');
        if (!cb.onSetMode) return fail('Handler unavailable');
        cb.onSetMode(p.mode, p.url || p.package || undefined);
        return ok();

      // Screenshot needs a capture + upload round-trip, so it is handled directly
      // by CloudCommandService — this stub only guards the local dispatch path.
      case 'screenshot':
        return fail('screenshot is handled by the cloud channel');

      case 'playSound':
        if (!p.url) return fail('Missing sound url');
        if (!SoundPlayer?.playSound) return fail('Sound player unavailable');
        try {
          await SoundPlayer.playSound(p.url);
          return ok();
        } catch (e: any) {
          return fail(e?.message ?? 'playSound failed');
        }

      case 'audioStop':
        if (!SoundPlayer?.stopSound) return fail('Sound player unavailable');
        try {
          await SoundPlayer.stopSound();
          return ok();
        } catch (e: any) {
          return fail(e?.message ?? 'audioStop failed');
        }

      default:
        return fail(`Unknown command: ${command}`);
    }
  }

  /**
   * Update app status (call this from KioskScreen when state changes)
   * Forwards to both HTTP server and MQTT client native modules
   */
  updateStatus(status: Partial<AppStatus>): void {
    this.appStatus = { ...this.appStatus, ...status };

    const statusJson = JSON.stringify(this.appStatus);

    // Send to HTTP server native module
    if (HttpServerModule?.updateStatus) {
      HttpServerModule.updateStatus(statusJson);
    }

    // Send to MQTT native module
    if (MqttModule?.updateStatus) {
      MqttModule.updateStatus(statusJson);
    }
  }

  /**
   * Get current app status
   */
  getStatus(): AppStatus {
    return this.appStatus;
  }

  /**
   * Cleanup
   */
  destroy(): void {
    if (this.commandSubscription) {
      this.commandSubscription.remove();
      this.commandSubscription = null;
    }
    if (this.cameraStreamSubscription) {
      this.cameraStreamSubscription.remove();
      this.cameraStreamSubscription = null;
    }
    if (this.cameraStreamMotionSubscription) {
      this.cameraStreamMotionSubscription.remove();
      this.cameraStreamMotionSubscription = null;
    }
    this.isInitialized = false;
    console.log('ApiService: Destroyed');
  }
}

export const ApiService = new ApiServiceClass();
