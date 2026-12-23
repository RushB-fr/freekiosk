package com.freekiosk

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.os.SystemClock
import android.util.Log
import java.util.Calendar
import java.util.TimeZone

/**
 * Scheduled device reboot (#312).
 *
 * Why native and not like the screen scheduler: the screen scheduler is driven by KioskScreen
 * (JS timers and a JS event sent back by ScreenSchedulerReceiver), so it only works while the
 * React Native kiosk screen is mounted. A reboot has to happen whatever is in front (an
 * external app, the settings, a frozen page), so everything here runs without JS:
 *
 * - the schedule is read straight from AsyncStorage (RKStorage SQLite), like BootReceiver
 *   does, so there is one source of truth and no copy to keep in step;
 * - one AlarmManager alarm (setExactAndAllowWhileIdle, or setAndAllowWhileIdle when exact
 *   alarms are not allowed, as in Play Store builds) for the next slot only, fired in Doze;
 * - re-armed by [arm] at boot (BootReceiver), after an app update, after a clock or time zone
 *   change, after every alarm, and by JS whenever the settings may have changed
 *   (KioskScreen.loadSettings and the settings section);
 * - the reboot is DevicePolicyManager.reboot(), the same call as POST /api/reboot, so Device
 *   Owner only.
 *
 * setAlarmClock() (used for the screen wake, #307) is not used: it puts an alarm icon in the
 * status bar and a "next alarm" on the lock screen, wrong for a maintenance task, and an
 * exact alarm allowed while idle fires on time just as well.
 *
 * Reboot-loop guards, checked again when the alarm fires ([decide]): never when the device has
 * been up for less than [MIN_UPTIME_MS], at most once per scheduled slot (the slot is written
 * synchronously before rebooting), and never when the alarm comes more than
 * [MAX_LATENESS_MS] after its slot (a clock jump, a device that slept through it).
 */
object ScheduledReboot {
    private const val TAG = "ScheduledReboot"

    const val ACTION_SCHEDULED_REBOOT = "com.freekiosk.ACTION_SCHEDULED_REBOOT"
    const val EXTRA_SLOT_MS = "slot_ms"

    // 1001-1003 belong to the screen scheduler alarms (KioskModule)
    private const val REQUEST_CODE = 1004

    // AsyncStorage keys, the same as KEYS.SCHEDULED_REBOOT_* in src/utils/storage.ts
    const val KEY_ENABLED = "@kiosk_scheduled_reboot_enabled"
    const val KEY_TIME = "@kiosk_scheduled_reboot_time"
    const val KEY_DAYS = "@kiosk_scheduled_reboot_days"

    const val MIN_UPTIME_MS = 10 * 60_000L
    const val MAX_LATENESS_MS = 2 * 60 * 60_000L

    private const val PREFS_NAME = "FreeKioskScheduledReboot"
    private const val PREF_LAST_SLOT_MS = "last_reboot_slot_ms"

    val ALL_DAYS: Set<Int> = (0..6).toSet()

    private val TIME_RE = Regex("""^([01]?\d|2[0-3]):([0-5]\d)$""")

    // ---------------------------------------------------------------- pure logic (unit tested)

    /** "H:MM" / "HH:MM" as (hour, minute), or null. Same rule as parseRebootTime() in JS. */
    fun parseTime(value: String?): Pair<Int, Int>? {
        val m = TIME_RE.matchEntire(value?.trim() ?: return null) ?: return null
        return m.groupValues[1].toInt() to m.groupValues[2].toInt()
    }

    /**
     * Days of the week, 0 = Sunday ... 6 = Saturday, from a JSON array ("[1,2]", what the
     * settings store) or a comma-separated list ("1,2", what ADB passes through). Nothing valid
     * means every day. Same rule as parseRebootDays() in JS.
     */
    fun parseDays(value: String?): Set<Int> {
        val days = (value ?: "").trim().removePrefix("[").removeSuffix("]")
            .split(',')
            .mapNotNull { it.trim().toIntOrNull() }
            .filter { it in 0..6 }
            .toSet()
        return if (days.isEmpty()) ALL_DAYS else days
    }

    /**
     * The next slot strictly after [nowMs] at [hour]:[minute] local time on one of [days]
     * (0 = Sunday), or null when no day is given. Same rule as nextRebootOccurrence() in JS.
     */
    fun nextOccurrence(
        nowMs: Long,
        hour: Int,
        minute: Int,
        days: Set<Int>,
        timeZone: TimeZone = TimeZone.getDefault()
    ): Long? {
        for (offset in 0..7) {
            val c = Calendar.getInstance(timeZone).apply {
                timeInMillis = nowMs
                add(Calendar.DAY_OF_YEAR, offset)
                set(Calendar.HOUR_OF_DAY, hour)
                set(Calendar.MINUTE, minute)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            if (c.timeInMillis > nowMs && (c.get(Calendar.DAY_OF_WEEK) - 1) in days) {
                return c.timeInMillis
            }
        }
        return null
    }

    enum class Decision { REBOOT, DISABLED, NOT_DEVICE_OWNER, UPTIME_TOO_SHORT, SLOT_ALREADY_DONE, TOO_LATE }

    /** What to do when the alarm for [slotMs] fires. */
    fun decide(
        enabled: Boolean,
        deviceOwner: Boolean,
        nowMs: Long,
        slotMs: Long,
        uptimeMs: Long,
        lastSlotMs: Long
    ): Decision = when {
        !enabled -> Decision.DISABLED
        !deviceOwner -> Decision.NOT_DEVICE_OWNER
        uptimeMs < MIN_UPTIME_MS -> Decision.UPTIME_TOO_SHORT
        slotMs == lastSlotMs -> Decision.SLOT_ALREADY_DONE
        nowMs - slotMs > MAX_LATENESS_MS -> Decision.TOO_LATE
        else -> Decision.REBOOT
    }

    // ---------------------------------------------------------------- Android side

    private data class Settings(val enabled: Boolean, val hour: Int, val minute: Int, val days: Set<Int>)

    /** The schedule from AsyncStorage; disabled when it cannot be read or the time is invalid. */
    private fun readSettings(context: Context): Settings {
        val values = mutableMapOf<String, String?>()
        try {
            val dbPath = context.getDatabasePath("RKStorage").absolutePath
            val db = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY)
            try {
                db.rawQuery(
                    "SELECT key, value FROM catalystLocalStorage WHERE key IN (?, ?, ?)",
                    arrayOf(KEY_ENABLED, KEY_TIME, KEY_DAYS)
                ).use { cursor ->
                    while (cursor.moveToNext()) values[cursor.getString(0)] = cursor.getString(1)
                }
            } finally {
                db.close()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Cannot read the schedule: ${e.message}")
        }
        val time = parseTime(values[KEY_TIME]) ?: (3 to 0)
        return Settings(
            enabled = values[KEY_ENABLED] == "true",
            hour = time.first,
            minute = time.second,
            days = parseDays(values[KEY_DAYS])
        )
    }

    private fun isDeviceOwner(context: Context): Boolean = try {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        dpm.isDeviceOwnerApp(context.packageName)
    } catch (e: Exception) {
        false
    }

    private fun pendingIntent(context: Context, slotMs: Long): PendingIntent {
        val intent = Intent(context, ScheduledRebootReceiver::class.java).apply {
            action = ACTION_SCHEDULED_REBOOT
            putExtra(EXTRA_SLOT_MS, slotMs)
        }
        return PendingIntent.getBroadcast(
            context, REQUEST_CODE, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    /**
     * Arms the alarm for the next slot, or cancels it when the schedule is off or FreeKiosk is
     * not Device Owner. Idempotent: the single PendingIntent is replaced each time.
     * Returns the armed time in ms, 0 when nothing is armed.
     */
    fun arm(context: Context): Long {
        return try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val settings = readSettings(context)
            if (!settings.enabled || !isDeviceOwner(context)) {
                alarmManager.cancel(pendingIntent(context, 0L))
                Log.i(TAG, "No scheduled reboot armed (enabled=${settings.enabled})")
                return 0L
            }
            val slotMs = nextOccurrence(System.currentTimeMillis(), settings.hour, settings.minute, settings.days)
                ?: return 0L
            val operation = pendingIntent(context, slotMs)
            val exactAllowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
            var exact = exactAllowed
            if (exactAllowed) {
                try {
                    alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, slotMs, operation)
                } catch (e: SecurityException) {
                    exact = false
                }
            }
            if (!exact) {
                // Play Store builds have no exact alarm permission: may be up to an hour late
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, slotMs, operation)
            }
            Log.i(TAG, "Scheduled reboot armed for ${java.util.Date(slotMs)} (exact=$exact)")
            slotMs
        } catch (e: Exception) {
            Log.e(TAG, "Failed to arm the scheduled reboot: ${e.message}")
            0L
        }
    }

    /** The alarm fired: reboot if every guard allows it, then arm the next slot. */
    fun onAlarm(context: Context, slotMs: Long) {
        val settings = readSettings(context)
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val decision = decide(
            enabled = settings.enabled,
            deviceOwner = isDeviceOwner(context),
            nowMs = System.currentTimeMillis(),
            slotMs = slotMs,
            uptimeMs = SystemClock.elapsedRealtime(),
            lastSlotMs = prefs.getLong(PREF_LAST_SLOT_MS, -1L)
        )
        Log.i(TAG, "Scheduled reboot alarm for ${java.util.Date(slotMs)}: $decision")

        // Arm the next slot first: if the reboot below is refused, the schedule goes on
        arm(context)

        if (decision != Decision.REBOOT) return
        // commit(), not apply(): it must be on disk before the device goes down
        prefs.edit().putLong(PREF_LAST_SLOT_MS, slotMs).commit()
        try {
            val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            dpm.reboot(ComponentName(context, DeviceAdminReceiver::class.java))
        } catch (e: Exception) {
            // IllegalStateException during a phone call, SecurityException if Device Owner was lost
            Log.e(TAG, "Scheduled reboot refused: ${e.message}")
        }
    }
}

/** Receives the scheduled reboot alarm. Not exported: only our own PendingIntent reaches it. */
class ScheduledRebootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ScheduledReboot.ACTION_SCHEDULED_REBOOT) return
        val slotMs = intent.getLongExtra(ScheduledReboot.EXTRA_SLOT_MS, 0L)
        ScheduledReboot.onAlarm(context, slotMs)
    }
}

/**
 * Re-arms the scheduled reboot when the clock or the time zone changes: the alarm is an
 * absolute instant, so "03:00 local" moves with the zone. Exported because these broadcasts
 * come from the system; it only re-arms, which is harmless whoever sends it.
 */
class ScheduledRebootTimeChangeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED -> ScheduledReboot.arm(context)
        }
    }
}
