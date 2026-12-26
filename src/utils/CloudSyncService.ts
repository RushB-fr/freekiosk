import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

import { StorageService, KEYS } from './storage';
import DeviceControlService from '../services/DeviceControlService';
import { CloudCommandService } from './CloudCommandService';
import { getCapabilities } from './capabilities';
import { getMediaCacheReport } from './MediaCacheReport';
import { SignagePlaylist } from './SignagePlaylist';
import { ServerClock } from './ServerClock';
import { deviceTimeZone } from './DeviceTimeZone';
import KioskModule from './KioskModule';
import {
  CloudCredentials,
  SensitiveConfig,
  clearCloudCredentials,
  clearSecureApiKey,
  clearSecureBasicAuthPassword,
  clearSecureMqttPassword,
  clearSecurePin,
  exportSensitiveConfig,
  getCloudCredentials,
  importSensitiveConfig,
  saveCloudCredentials,
} from './secureStorage';

/** What kind of screen this is, so the cloud can label a TV and drop what a TV does not have */
const formFactor = (): 'tv' | 'tablet' => (Platform.isTV ? 'tv' : 'tablet');

export const CONFIG_UPDATED_EVENT = 'FREEKIOSK_CONFIG_UPDATED';
export const FORCE_UNENROLL_EVENT = 'FREEKIOSK_FORCE_UNENROLL';
export const PROVISIONING_STATUS_EVENT = 'FREEKIOSK_PROVISIONING_STATUS';

/**
 * Where the zero-touch cloud enrolment of a QR-provisioned device stands.
 *
 * Provisioning has two halves that can come apart: Android makes FreeKiosk the Device
 * Owner, and FreeKiosk then enrols with the cloud using the token the QR carried. A beta
 * tester had a tablet finish the first half, sit on the welcome screen for good with a
 * live connection to the server, and never appear in the dashboard, with four unused
 * tokens on his tokens page and nothing anywhere saying which half had failed. This is
 * what the welcome screen now shows instead of nothing.
 */
export type ProvisioningStatus =
  | { state: 'none' }
  | { state: 'enrolling'; attempts: number }
  | { state: 'retrying'; attempts: number; error: string }
  | { state: 'failed'; error: string };

const PROVISIONING_RETRY_MS = 30_000;

const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Telling the cloud that this device left: how hard to try before wiping anyway.
 *
 * The call used to be a bare fetch with no timeout and no second chance. A connection that
 * hangs would have kept the Unenroll button spinning for ever, and a tablet that was briefly
 * offline never told the cloud, which then kept listing a device that was gone. Each try is
 * now bounded, and only a network failure or a server error is worth another one: any
 * answer below 500 is final (2xx done; 401, 403 and 404 mean the cloud will not take it,
 * for instance an older version that does not know this URL, and retrying changes nothing).
 * Whatever happens, the local wipe still follows: the user asked to leave.
 */
const UNENROLL_ATTEMPTS = 3;
const UNENROLL_TIMEOUT_MS = 8_000;
const UNENROLL_RETRY_DELAY_MS = 1_500;

/**
 * How long the cloud has to keep refusing this device's credentials before we believe it.
 *
 * A 401 or 403 on the heartbeat used to wipe the device's cloud credentials on the spot,
 * on the assumption that it meant "removed from the cloud server-side". The app cannot
 * tell that apart from any other 401 or 403, and the wipe is irreversible: the tablet
 * then holds no credentials, can never reconnect, and survives a reboot in that state.
 * Recovering it takes someone standing next to it with a fresh token, and a beta tester
 * running kiosks across several remote sites described exactly that, twice.
 *
 * So the refusal has to persist, across several attempts and a real stretch of time,
 * before the device gives up. A device genuinely deleted from the dashboard is refused on
 * every beat and unenrols once this elapses; a transient refusal recovers on its own with
 * nothing lost. The explicit path, force_unenroll in a successful heartbeat response, is
 * unaffected and still wipes immediately.
 */
const AUTH_FAILURE_GRACE_MS = 30 * 60_000;
const AUTH_FAILURE_MIN_ATTEMPTS = 5;
// Deliberately outside KEYS so a settings import never touches it; cleared on success,
// on unenrol, and implicitly on re-enrolment.
const AUTH_FAILURE_KEY = '@cloud_auth_failure';

/**
 * Shortest gap between two heartbeats, whichever clock asked for them. Comfortably below
 * HEARTBEAT_INTERVAL_MS so a normal tick is never dropped, and above the few seconds that
 * separate a headless run from the JS timer it wakes up.
 */
const MIN_HEARTBEAT_GAP_MS = 20_000;

/**
 * A reply that took this long was held open by the server until it had something to say
 * (long polling). Such a server is answered with the next heartbeat at once, which keeps a
 * request waiting there at all times: an action sent from the dashboard reaches the tablet
 * in a second, also while the screen is off and React Native's timers are stopped. A server
 * that answers at once is left to the 30 s interval, as before.
 */
const HELD_REPLY_MS = 10_000;
/** Gives up on a heartbeat the network lost, so the chain of held requests is not stuck. */
const HEARTBEAT_TIMEOUT_MS = 45_000;

interface HeartbeatResponse {
  status: string;
  pending_commands: number;
  server_time: string;
  sync_action: 'none' | 'apply';
  config: Record<string, unknown> | null;
  sensitive_config: SensitiveConfig | null;
  config_version: number;
  force_unenroll: boolean;
  // Digital signage: absent from an older cloud, null when the device has no playlist
  playlist_version?: string | null;
}

async function simpleHash(str: string): Promise<string> {
  try {
    const g = globalThis as any;
    if (g.crypto?.subtle) {
      const buffer = await g.crypto.subtle.digest('SHA-256', new g.TextEncoder().encode(str));
      return Array.from(new Uint8Array(buffer) as Uint8Array)
        .map((b: number) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {}
  // djb2 fallback
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = (((h << 5) + h) + str.charCodeAt(i)) & 0xffffffff;
  }
  return Math.abs(h).toString(16);
}

class CloudSyncServiceClass {
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatInFlight = false;
  private serverHoldsReplies = false;
  private provisioningRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private provisioningAttempts = 0;
  private provisioningStatus: ProvisioningStatus = { state: 'none' };
  private lastHeartbeatAtMs = 0;
  private isRunning = false;
  // Screens that rely on the heartbeat loop. The kiosk screen can be mounted twice in a row (an ADB
  // config restarts the activity), and React runs the first one's cleanup after the second one's start:
  // a plain stop() there killed the loop for good.
  private owners = 0;

  // ─── Lifecycle ───────────────────────────────────────────────────────────────

  /**
   * Put the battery-optimisation dialog in front of the user at most once per device.
   * Nothing to do when the exemption is already held. The flag is set before the dialog
   * opens: it records that the offer was made, whatever the answer.
   */
  private async offerBatteryExemptionOnce(): Promise<void> {
    if (await KioskModule.isIgnoringBatteryOptimizations().catch(() => false)) return;
    if (await StorageService.isBatteryExemptionOffered()) return;
    await StorageService.markBatteryExemptionOffered();
    await KioskModule.requestIgnoreBatteryOptimizations();
  }

  async start(): Promise<void> {
    if (this.isRunning) return;
    const creds = await getCloudCredentials();
    if (!creds) return;
    this.isRunning = true;
    // The interval below only runs while the activity is resumed: React Native stops
    // dispatching JS timers on host pause, so behind a launched external app this loop
    // stops and the device is reported offline after two minutes while running perfectly.
    // KioskWatchdogService owns the ticker that covers that case, driving the heartbeat
    // through a headless task (CloudHeartbeatTaskService). Mirror the enrolment for it,
    // since it reads AsyncStorage directly with no bridge available, and start it now:
    // MainActivity's own call already ran before we enrolled.
    await StorageService.saveCloudEnrolled(true);
    KioskModule.ensureKeepAliveWatchdog?.().catch(() => {/* best-effort */});
    // Keep the CPU + WiFi awake so this heartbeat/poll loop survives screen-off; without
    // it the device drops off the cloud and can no longer be woken remotely.
    KioskModule.acquireCloudWakeLock().catch(() => {/* best-effort */});
    // Also exempt from Doze so it holds up on battery-powered devices. Opens a one-time
    // system dialog (there is no silent path, even as Device Owner) which the system
    // suppresses in lock task, and is a no-op once granted or in Play builds. Best-effort:
    // the wake lock is the primary mechanism.
    // Offered once per device. This used to run on every start(), so a device where the
    // exemption had been declined got the system dialog again at each launch. After the
    // first offer it is granted from the settings UI instead.
    this.offerBatteryExemptionOnce().catch(() => {/* best-effort */});
    // Close out whatever the previous process left open (a reboot we executed, a
    // result the network refused) before the first heartbeat. Fire-and-forget: it
    // must never delay the device coming back online.
    CloudCommandService.settleOutstanding(creds).catch(() => {/* handles its own errors */});
    await this.sendHeartbeat(creds);
    this.heartbeatTimer = setInterval(
      () => getCloudCredentials().then(c => c && this.sendHeartbeat(c)),
      HEARTBEAT_INTERVAL_MS,
    );
  }

  /** A screen starts relying on the heartbeat loop (pair with release()). */
  retain(): void {
    this.owners += 1;
  }

  /** That screen is gone: the loop stops with the last one only. */
  release(): void {
    this.owners = Math.max(0, this.owners - 1);
    if (this.owners === 0) this.stop();
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    KioskModule.releaseCloudWakeLock().catch(() => {/* best-effort */});
    this.isRunning = false;
  }

  // ─── Heartbeat ───────────────────────────────────────────────────────────────

  /**
   * @param options.force bypass the debounce, for an explicit republish (e.g. after the
   *   permission wizard changes the capability list) rather than a scheduled tick.
   */
  async sendHeartbeat(creds?: CloudCredentials, options?: { force?: boolean }): Promise<void> {
    const c = creds ?? await getCloudCredentials();
    if (!c) return;

    // Two clocks drive this: the JS interval in the foreground, and the native ticker
    // (via CloudHeartbeatTaskService) while backgrounded. Starting a headless task also
    // re-arms JS timers, so both fire for a moment and the device heartbeats twice per
    // period. Collapse anything that lands too close to the previous beat.
    const now = Date.now();
    if (!options?.force && now - this.lastHeartbeatAtMs < MIN_HEARTBEAT_GAP_MS) return;
    // One request at a time: a scheduled tick while a held heartbeat waits adds nothing.
    if (this.heartbeatInFlight && !options?.force) return;
    this.lastHeartbeatAtMs = now;
    this.heartbeatInFlight = true;
    let next: Promise<unknown> | null = null;

    try {
      const config = await StorageService.exportConfig();
      const configStr = JSON.stringify(config);

      // Hash-based change detection — avoids patching every save*() method
      const lastHash = await StorageService.getLastSentConfigHash();
      const currentHash = await simpleHash(configStr);

      let configUpdatedAt = await StorageService.getConfigUpdatedAt();
      if (currentHash !== lastHash) {
        configUpdatedAt = new Date().toISOString();
        await StorageService.saveConfigUpdatedAt(configUpdatedAt);
        await StorageService.saveLastSentConfigHash(currentHash);
      }

      const configVersion = await StorageService.getConfigVersion();
      const sensitiveConfig = await exportSensitiveConfig();

      // Collect device telemetry for live status
      let telemetry: Record<string, unknown> = {};
      try {
        const status = await DeviceControlService.getStatus();
        // Refresh the capability list every heartbeat so granting a permission
        // after enrollment is reflected in the dashboard on the next tick.
        const capabilities = await getCapabilities().catch(() => [] as string[]);
        // Undefined (nothing reported) until a cloud has spoken of playlists
        const signageVersion = await SignagePlaylist.getVersionForReport();
        // Where the tablet last was, so a lost or stolen one can be found. Null without a fix.
        const location = await NativeModules.SystemInfoModule?.getLocation?.().catch(() => null) ?? null;
        telemetry = {
          ...(location ? { location } : {}),
          // No battery key on a TV or a box: the cloud keeps it empty instead of storing
          // a made-up level and raising a battery alert
          ...(status.battery.present
            ? { battery: { level: status.battery.level, charging: status.battery.charging } }
            : {}),
          network: {
            wifi_ssid: status.wifi.ssid,
            wifi_signal_dbm: status.wifi.signalStrength,
            ethernet_connected: status.wifi.ethernet ?? false,
            ip_address: status.device.ip,
            // Cellular, reported next to WiFi so a tablet on mobile data is not a
            // blank row in the dashboard. network_type and signal_dbm are empty
            // without READ_PHONE_STATE, which Play Store builds do not carry.
            cellular_connected: status.cellular.connected,
            cellular_carrier: status.cellular.carrier,
            cellular_network_type: status.cellular.networkType,
            cellular_signal_dbm: status.cellular.signalDbm,
            airplane_mode: status.cellular.airplaneMode,
          },
          display: {
            screen_on: status.screen.on,
            brightness: status.screen.brightness,
          },
          app: {
            current_url: status.webview.currentUrl,
            // The real lock task state, not the JS flag (KioskScreen sets that to true
            // whenever it is mounted, and it read false on a tablet that was locked):
            // the server raises a "kiosk unlocked" alert from this.
            kiosk_mode: await Promise.resolve().then(() => KioskModule.isInLockTaskMode()).catch(() => status.device.kioskMode),
            device_owner: status.device.isDeviceOwner,
            capabilities,
          },
          system: {
            app_version: status.device.version,
            model: status.device.model,
            manufacturer: status.device.manufacturer,
            android_version: status.device.androidVersion,
            form_factor: formFactor(),
            free_storage_mb: status.device.freeStorageMb,
            free_memory_mb: status.device.freeMemoryMb,
            uptime_seconds: status.device.uptime,
            // Where the screen is, so the cloud can say when a schedule changes the playlist next
            ...deviceTimeZone(),
            // Only once the offline cache has been on: any other device sends what it always did
            ...(getMediaCacheReport() ? { media_cache: getMediaCacheReport() } : {}),
            // The playlist version this screen plays, so the dashboard can tell it is up to date
            ...(signageVersion !== undefined ? { signage_playlist_version: signageVersion } : {}),
          },
        };
      } catch {
        // Telemetry is best-effort — never block heartbeat
      }

      const sentAt = Date.now();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), HEARTBEAT_TIMEOUT_MS);
      const response = await fetch(
        `${c.cloudUrl}/api/v1/devices/${c.deviceId}/heartbeat/`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${c.apiKey}`,
          },
          body: JSON.stringify({
            ...telemetry,
            config,
            config_version: configVersion,
            config_updated_at: configUpdatedAt,
            sensitive_config: sensitiveConfig,
          }),
        },
      ).finally(() => clearTimeout(timeout));

      if (response.status === 401 || response.status === 403) {
        // Possibly removed from the cloud server-side, possibly not: wipe only once the
        // refusal has persisted. See AUTH_FAILURE_GRACE_MS.
        if (await this._authRefusalIsPersistent(response.status)) {
          await this._wipeAndUnenroll();
        }
        return;
      }
      if (!response.ok) return;

      // Accepted: whatever refused us before is over.
      await this._clearAuthRefusal();

      const receivedAt = Date.now();
      const data: HeartbeatResponse = await response.json();
      // The schedule of the digital signage follows the cloud's time, not a device clock that may be hours off
      await ServerClock.observe(data.server_time, sentAt, receivedAt).catch(() => {});

      if (data.force_unenroll) {
        await this._wipeAndUnenroll();
        return;
      }

      if (data.sync_action === 'apply' && data.config) {
        await StorageService.importConfig(data.config);
        if (data.sensitive_config) {
          await importSensitiveConfig(data.sensitive_config);
        }
        await StorageService.saveConfigVersion(data.config_version);
        await StorageService.saveConfigUpdatedAt(new Date().toISOString());
        await StorageService.saveLastSentConfigHash(''); // force re-hash next tick
        DeviceEventEmitter.emit(CONFIG_UPDATED_EVENT);
      } else if (data.config_version > configVersion) {
        await StorageService.saveConfigVersion(data.config_version);
      }

      // Digital signage: a new playlist version means a new manifest to download. A failed
      // download is tried again at the next heartbeat.
      if (await SignagePlaylist.sync(c, data.playlist_version)) {
        DeviceEventEmitter.emit(CONFIG_UPDATED_EVENT);
      }

      // Pull + execute any pending commands / APK updates. Fire-and-forget so
      // the heartbeat loop is never blocked by a long install; the service
      // guards against overlapping polls internally.
      const polled = data.pending_commands > 0
        ? CloudCommandService.poll(c).catch(() => {/* poll() handles its own errors */})
        : null;

      // Long polling (see HELD_REPLY_MS): ask again at once, after the commands just
      // announced are fetched so the next request is not answered early for them again.
      if (receivedAt - sentAt >= HELD_REPLY_MS) this.serverHoldsReplies = true;
      const work = polled !== null || data.sync_action === 'apply';
      if (this.isRunning && this.serverHoldsReplies && (receivedAt - sentAt >= HELD_REPLY_MS || work)) {
        next = polled ?? Promise.resolve();
      }
    } catch (error) {
      console.error('[CloudSync] Heartbeat error:', error);
    } finally {
      this.heartbeatInFlight = false;
    }
    next?.then(() => (this.isRunning && !this.heartbeatInFlight ? this.sendHeartbeat(c, { force: true }) : undefined))
      .catch(() => {});
  }

  // ─── Enrollment ──────────────────────────────────────────────────────────────

  async enroll(
    cloudUrl: string,
    token: string,
    deviceInfo: Record<string, string>,
  ): Promise<{ success: boolean; error?: string; organizationName?: string }> {
    const url = cloudUrl.replace(/\/$/, '');
    try {
      // Declare what this device can do so the dashboard shows only viable
      // actions from the start (refreshed later on every heartbeat).
      const capabilities = await getCapabilities().catch(() => [] as string[]);
      const response = await fetch(`${url}/api/v1/devices/enroll/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, device_info: { ...deviceInfo, capabilities, form_factor: formFactor() } }),
      });

      const data = await response.json();

      if (!response.ok) {
        return { success: false, error: data.error ?? 'Enrollment failed' };
      }

      // Wipe all local settings before applying cloud config
      await AsyncStorage.multiRemove(Object.values(KEYS));
      await SignagePlaylist.clear();
      await Promise.all([
        clearSecurePin(),
        clearSecureApiKey(),
        clearSecureMqttPassword(),
        clearSecureBasicAuthPassword(),
      ]);

      await saveCloudCredentials({
        deviceId: data.device_id,
        apiKey: data.api_key,
        cloudUrl: url,
        organizationName: data.organization_name,
      });

      // First heartbeat — will pull cloud config if one exists
      await this.start();

      // Local settings were wiped above. Force the running app to reload so the
      // reset (or cloud-pushed) config takes effect immediately. Without this, the
      // kiosk keeps its pre-enrollment config in memory until an app restart
      // (the heartbeat only emits this event when the cloud actually pushes a
      // config, so a freshly-enrolled device with no cloud config never reloaded).
      DeviceEventEmitter.emit(CONFIG_UPDATED_EVENT);

      return { success: true, organizationName: data.organization_name };
    } catch {
      return { success: false, error: 'Cannot reach server' };
    }
  }

  // ─── Zero-touch provisioning ──────────────────────────────────────────────────

  /**
   * Consume an enrollment handed over by Device Owner provisioning (the
   * setup-wizard QR). Runs once on startup: if the device isn't already
   * enrolled and the native layer has a pending token, enroll automatically and
   * clear it. Best-effort and idempotent.
   */
  getProvisioningStatus(): ProvisioningStatus {
    return this.provisioningStatus;
  }

  private setProvisioningStatus(status: ProvisioningStatus): void {
    this.provisioningStatus = status;
    DeviceEventEmitter.emit(PROVISIONING_STATUS_EVENT, status);
  }

  async consumePendingProvisioningEnrollment(): Promise<void> {
    // One attempt per app launch used to be all there was. A network error kept the
    // token for "the next launch", but a Device Owner kiosk locked in lock task is never
    // relaunched, so a single attempt made before Wi-Fi was usable left the device on
    // the welcome screen for good. Network errors now retry on a timer until the token
    // is consumed or definitively refused.
    if (this.provisioningRetryTimer) {
      clearTimeout(this.provisioningRetryTimer);
      this.provisioningRetryTimer = null;
    }
    try {
      if (await this.isEnrolled()) {
        this.setProvisioningStatus({ state: 'none' });
        return;
      }
      const pending = await KioskModule.getPendingCloudEnrollment?.();
      if (!pending?.enroll_token || !pending?.cloud_url) return;

      this.provisioningAttempts += 1;
      this.setProvisioningStatus({ state: 'enrolling', attempts: this.provisioningAttempts });

      const PC = (NativeModules as any).PlatformConstants;
      const result = await this.enroll(pending.cloud_url, pending.enroll_token, {
        model: PC?.Model ?? '',
        manufacturer: PC?.Manufacturer ?? '',
        android_version: PC?.Release ?? '',
        app_version: PC?.appVersion ?? '',
        serial_number: '',
      });
      if (result.success && pending.source !== 'adb') {
        // A device provisioned via the setup-wizard QR is a Device Owner kiosk:
        // pin FreeKiosk as the persistent Home launcher so the "choose launcher"
        // prompt never appears and the user can't switch back to the stock one.
        // Best-effort and DO-only (no-op otherwise); the cloud config can still
        // override this later. Only on provisioning auto-enroll, not manual enroll.
        // Not for an ADB cloud_token either, which queues its token the same way: that
        // device was set up by hand and keeps its launcher, so "Exit Kiosk Mode" still
        // leaves to the stock Home instead of relaunching FreeKiosk straight away.
        KioskModule.setDefaultLauncherMode(true).catch(() => {/* DO only */});
      }
      // Clear on success, or on a definitive rejection, so a bad/used token
      // doesn't get retried on every launch. Network errors are left pending.
      if (result.success || result.error !== 'Cannot reach server') {
        await KioskModule.clearPendingCloudEnrollment?.();
      }

      if (result.success) {
        this.provisioningAttempts = 0;
        this.setProvisioningStatus({ state: 'none' });
      } else if (result.error === 'Cannot reach server') {
        this.setProvisioningStatus({
          state: 'retrying', attempts: this.provisioningAttempts, error: result.error,
        });
        this.provisioningRetryTimer = setTimeout(() => {
          this.provisioningRetryTimer = null;
          this.consumePendingProvisioningEnrollment().catch(() => {});
        }, PROVISIONING_RETRY_MS);
      } else {
        // Refused for good (expired or already used token, device limit reached...).
        // The token is gone, so say why instead of leaving a silent welcome screen.
        this.setProvisioningStatus({ state: 'failed', error: result.error ?? 'Enrollment failed' });
      }
    } catch {
      // Never block startup on provisioning.
    }
  }

  // ─── Unenrollment ────────────────────────────────────────────────────────────

  async unenroll(): Promise<void> {
    const creds = await getCloudCredentials();
    if (creds) {
      await this._tellCloudWeLeft(creds); // best-effort, proceed regardless
    }
    await this._wipeAndUnenroll();
  }

  private async _tellCloudWeLeft(creds: CloudCredentials): Promise<void> {
    for (let attempt = 1; attempt <= UNENROLL_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), UNENROLL_TIMEOUT_MS);
      try {
        const response = await fetch(`${creds.cloudUrl}/api/v1/devices/${creds.deviceId}/unenroll/`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${creds.apiKey}` },
          signal: controller.signal,
        });
        if (response.status < 500) return;
      } catch {
        // Network failure or timeout: worth another try.
      } finally {
        clearTimeout(timer);
      }
      if (attempt < UNENROLL_ATTEMPTS) {
        await new Promise<void>(resolve => setTimeout(resolve, UNENROLL_RETRY_DELAY_MS));
      }
    }
  }

  /**
   * Record one refused heartbeat and say whether the refusal is now persistent enough to
   * act on. See AUTH_FAILURE_GRACE_MS for why a single 401/403 is not.
   */
  private async _authRefusalIsPersistent(status: number): Promise<boolean> {
    const now = Date.now();
    let since = now;
    let attempts = 0;
    try {
      const raw = await AsyncStorage.getItem(AUTH_FAILURE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        since = typeof parsed.since === 'number' ? parsed.since : now;
        attempts = typeof parsed.attempts === 'number' ? parsed.attempts : 0;
      }
    } catch { /* malformed: start a fresh window */ }
    attempts += 1;
    try {
      await AsyncStorage.setItem(AUTH_FAILURE_KEY, JSON.stringify({ since, attempts }));
    } catch { /* best-effort */ }

    const elapsed = now - since;
    const persistent = attempts >= AUTH_FAILURE_MIN_ATTEMPTS && elapsed >= AUTH_FAILURE_GRACE_MS;
    console.warn(
      `[CloudSync] Heartbeat refused with ${status} (attempt ${attempts}, ` +
      `${Math.round(elapsed / 60_000)} min). ` +
      (persistent
        ? 'Refused long enough: unenrolling.'
        : 'Keeping the credentials and retrying; a transient refusal must not unenrol the device.'),
    );
    return persistent;
  }

  private async _clearAuthRefusal(): Promise<void> {
    try {
      if (await AsyncStorage.getItem(AUTH_FAILURE_KEY)) {
        await AsyncStorage.removeItem(AUTH_FAILURE_KEY);
        console.log('[CloudSync] Heartbeat accepted again after a refusal; credentials kept');
      }
    } catch { /* best-effort */ }
  }

  private async _wipeAndUnenroll(): Promise<void> {
    this.stop();

    // Clear all AsyncStorage settings, and the refusal window that led here
    await AsyncStorage.multiRemove([...Object.values(KEYS), AUTH_FAILURE_KEY]);
    await SignagePlaylist.clear();

    // Clear all Keychain secrets
    await Promise.all([
      clearSecurePin(),
      clearSecureApiKey(),
      clearSecureMqttPassword(),
      clearSecureBasicAuthPassword(),
      clearCloudCredentials(),
    ]);

    DeviceEventEmitter.emit(FORCE_UNENROLL_EVENT);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  async getCredentials(): Promise<CloudCredentials | null> {
    return getCloudCredentials();
  }

  async isEnrolled(): Promise<boolean> {
    return (await getCloudCredentials()) !== null;
  }
}

export const CloudSyncService = new CloudSyncServiceClass();
