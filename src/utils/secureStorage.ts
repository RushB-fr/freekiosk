import * as Keychain from 'react-native-keychain';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';
import { StorageService } from './storage';

const { KioskModule } = NativeModules;

// Constants
const PIN_SERVICE = 'freekiosk_pin';
const API_KEY_SERVICE = 'freekiosk_api_key';
const MQTT_PASSWORD_SERVICE = 'freekiosk_mqtt_password';
const WIFI_PASSWORD_SERVICE_PREFIX = 'freekiosk_wifi_password:';
const BASIC_AUTH_PASSWORD_SERVICE = 'freekiosk_basic_auth_password';
// Written only after the user agreed to it, on a device whose Keystore cannot hold the
// password. Unlike the PIN fallback below, these are readable: the password has to be sent
// to the website or the broker. They stay in the app's private storage.
const BASIC_AUTH_UNPROTECTED_KEY = '@kiosk_http_basic_auth_password_unprotected';
const MQTT_UNPROTECTED_KEY = '@kiosk_mqtt_password_unprotected';
const CLOUD_CREDENTIALS_SERVICE = 'freekiosk_cloud';
const LEGACY_API_KEY = '@kiosk_rest_api_key'; // Legacy AsyncStorage key for migration
const ATTEMPTS_KEY = '@kiosk_pin_attempts';
const LOCKOUT_KEY = '@kiosk_pin_lockout';
// AsyncStorage fallback for the PIN hash+salt, used when the device's Keychain
// (AndroidKeyStore) silently fails to persist — e.g. Rockchip signage firmwares
// (issue #200). Holds the same irreversible PBKDF2 payload, never plaintext.
const PIN_FALLBACK_KEY = '@kiosk_pin_secure_fallback';
// Not a secret: set once a PIN has been saved. With it set, a PIN that cannot be read is a
// broken Keystore, not "no PIN", and the default 1234 must not open the settings.
const PIN_SET_KEY = '@kiosk_pin_set';
const DEFAULT_MAX_ATTEMPTS = 5;
const LOCKOUT_DURATION = 15 * 60 * 1000; // 15 minutes in milliseconds
const ATTEMPTS_RESET_DURATION = 60 * 60 * 1000; // 1 hour - Reset attempts after 1 hour of no activity

// Crypto constants
const PBKDF2_ITERATIONS = 100000; // 100k iterations (secure)
const SALT_LENGTH = 32; // 32 bytes = 256 bits

interface PinAttempts {
  count: number;
  lastAttempt: number;
  lockoutUntil: number | null;
}

const wifiPasswordService = (ssid: string): string =>
  `${WIFI_PASSWORD_SERVICE_PREFIX}${encodeURIComponent(ssid)}`;

export async function saveSecureWifiPassword(ssid: string, password: string): Promise<boolean> {
  if (!ssid || !password) return false;
  try {
    await Keychain.setGenericPassword(ssid, password, {
      service: wifiPasswordService(ssid),
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED,
    });
    return true;
  } catch (error) {
    console.error('[SecureStorage] Error saving WiFi password:', error);
    return false;
  }
}

export async function getSecureWifiPassword(ssid: string): Promise<string | null> {
  if (!ssid) return null;
  try {
    const credentials = await Keychain.getGenericPassword({
      service: wifiPasswordService(ssid),
    });
    return credentials ? credentials.password : null;
  } catch (error) {
    console.error('[SecureStorage] Error getting WiFi password:', error);
    return null;
  }
}

export async function clearSecureWifiPassword(ssid: string): Promise<void> {
  if (!ssid) return;
  try {
    await Keychain.resetGenericPassword({
      service: wifiPasswordService(ssid),
    });
  } catch (error) {
    console.error('[SecureStorage] Error clearing WiFi password:', error);
  }
}

/**
 * NOUVELLE IMPLÉMENTATION SÉCURISÉE
 * Utilise PBKDF2 avec 100 000 itérations
 */
async function hashPin(pin: string, salt: Uint8Array): Promise<string> {
  try {
    // Check if Web Crypto API is available
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      // Convert PIN to bytes
      const encoder = new TextEncoder();
      const pinBytes = encoder.encode(pin);

      // Import key material
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        pinBytes,
        { name: 'PBKDF2' },
        false,
        ['deriveBits']
      );

      // Derive bits using PBKDF2
      const derivedBits = await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: salt,
          iterations: PBKDF2_ITERATIONS,
          hash: 'SHA-256'
        },
        keyMaterial,
        256 // 256 bits output
      );

      // Convert to hex string
      const hashArray = Array.from(new Uint8Array(derivedBits));
      const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

      return hashHex;
    } else {
      // Fallback: Use react-native-keychain's internal crypto
      console.warn('[SecureStorage] Web Crypto API not available, using fallback');
      return await fallbackHashPin(pin, salt);
    }
  } catch (error) {
    console.error('[SecureStorage] Error in hashPin:', error);
    // Use fallback on error
    return await fallbackHashPin(pin, salt);
  }
}

/**
 * Fallback implementation using simple but stronger hashing
 * Still better than the original but not as good as PBKDF2
 */
async function fallbackHashPin(pin: string, salt: Uint8Array): Promise<string> {
  console.warn('[SecureStorage] Using fallback hash (not PBKDF2)');

  // Convert salt to string
  const saltStr = Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join('');

  // Use multiple rounds of SHA-like hashing
  let hash = pin + saltStr;

  // More iterations than before (10000 instead of 1000)
  for (let i = 0; i < 10000; i++) {
    let h = 0;
    for (let j = 0; j < hash.length; j++) {
      const char = hash.charCodeAt(j);
      h = ((h << 5) - h) + char;
      h = h & h;
    }
    // Add iteration counter and mix better
    hash = h.toString(36) + i.toString(36) + hash.substring(0, 20);
  }

  return hash;
}

/**
 * NOUVELLE IMPLÉMENTATION SÉCURISÉE
 * Generate a cryptographically secure random salt
 */
function generateSalt(): Uint8Array {
  const array = new Uint8Array(SALT_LENGTH);

  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    // Use secure random (Web Crypto API)
    crypto.getRandomValues(array);
  } else {
    // Fallback: Use Math.random() but warn
    console.warn('[SecureStorage] crypto.getRandomValues not available, using Math.random (INSECURE)');
    for (let i = 0; i < array.length; i++) {
      array[i] = Math.floor(Math.random() * 256);
    }
  }

  return array;
}

/**
 * Convert Uint8Array to hex string for storage
 */
function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Convert hex string to Uint8Array
 */
function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

// ── Keychain fallback (devices with a broken/absent AndroidKeyStore, #200) ──
// These persist the SAME PBKDF2 hash+salt as the Keychain (never the plaintext
// PIN) in AsyncStorage, which does survive restarts on the affected firmwares.

async function savePinFallback(payload: string): Promise<void> {
  try {
    await AsyncStorage.setItem(PIN_FALLBACK_KEY, payload);
  } catch (e) {
    console.error('[SecureStorage] Error saving PIN fallback:', e);
  }
}

async function getPinFallback(): Promise<{ hash: string; salt: string } | null> {
  try {
    const raw = await AsyncStorage.getItem(PIN_FALLBACK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.hash === 'string' && typeof parsed.salt === 'string') {
      return parsed;
    }
    return null;
  } catch (e) {
    console.error('[SecureStorage] Error reading PIN fallback:', e);
    return null;
  }
}

async function markPinSet(): Promise<void> {
  try {
    await AsyncStorage.setItem(PIN_SET_KEY, 'true');
  } catch (e) {
    console.error('[SecureStorage] Error marking PIN as set:', e);
  }
}

/** Fails closed: when the flag cannot be read, a PIN is assumed to exist. */
async function isPinMarkedSet(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(PIN_SET_KEY)) === 'true';
  } catch (e) {
    console.error('[SecureStorage] Error reading the PIN flag:', e);
    return true;
  }
}

async function clearPinFallback(): Promise<void> {
  try {
    await AsyncStorage.removeItem(PIN_FALLBACK_KEY);
  } catch (e) {
    console.error('[SecureStorage] Error clearing PIN fallback:', e);
  }
}

/**
 * Securely save PIN with PBKDF2 hashing
 */
export async function saveSecurePin(pin: string): Promise<boolean> {
  try {
    const salt = generateSalt();
    const hashedPin = await hashPin(pin, salt);
    const payload = JSON.stringify({ hash: hashedPin, salt: bytesToHex(salt) });

    // Primary store: Android Keystore via react-native-keychain.
    let keychainOk = false;
    try {
      await Keychain.setGenericPassword('pin', payload, {
        service: PIN_SERVICE,
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED,
      });
      // Read-back check: some firmwares (e.g. Rockchip RK3568 signage boards,
      // issue #200) report a successful write but never persist a readable
      // value. Trust the Keychain only if we can read the payload straight back.
      const check = await Keychain.getGenericPassword({ service: PIN_SERVICE });
      keychainOk = !!check && check.password === payload;
    } catch (e) {
      console.warn('[SecureStorage] Keychain write/read-back failed:', e);
    }

    if (keychainOk) {
      // Keychain is reliable here → make sure no stale fallback lingers.
      await clearPinFallback();
    } else {
      // Keychain unreliable on this device → persist the irreversible PBKDF2
      // hash+salt (never the plaintext PIN) in AsyncStorage, which does survive
      // restarts on these boards (other settings already persist fine there).
      console.warn('[SecureStorage] Keychain did not persist PIN; using AsyncStorage fallback (issue #200)');
      await savePinFallback(payload);
    }
    await markPinSet();

    // Also save hash for ADB verification (keeps native and RN in sync)
    if (Platform.OS === 'android' && KioskModule?.saveAdbPinHash) {
      try {
        await KioskModule.saveAdbPinHash(pin);
        console.log('[SecureStorage] ADB PIN hash synced');
      } catch (e) {
        console.warn('[SecureStorage] Failed to sync ADB PIN hash:', e);
        // Non-fatal: ADB config just won't work, but app PIN still works
      }
    }

    // Reset attempts when new PIN is set
    await resetPinAttempts();

    return true;
  } catch (error) {
    console.error('[SecureStorage] Error saving PIN:', error);
    return false;
  }
}

/**
 * Verify PIN against stored hash
 * Supports migration from legacy plaintext PIN (v1.0.0-1.0.3) to PBKDF2
 */
export async function verifySecurePin(inputPin: string): Promise<{
  success: boolean;
  attemptsRemaining?: number;
  lockoutTimeRemaining?: number;
  message?: string;
}> {
  try {
    // Check if locked out
    const lockoutStatus = await checkLockout();
    if (lockoutStatus.isLockedOut) {
      return {
        success: false,
        lockoutTimeRemaining: lockoutStatus.timeRemaining ?? undefined,
        message: `Too many failed attempts. Try again in ${Math.ceil((lockoutStatus.timeRemaining || 0) / 60000)} minutes.`,
      };
    }

    // Get stored PIN data from Keystore. A broken keystore (issue #200) can
    // throw here rather than return null — treat that as "no value" so we can
    // still fall back to AsyncStorage / the default PIN instead of dead-ending.
    let credentials: Awaited<ReturnType<typeof Keychain.getGenericPassword>> = false;
    try {
      credentials = await Keychain.getGenericPassword({ service: PIN_SERVICE });
    } catch (e) {
      console.warn('[SecureStorage] Keychain read failed during verify:', e);
    }

    if (!credentials) {
      // Keychain empty — either genuinely unset, or a broken keystore that
      // never persisted the PIN (issue #200). Try the AsyncStorage fallback
      // (same PBKDF2 hash+salt) BEFORE the legacy/default paths.
      const fallback = await getPinFallback();
      if (fallback) {
        const inputHash = await hashPin(inputPin, hexToBytes(fallback.salt));
        if (inputHash === fallback.hash) {
          await resetPinAttempts();
          await markPinSet(); // PINs saved before the flag existed
          return { success: true };
        }
        await recordFailedAttempt();
        const maxAttempts = await getMaxAttempts();
        const attempts = await getPinAttempts();
        if (attempts.count >= maxAttempts) {
          return {
            success: false,
            lockoutTimeRemaining: LOCKOUT_DURATION,
            message: `Too many failed attempts. Locked for 15 minutes.`,
          };
        }
        return {
          success: false,
          attemptsRemaining: maxAttempts - attempts.count,
          message: 'Incorrect PIN',
        };
      }

      // No PIN in Keystore - Check for legacy plaintext PIN in AsyncStorage (v0)
      const legacyPlaintextPin = await checkLegacyPlaintextPin();

      if (legacyPlaintextPin) {
        // Found plaintext PIN from v1.0.0-1.0.3
        if (inputPin === legacyPlaintextPin) {
          // Success - migrate to v2
          await saveSecurePin(inputPin); // Save with PBKDF2
          await clearLegacyPlaintextPin(); // Remove plaintext
          await resetPinAttempts();
          return {
            success: true,
            message: 'PIN upgraded from plaintext to secure PBKDF2'
          };
        } else {
          // Failed plaintext verification
          await recordFailedAttempt();
          const maxAttempts = await getMaxAttempts();
          const attempts = await getPinAttempts();

          if (attempts.count >= maxAttempts) {
            return {
              success: false,
              lockoutTimeRemaining: LOCKOUT_DURATION,
              message: `Too many failed attempts. Locked for 15 minutes.`,
            };
          }

          return {
            success: false,
            attemptsRemaining: maxAttempts - attempts.count,
            message: 'Incorrect PIN',
          };
        }
      }

      // A PIN was set but cannot be read (Keystore failing, #258): refuse rather than
      // fall back to the default. Not a failed attempt, there is nothing to guess against.
      if (await isPinMarkedSet()) {
        console.error('[SecureStorage] A PIN was set but cannot be read; refusing the default PIN');
        return {
          success: false,
          // Any ADB config sent with the PIN saves it again (docs/adb-configuration.md)
          message: 'The saved PIN cannot be read. Send any ADB config with the PIN to save it again.',
        };
      }

      // No PIN at all - use default '1234' (backward compatibility)
      if (inputPin === '1234') {
        await resetPinAttempts();
        return { success: true };
      } else {
        await recordFailedAttempt();
        const maxAttempts = await getMaxAttempts();
        const attempts = await getPinAttempts();
        return {
          success: false,
          attemptsRemaining: maxAttempts - attempts.count,
          message: 'Incorrect PIN',
        };
      }
    }

    // Has PIN in Keystore - Verify with PBKDF2 (v2)
    const pinData = JSON.parse(credentials.password);
    const { hash: storedHash, salt: saltHex } = pinData;
    const salt = hexToBytes(saltHex);
    const inputHash = await hashPin(inputPin, salt);

    if (inputHash === storedHash) {
      // Success - reset attempts
      await resetPinAttempts();
      await markPinSet(); // PINs saved before the flag existed
      return { success: true };
    } else {
      // Failed - record attempt
      await recordFailedAttempt();
      const maxAttempts = await getMaxAttempts();
      const attempts = await getPinAttempts();

      if (attempts.count >= maxAttempts) {
        return {
          success: false,
          lockoutTimeRemaining: LOCKOUT_DURATION,
          message: `Too many failed attempts. Locked for 15 minutes.`,
        };
      }

      return {
        success: false,
        attemptsRemaining: maxAttempts - attempts.count,
        message: 'Incorrect PIN',
      };
    }
  } catch (error) {
    console.error('[SecureStorage] Error verifying PIN:', error);
    return {
      success: false,
      message: 'Error verifying PIN',
    };
  }
}

/**
 * Get current PIN attempts data
 */
async function getPinAttempts(): Promise<PinAttempts> {
  try {
    const data = await AsyncStorage.getItem(ATTEMPTS_KEY);
    if (data) {
      const attempts: PinAttempts = JSON.parse(data);
      const now = Date.now();
      
      // Reset attempts if more than 1 hour has passed since last attempt
      if (attempts.lastAttempt > 0 && (now - attempts.lastAttempt) > ATTEMPTS_RESET_DURATION) {
        // Reset and persist to storage
        const resetAttempts: PinAttempts = {
          count: 0,
          lastAttempt: 0,
          lockoutUntil: null,
        };
        await AsyncStorage.setItem(ATTEMPTS_KEY, JSON.stringify(resetAttempts));
        return resetAttempts;
      }
      
      return attempts;
    }
  } catch (error) {
    console.error('[SecureStorage] Error reading attempts:', error);
  }

  return {
    count: 0,
    lastAttempt: 0,
    lockoutUntil: null,
  };
}

/**
 * Get max attempts from settings
 */
async function getMaxAttempts(): Promise<number> {
  try {
    const maxAttempts = await StorageService.getPinMaxAttempts();
    return Math.max(1, Math.min(100, maxAttempts)); // Clamp between 1 and 100
  } catch (error) {
    console.error('[SecureStorage] Error getting max attempts:', error);
    return DEFAULT_MAX_ATTEMPTS;
  }
}

/**
 * Record a failed PIN attempt
 */
async function recordFailedAttempt(): Promise<void> {
  try {
    const maxAttempts = await getMaxAttempts();
    const attempts = await getPinAttempts();
    const now = Date.now();

    attempts.count += 1;
    attempts.lastAttempt = now;

    // If max attempts reached, set lockout
    if (attempts.count >= maxAttempts) {
      attempts.lockoutUntil = now + LOCKOUT_DURATION;
      console.warn(`[SecureStorage] Max attempts (${maxAttempts}) reached - locking for 15 minutes`);
    }

    await AsyncStorage.setItem(ATTEMPTS_KEY, JSON.stringify(attempts));
  } catch (error) {
    console.error('[SecureStorage] Error recording attempt:', error);
  }
}

/**
 * Reset PIN attempts counter
 */
async function resetPinAttempts(): Promise<void> {
  try {
    await AsyncStorage.multiRemove([ATTEMPTS_KEY, LOCKOUT_KEY]);
  } catch (error) {
    console.error('[SecureStorage] Error resetting attempts:', error);
  }
}

/**
 * Check if currently locked out
 */
async function checkLockout(): Promise<{
  isLockedOut: boolean;
  timeRemaining: number | null;
}> {
  try {
    const attempts = await getPinAttempts();

    if (!attempts.lockoutUntil) {
      return { isLockedOut: false, timeRemaining: null };
    }

    const now = Date.now();
    const timeRemaining = attempts.lockoutUntil - now;

    if (timeRemaining > 0) {
      return { isLockedOut: true, timeRemaining };
    } else {
      // Lockout expired - reset
      await resetPinAttempts();
      return { isLockedOut: false, timeRemaining: null };
    }
  } catch (error) {
    console.error('[SecureStorage] Error checking lockout:', error);
    return { isLockedOut: false, timeRemaining: null };
  }
}

/**
 * Get lockout status for UI display
 */
export async function getLockoutStatus(): Promise<{
  isLockedOut: boolean;
  timeRemaining: number | null;
  attemptsRemaining: number;
}> {
  const maxAttempts = await getMaxAttempts();
  const lockout = await checkLockout();
  const attempts = await getPinAttempts();

  return {
    isLockedOut: lockout.isLockedOut,
    timeRemaining: lockout.timeRemaining,
    attemptsRemaining: Math.max(0, maxAttempts - attempts.count),
  };
}

/**
 * Check if PIN exists (for migration from old system)
 * Returns true if there's a PIN in Keychain OR a legacy PIN in AsyncStorage
 */
export async function hasSecurePin(): Promise<boolean> {
  try {
    // Check Keychain first (may throw on a broken keystore — treat as absent)
    try {
      const credentials = await Keychain.getGenericPassword({ service: PIN_SERVICE });
      if (credentials) {
        return true;
      }
    } catch (e) {
      console.warn('[SecureStorage] Keychain read failed in hasSecurePin:', e);
    }

    // AsyncStorage fallback (set when the keystore is unreliable — issue #200)
    if (await getPinFallback()) {
      return true;
    }

    // Check for legacy plaintext PIN in AsyncStorage
    const legacyPin = await checkLegacyPlaintextPin();
    return !!legacyPin;
  } catch (error) {
    return false;
  }
}

/**
 * Migrate old plaintext PIN to secure storage
 */
export async function migrateOldPin(oldPin: string | null): Promise<void> {
  try {
    if (oldPin && oldPin !== '1234') {
      await saveSecurePin(oldPin);
    }
  } catch (error) {
    console.error('[SecureStorage] Error migrating PIN:', error);
  }
}

/**
 * Clear all PIN data (for reset)
 */
export async function clearSecurePin(): Promise<void> {
  try {
    await Keychain.resetGenericPassword({ service: PIN_SERVICE });
    await resetPinAttempts();
    await clearLegacyPlaintextPin(); // Also clear any plaintext PIN
    await clearPinFallback(); // And the AsyncStorage fallback (issue #200)
    await AsyncStorage.removeItem(PIN_SET_KEY); // The default PIN applies again
    
    // Also clear ADB PIN hash
    if (Platform.OS === 'android' && KioskModule?.clearAdbPinHash) {
      try {
        await KioskModule.clearAdbPinHash();
        console.log('[SecureStorage] ADB PIN hash cleared');
      } catch (e) {
        console.warn('[SecureStorage] Failed to clear ADB PIN hash:', e);
      }
    }
  } catch (error) {
    console.error('[SecureStorage] Error clearing PIN:', error);
  }
}

/**
 * Check for legacy plaintext PIN in AsyncStorage (v1.0.0-1.0.3)
 */
async function checkLegacyPlaintextPin(): Promise<string | null> {
  try {
    // Check old storage key used in v1.0.0-1.0.3
    const plaintextPin = await AsyncStorage.getItem('@kiosk_pin');
    if (plaintextPin && plaintextPin !== '' && plaintextPin !== '1234') {
      return plaintextPin;
    }
    return null;
  } catch (error) {
    console.error('[SecureStorage] Error checking legacy PIN:', error);
    return null;
  }
}

/**
 * Clear legacy plaintext PIN from AsyncStorage
 */
async function clearLegacyPlaintextPin(): Promise<void> {
  try {
    await AsyncStorage.removeItem('@kiosk_pin');
  } catch (error) {
    console.error('[SecureStorage] Error clearing legacy PIN:', error);
  }
}

// ============================================
// REST API KEY SECURE STORAGE
// ============================================

/**
 * Save REST API key securely in Keychain
 * Migrates from AsyncStorage if exists (backward compatibility)
 */
export async function saveSecureApiKey(apiKey: string): Promise<boolean> {
  try {
    if (!apiKey || apiKey.trim() === '') {
      // Empty key - remove from both storages
      await clearSecureApiKey();
      return true;
    }

    // Store in Keychain
    await Keychain.setGenericPassword(
      'api_key',
      apiKey,
      {
        service: API_KEY_SERVICE,
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED,
      }
    );

    // Clear legacy storage if exists (migration cleanup)
    await clearLegacyApiKey();

    console.log('[SecureStorage] API key saved to Keychain');
    return true;
  } catch (error) {
    console.error('[SecureStorage] Error saving API key:', error);
    return false;
  }
}

/**
 * Get REST API key from secure storage
 * Supports migration from legacy AsyncStorage (backward compatibility)
 */
/**
 * The outcome of reading a secret, with the one distinction that matters for security:
 * a secret that is not set is not the same thing as a secret we could not read.
 *
 * Both used to come back as an empty string. On a device whose Keystore HAL is broken
 * (issue #258) every Keychain call throws, the REST API key read as "", and
 * KioskHttpServer skips its auth check entirely when no key is set: the server then
 * served every endpoint unauthenticated on the LAN, for a configuration whose owner had
 * deliberately set a key. Nothing said so. Telling the two apart lets the caller fail
 * closed on a read failure while leaving a deliberately keyless setup alone.
 */
export type SecureRead = { value: string; readFailed: boolean };

export async function readSecureApiKey(): Promise<SecureRead> {
  try {
    // First, try to get from Keychain
    const credentials = await Keychain.getGenericPassword({ service: API_KEY_SERVICE });

    if (credentials && credentials.password) {
      return { value: credentials.password, readFailed: false };
    }

    // If not in Keychain, check legacy AsyncStorage (migration)
    const legacyKey = await checkLegacyApiKey();
    if (legacyKey) {
      console.log('[SecureStorage] Migrating API key from AsyncStorage to Keychain');
      // Migrate to Keychain
      await saveSecureApiKey(legacyKey);
      // Return the migrated key
      return { value: legacyKey, readFailed: false };
    }

    // No key found anywhere
    return { value: '', readFailed: false };
  } catch (error) {
    console.error('[SecureStorage] Error getting API key:', error);
    return { value: '', readFailed: true };
  }
}

export async function getSecureApiKey(): Promise<string> {
  return (await readSecureApiKey()).value;
}

/**
 * Clear REST API key from secure storage
 */
export async function clearSecureApiKey(): Promise<void> {
  try {
    await Keychain.resetGenericPassword({ service: API_KEY_SERVICE });
    await clearLegacyApiKey();
    console.log('[SecureStorage] API key cleared');
  } catch (error) {
    console.error('[SecureStorage] Error clearing API key:', error);
  }
}

/**
 * Check for legacy API key in AsyncStorage
 */
async function checkLegacyApiKey(): Promise<string | null> {
  try {
    const legacyKey = await AsyncStorage.getItem(LEGACY_API_KEY);
    if (legacyKey && legacyKey !== '') {
      return legacyKey;
    }
    return null;
  } catch (error) {
    console.error('[SecureStorage] Error checking legacy API key:', error);
    return null;
  }
}

/**
 * Clear legacy API key from AsyncStorage
 */
async function clearLegacyApiKey(): Promise<void> {
  try {
    await AsyncStorage.removeItem(LEGACY_API_KEY);
  } catch (error) {
    console.error('[SecureStorage] Error clearing legacy API key:', error);
  }
}

// ============================================
// Passwords that have to be readable (MQTT, HTTP Basic Auth)
// ============================================

interface PasswordSlot {
  service: string;
  username: string;
  unprotectedKey: string;
  label: string;
}

const MQTT_PASSWORD: PasswordSlot = {
  service: MQTT_PASSWORD_SERVICE,
  username: 'mqtt_password',
  unprotectedKey: MQTT_UNPROTECTED_KEY,
  label: 'MQTT password',
};

const BASIC_AUTH_PASSWORD: PasswordSlot = {
  service: BASIC_AUTH_PASSWORD_SERVICE,
  username: 'basic_auth_password',
  unprotectedKey: BASIC_AUTH_UNPROTECTED_KEY,
  label: 'basic auth password',
};

const pendingWrites = new Map<string, Promise<unknown>>();

/**
 * One write at a time per password. The MQTT field saves on every keystroke, and a save that
 * read back what the next one wrote would take a working Keystore for a broken one.
 */
function inOrder<T>(slot: PasswordSlot, write: () => Promise<T>): Promise<T> {
  const result = (pendingWrites.get(slot.service) ?? Promise.resolve()).then(write);
  pendingWrites.set(slot.service, result.catch(() => undefined));
  return result;
}

function savePassword(slot: PasswordSlot, password: string): Promise<boolean> {
  return inOrder(slot, async () => {
    if (!password || password.trim() === '') {
      await removePassword(slot);
      return true;
    }
    try {
      await Keychain.setGenericPassword(slot.username, password, {
        service: slot.service,
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED,
      });
      // Some firmwares report success and keep nothing (#200)
      const saved = await Keychain.getGenericPassword({ service: slot.service });
      if (saved && saved.password === password) {
        await AsyncStorage.removeItem(slot.unprotectedKey);
        return true;
      }
      console.error(`[SecureStorage] Keychain did not keep the ${slot.label}`);
    } catch (error) {
      console.error(`[SecureStorage] Error saving ${slot.label}:`, error);
    }
    try {
      if ((await AsyncStorage.getItem(slot.unprotectedKey)) !== null) {
        return await writeUnprotected(slot, password);
      }
    } catch (error) {
      console.error(`[SecureStorage] Error reading the unprotected ${slot.label}:`, error);
    }
    return false;
  });
}

async function writeUnprotected(slot: PasswordSlot, password: string): Promise<boolean> {
  try {
    await AsyncStorage.setItem(slot.unprotectedKey, password);
    return true;
  } catch (error) {
    console.error(`[SecureStorage] Error saving the unprotected ${slot.label}:`, error);
    return false;
  }
}

async function readPassword(slot: PasswordSlot): Promise<string> {
  try {
    // First, because it only exists while the Keystore does not hold the current password
    const unprotected = await AsyncStorage.getItem(slot.unprotectedKey);
    if (unprotected) return unprotected;
    const credentials = await Keychain.getGenericPassword({ service: slot.service });
    return credentials ? credentials.password : '';
  } catch (error) {
    console.error(`[SecureStorage] Error getting ${slot.label}:`, error);
    return '';
  }
}

async function removePassword(slot: PasswordSlot): Promise<void> {
  try {
    await AsyncStorage.removeItem(slot.unprotectedKey);
    await Keychain.resetGenericPassword({ service: slot.service });
  } catch (error) {
    console.error(`[SecureStorage] Error clearing ${slot.label}:`, error);
  }
}

// ============================================
// MQTT PASSWORD SECURE STORAGE
// ============================================

/**
 * Returns false when the Keystore did not keep the password (#200, #258). The caller can then
 * ask the user about saveMqttPasswordUnprotected(). Once they agreed, later changes go to the
 * same place without asking again.
 */
export function saveSecureMqttPassword(password: string): Promise<boolean> {
  return savePassword(MQTT_PASSWORD, password);
}

/**
 * Keep the password readable in the app's private storage. Only call this after
 * saveSecureMqttPassword() returned false and the user agreed.
 */
export function saveMqttPasswordUnprotected(password: string): Promise<boolean> {
  return inOrder(MQTT_PASSWORD, () => writeUnprotected(MQTT_PASSWORD, password));
}

export function getSecureMqttPassword(): Promise<string> {
  return readPassword(MQTT_PASSWORD);
}

export function clearSecureMqttPassword(): Promise<void> {
  return inOrder(MQTT_PASSWORD, () => removePassword(MQTT_PASSWORD));
}

// ============================================
// HTTP Basic Auth Password
// ============================================

/**
 * Returns false when the Keystore did not keep the password (#200, #258). The caller can then
 * ask the user about saveBasicAuthPasswordUnprotected(). Once they agreed, later changes go to the
 * same place without asking again.
 */
export function saveSecureBasicAuthPassword(password: string): Promise<boolean> {
  return savePassword(BASIC_AUTH_PASSWORD, password);
}

/**
 * Keep the password readable in the app's private storage. Only call this after
 * saveSecureBasicAuthPassword() returned false and the user agreed.
 */
export function saveBasicAuthPasswordUnprotected(password: string): Promise<boolean> {
  return inOrder(BASIC_AUTH_PASSWORD, () => writeUnprotected(BASIC_AUTH_PASSWORD, password));
}

export function getSecureBasicAuthPassword(): Promise<string> {
  return readPassword(BASIC_AUTH_PASSWORD);
}

export function clearSecureBasicAuthPassword(): Promise<void> {
  return inOrder(BASIC_AUTH_PASSWORD, () => removePassword(BASIC_AUTH_PASSWORD));
}

// ============================================
// CLOUD CREDENTIALS
// ============================================

export interface CloudCredentials {
  deviceId: string;
  apiKey: string;
  cloudUrl: string;
  organizationName: string;
}

/**
 * True only when the Keystore took the credentials and gives the same value back (#321).
 * On some boards the Keystore refuses the write, or accepts it and returns nothing: the
 * error used to be swallowed, so enrollment reported success with nothing stored. They
 * are never written anywhere else: a device API key in app storage is a bearer token
 * anyone with a backup or root can replay (the same rule as the MQTT password, #258).
 */
export async function saveCloudCredentials(creds: CloudCredentials): Promise<boolean> {
  const value = JSON.stringify(creds);
  try {
    await Keychain.setGenericPassword(
      'cloud',
      value,
      { service: CLOUD_CREDENTIALS_SERVICE, accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED },
    );
    const stored = await Keychain.getGenericPassword({ service: CLOUD_CREDENTIALS_SERVICE });
    if (stored && stored.password === value) return true;
    console.error('[SecureStorage] Cloud credentials did not read back from the Keystore');
    return false;
  } catch (error) {
    console.error('[SecureStorage] Error saving cloud credentials:', error);
    return false;
  }
}

export async function getCloudCredentials(): Promise<CloudCredentials | null> {
  try {
    const creds = await Keychain.getGenericPassword({ service: CLOUD_CREDENTIALS_SERVICE });
    if (!creds) return null;
    return JSON.parse(creds.password) as CloudCredentials;
  } catch (error) {
    console.error('[SecureStorage] Error getting cloud credentials:', error);
    return null;
  }
}

export async function clearCloudCredentials(): Promise<void> {
  try {
    await Keychain.resetGenericPassword({ service: CLOUD_CREDENTIALS_SERVICE });
  } catch (error) {
    console.error('[SecureStorage] Error clearing cloud credentials:', error);
  }
}

// ============================================
// SENSITIVE CONFIG EXPORT / IMPORT
// ============================================

export interface SensitiveConfig {
  pin?: string | null;
  mqttPassword?: string;
  restApiKey?: string;
  httpBasicAuthPassword?: string;
}

export async function exportSensitiveConfig(): Promise<SensitiveConfig> {
  const [mqttPassword, restApiKey, httpBasicAuthPassword] = await Promise.all([
    getSecureMqttPassword(),
    getSecureApiKey(),
    getSecureBasicAuthPassword(),
  ]);
  return {
    pin: null, // Never exported — PIN is one-way (cloud → device only)
    mqttPassword,
    restApiKey,
    httpBasicAuthPassword,
  };
}

export async function importSensitiveConfig(sensitive: SensitiveConfig): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  if (sensitive.pin && sensitive.pin.length > 0) {
    tasks.push(saveSecurePin(sensitive.pin));
  }
  if (sensitive.mqttPassword !== undefined) {
    tasks.push(saveSecureMqttPassword(sensitive.mqttPassword));
  }
  if (sensitive.restApiKey !== undefined) {
    tasks.push(saveSecureApiKey(sensitive.restApiKey));
  }
  if (sensitive.httpBasicAuthPassword !== undefined) {
    tasks.push(saveSecureBasicAuthPassword(sensitive.httpBasicAuthPassword));
  }

  await Promise.all(tasks);
}
