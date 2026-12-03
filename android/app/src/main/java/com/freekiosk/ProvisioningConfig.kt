package com.freekiosk

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.PersistableBundle
import android.util.Log
import org.json.JSONObject

/**
 * Settings carried in the setup-wizard QR code.
 *
 * The admin extras bundle of a provisioning QR can hold, next to the cloud
 * enrollment keys, any key the ADB configuration accepts ("pin", "url",
 * "mqtt_broker_url", ...). During provisioning the app is not running yet, so
 * they are only stored here; the first launch of MainActivity hands them to
 * handleAdbConfig as if they had come from `adb shell am start`. That way a QR
 * gets the ADB rules: a PIN is required on a fresh device (without it nothing
 * is applied), it is hashed, and the MQTT password goes to the keychain. Other
 * keys are left out.
 *
 * The stored copy lives in the app's private preferences only until that first
 * launch, which removes it before applying it, so a bad value cannot loop.
 */
object ProvisioningConfig {
    private const val TAG = "FKProvisioningConfig"
    const val PREFS = "FreeKioskProvisioningConfig"
    private const val KEY_EXTRAS = "extras"

    /** Read by the cloud enrollment from the same bundle, see DeviceAdminReceiver. */
    private val ENROLLMENT_KEYS = setOf(
        DeviceAdminReceiver.KEY_TOKEN,
        DeviceAdminReceiver.KEY_CLOUD_URL,
        DeviceAdminReceiver.KEY_ORG_ID,
    )

    /**
     * The config keys among [values], as strings. The QR is JSON, so a value can
     * arrive as a String, Boolean, Int, Long or Double; the ADB path reads them
     * all as strings. Nested objects and arrays are dropped: the ADB keys that
     * take JSON ("config", "managed_apps", ...) take it as a string.
     */
    fun select(values: Map<String, Any?>, isConfigKey: (String) -> Boolean): Map<String, String> =
        values.filter { (key, value) ->
            key !in ENROLLMENT_KEYS && isConfigKey(key) &&
                (value is String || value is Boolean || value is Number)
        }.mapValues { it.value.toString() }

    private fun isConfigKey(key: String): Boolean =
        key in MainActivity.ADB_SIMPLE_KEYS || key in MainActivity.ADB_SPECIAL_KEYS

    /**
     * Store the config keys of a provisioning intent's admin extras. Returns true
     * when something was stored. Never throws: it runs inside provisioning, where
     * an exception would cost the device its setup (see PolicyComplianceActivity).
     */
    @Suppress("DEPRECATION")
    fun store(context: Context, intent: Intent): Boolean {
        return try {
            val raw = intent.extras?.get(
                android.app.admin.DevicePolicyManager.EXTRA_PROVISIONING_ADMIN_EXTRAS_BUNDLE
            )
            val values: Map<String, Any?> = when (raw) {
                is PersistableBundle -> raw.keySet().associateWith { raw.get(it) }
                is Bundle -> raw.keySet().associateWith { raw.get(it) }
                else -> return false
            }
            val config = select(values, ::isConfigKey)
            if (config.isEmpty()) return false
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_EXTRAS, JSONObject(config).toString())
                .commit()
            Log.i(TAG, "Stored ${config.size} setting(s) from the QR code: ${config.keys.joinToString(", ")}")
            true
        } catch (e: Exception) {
            Log.e(TAG, "Could not store the QR settings: ${e.message}", e)
            false
        }
    }

    /**
     * The stored settings as an ADB-style intent, or null when there are none.
     * Removes them first, so they are applied once whatever happens next.
     */
    fun consume(context: Context): Intent? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val json = prefs.getString(KEY_EXTRAS, null) ?: return null
        prefs.edit().remove(KEY_EXTRAS).commit()
        return try {
            val config = JSONObject(json)
            Intent().apply {
                for (key in config.keys()) putExtra(key, config.getString(key))
            }
        } catch (e: Exception) {
            Log.e(TAG, "Stored QR settings are unreadable: ${e.message}", e)
            null
        }
    }
}
