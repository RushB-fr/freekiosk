package com.freekiosk

import android.content.Context
import android.database.sqlite.SQLiteDatabase

object VolumePolicy {
    fun readAsyncStorageValue(
        context: Context,
        key: String,
        defaultValue: String
    ): String {
        return try {
            val dbPath = context.getDatabasePath("RKStorage").absolutePath

            SQLiteDatabase.openDatabase(
                dbPath,
                null,
                SQLiteDatabase.OPEN_READONLY
            ).use { db ->
                db.rawQuery(
                    "SELECT value FROM catalystLocalStorage WHERE key = ?",
                    arrayOf(key)
                ).use { cursor ->
                    if (cursor.moveToFirst()) {
                        cursor.getString(0) ?: defaultValue
                    } else {
                        defaultValue
                    }
                }
            }
        } catch (e: Exception) {
            android.util.Log.w(
                "VolumePolicy",
                "Could not read AsyncStorage key $key; using default",
                e
            )
            defaultValue
        }
    }

    fun minimumRawVolume(maxVolume: Int, minimumPercent: Int): Int {
        if (maxVolume <= 0) return 0

        val percent = minimumPercent.coerceIn(0, 100)
        return (maxVolume * percent + 99) / 100
    }

    fun shouldBlockMute(mode: String, minimumPercent: Int): Boolean {
        return mode == "locked" ||
            (mode == "minimum" && minimumPercent.coerceIn(0, 100) > 0)
    }
}
