package com.freekiosk

import android.content.Context
import android.database.sqlite.SQLiteDatabase

/**
 * #380: on-screen Home button of the Multi-App mode.
 *
 * While a managed app is in front, OverlayService draws a small floating button that brings
 * FreeKiosk back to the front, which in Multi-App mode always shows the home grid (KioskScreen's
 * AppState listener), with no PIN and without the settings. Opt-in, Multi-App mode only: in
 * single-app mode there is no grid to go back to. Same keys and defaults as
 * src/utils/multiAppHomeButton.ts and storage.ts.
 */
object MultiAppHomeButton {
    /** AsyncStorage key of the opt-in setting ("true" when on). Also the ADB key multi_app_home_button. */
    const val STORAGE_KEY = "@kiosk_multi_app_home_button"

    /** AsyncStorage key of the corner. Also the ADB key multi_app_home_button_position. */
    const val POSITION_KEY = "@kiosk_multi_app_home_button_position"

    val POSITIONS = listOf("top-left", "top-right", "bottom-left", "bottom-right")

    /** Bottom left: the return-to-settings button defaults to bottom right. */
    const val DEFAULT_POSITION = "bottom-left"

    data class Config(val enabled: Boolean, val position: String)

    /** Setting on and the kiosk in Multi-App mode (external app display, multi mode). */
    fun isEnabled(setting: String?, displayMode: String?, externalAppMode: String?): Boolean =
        setting == "true" && displayMode == "external_app" && externalAppMode == "multi"

    /** A known corner, or the default. */
    fun normalizePosition(value: String?): String = value?.takeIf { it in POSITIONS } ?: DEFAULT_POSITION

    /** Shown only when enabled, drawable, and FreeKiosk itself is not the activity in front. */
    fun shouldShow(enabled: Boolean, canDrawOverlays: Boolean, freeKioskInFront: Boolean): Boolean =
        enabled && canDrawOverlays && !freeKioskInFront

    /** Reads the setting, the corner and the mode from AsyncStorage now. */
    fun read(context: Context): Config {
        return try {
            val db = SQLiteDatabase.openDatabase(
                context.getDatabasePath("RKStorage").absolutePath, null, SQLiteDatabase.OPEN_READONLY)
            try {
                fun get(key: String): String? =
                    db.rawQuery("SELECT value FROM catalystLocalStorage WHERE key = ?", arrayOf(key)).use {
                        if (it.moveToFirst()) it.getString(0) else null
                    }
                Config(
                    enabled = isEnabled(get(STORAGE_KEY), get("@kiosk_display_mode"), get("@kiosk_external_app_mode")),
                    position = normalizePosition(get(POSITION_KEY)),
                )
            } finally {
                db.close()
            }
        } catch (e: Exception) {
            DebugLog.d("MultiAppHomeButton", "Cannot read multi_app_home_button: ${e.message}")
            Config(enabled = false, position = DEFAULT_POSITION)
        }
    }
}
