package com.freekiosk

import android.Manifest
import android.annotation.SuppressLint
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.TelephonyManager
import android.util.Log

/**
 * #442: the hardware serial number and the IMEI, for a fleet's asset register.
 *
 * Device Owner only, on every Android version: Android 10+ gives these persistent
 * identifiers to no ordinary app (only to a device or profile owner holding
 * READ_PHONE_STATE), and on Android 7-9 we do not want a non-Device-Owner install to start
 * reporting them either, so nothing changes there. A Device Owner grants itself
 * READ_PHONE_STATE silently (MainActivity at launch, and [ensurePhoneStatePermission] here
 * in case that has not run yet); a Play Store build does not declare the permission, so
 * there both stay null. Null whenever Android refuses or has nothing to give.
 */
object DeviceIdentifiers {
    private const val TAG = "DeviceIdentifiers"

    /**
     * A value Android returned, or null when it is not a real identifier: null, blank, or
     * Build.UNKNOWN ("unknown"), which Build.SERIAL holds on Android 10+ and on devices that
     * do not set it.
     */
    fun clean(value: String?): String? {
        val v = value?.trim() ?: return null
        if (v.isEmpty() || v.equals("unknown", ignoreCase = true)) return null
        return v
    }

    private fun isDeviceOwner(context: Context): Boolean = try {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        dpm.isDeviceOwnerApp(context.packageName)
    } catch (e: Exception) {
        false
    }

    /**
     * True when READ_PHONE_STATE is held. A Device Owner that lacks it grants it to itself,
     * without a prompt. Never asks anyone else: the identifiers are Device Owner only.
     */
    fun ensurePhoneStatePermission(context: Context): Boolean {
        if (context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED) {
            return true
        }
        if (!isDeviceOwner(context)) return false
        return try {
            val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            dpm.setPermissionGrantState(
                ComponentName(context, DeviceAdminReceiver::class.java),
                context.packageName,
                Manifest.permission.READ_PHONE_STATE,
                DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED
            )
            context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED
        } catch (e: Exception) {
            // Not declared (Play Store build) or refused by the system
            false
        }
    }

    /** Build.getSerial() for a Device Owner, else null. */
    @SuppressLint("MissingPermission", "HardwareIds") // checked by ensurePhoneStatePermission
    fun serialNumber(context: Context): String? {
        if (!isDeviceOwner(context)) return null
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (!ensurePhoneStatePermission(context)) return null
                clean(Build.getSerial())
            } else {
                @Suppress("DEPRECATION")
                clean(Build.SERIAL)
            }
        } catch (e: SecurityException) {
            Log.w(TAG, "Serial number refused: ${e.message}")
            null
        } catch (e: Exception) {
            null
        }
    }

    /**
     * The IMEI (or the MEID of a CDMA-only device) of the first slot, for a Device Owner on a
     * device with telephony, else null. A Wi-Fi-only tablet has none.
     */
    @SuppressLint("MissingPermission", "HardwareIds") // checked by ensurePhoneStatePermission
    fun imei(context: Context): String? {
        if (!isDeviceOwner(context)) return null
        return try {
            if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) return null
            if (!ensurePhoneStatePermission(context)) return null
            val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return null
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                clean(tm.imei) ?: clean(tm.meid)
            } else {
                @Suppress("DEPRECATION")
                clean(tm.deviceId)
            }
        } catch (e: SecurityException) {
            Log.w(TAG, "IMEI refused: ${e.message}")
            null
        } catch (e: Exception) {
            null
        }
    }
}
