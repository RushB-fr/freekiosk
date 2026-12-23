package com.freekiosk

import android.app.admin.DevicePolicyManager
import android.content.Context
import android.database.sqlite.SQLiteDatabase

/**
 * #378: Recents (Overview) in Multi-App Lock Mode, as an opt-in.
 *
 * Lock task hides the Overview button unless LOCK_TASK_FEATURE_OVERVIEW is set, so users of
 * the Multi-App home screen could only switch apps by going back through the grid. With the
 * setting on and the kiosk in Multi-App mode, the Overview feature is added wherever the lock
 * task features are built (MainActivity, KioskModule, AppLauncherModule, BootLockActivity).
 *
 * DevicePolicyManager.setLockTaskFeatures() throws IllegalArgumentException when OVERVIEW is
 * set without HOME, which aborts the whole feature update: HOME is always added with it, so
 * the Home button appears too. Lock task still refuses to start a package that is not in the
 * lock task whitelist.
 */
object LockTaskOverview {
    /** AsyncStorage key of the opt-in setting ("true" when on). Also the ADB key allow_overview. */
    const val STORAGE_KEY = "@kiosk_allow_overview"

    /** The flags with OVERVIEW (and the HOME it requires) added when [allowed]. Callers are API 28+ (setLockTaskFeatures). */
    fun applyTo(features: Int, allowed: Boolean): Int =
        if (allowed) {
            features or DevicePolicyManager.LOCK_TASK_FEATURE_HOME or DevicePolicyManager.LOCK_TASK_FEATURE_OVERVIEW
        } else {
            features
        }

    /** Setting on and the kiosk in Multi-App mode (external app display, multi mode). */
    fun isAllowed(allowOverview: String?, displayMode: String?, externalAppMode: String?): Boolean =
        allowOverview == "true" && displayMode == "external_app" && externalAppMode == "multi"

    /** Reads the setting and the mode from AsyncStorage now, so a change applies on the next call. */
    fun isAllowed(context: Context): Boolean {
        return try {
            val db = SQLiteDatabase.openDatabase(
                context.getDatabasePath("RKStorage").absolutePath, null, SQLiteDatabase.OPEN_READONLY)
            try {
                fun read(key: String): String? =
                    db.rawQuery("SELECT value FROM catalystLocalStorage WHERE key = ?", arrayOf(key)).use {
                        if (it.moveToFirst()) it.getString(0) else null
                    }
                isAllowed(read(STORAGE_KEY), read("@kiosk_display_mode"), read("@kiosk_external_app_mode"))
            } finally {
                db.close()
            }
        } catch (e: Exception) {
            DebugLog.d("LockTaskOverview", "Cannot read allow_overview: ${e.message}")
            false
        }
    }
}
