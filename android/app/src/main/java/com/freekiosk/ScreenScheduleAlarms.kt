package com.freekiosk

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import org.json.JSONArray
import java.util.Calendar

/**
 * Native side of the Screen Sleep Scheduler: owns the two AlarmManager alarms (next wake,
 * next sleep) and can compute them without React Native.
 *
 * The alarms used to be set from JS only. That left three holes:
 *
 *  - after a reboot nothing was scheduled until the JS bundle had loaded;
 *  - when the process had been killed and an alarm restarted it in the background, the
 *    receiver had no JS to ask for the following alarm, so the chain simply stopped;
 *  - a sleep alarm that fired without an activity did nothing at all, including not
 *    scheduling the wake that was supposed to end that sleep.
 *
 * JS mirrors the effective schedule here (KioskModule.syncScreenSchedule) every time it
 * loads or changes, into SharedPreferences rather than AsyncStorage: the receivers run
 * with no JS thread, and JS is also the one that knows the defaults and the merged
 * session fields. The computation below must stay in step with
 * src/types/screenScheduler.ts (getNextDailyWakeTime / getNextDailySleepTime).
 *
 * Only the daily-schedule format is handled. With the legacy rule list JS mirrors an
 * empty schedule and everything here is a no-op, which is the previous behaviour.
 */
object ScreenScheduleAlarms {
    private const val TAG = "ScreenScheduleAlarms"
    private const val PREFS = "FreeKioskSettings"
    private const val KEY_ENABLED = "screen_scheduler_enabled"
    private const val KEY_DAILY = "screen_scheduler_daily_json"

    private const val REQ_WAKE = 1001
    private const val REQ_SLEEP = 1002
    private const val REQ_SHOW_WAKE = 1003
    private const val REQ_SHOW_SLEEP = 1004

    private val TIME_REGEX = Regex("^([01]?[0-9]|2[0-3]):([0-5][0-9])$")

    /** One on/off window of a day, in minutes since midnight. */
    private data class Session(val on: Int, val off: Int)

    private data class Day(val day: Int, val sessions: List<Session>)

    // ───────────────────────── mirror written by JS ─────────────────────────

    fun sync(context: Context, enabled: Boolean, dailyJson: String?) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(KEY_ENABLED, enabled)
            .putString(KEY_DAILY, dailyJson ?: "[]")
            .apply()
    }

    fun isEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ENABLED, false)

    private fun readDays(context: Context): List<Day> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ENABLED, false)) return emptyList()
        val raw = prefs.getString(KEY_DAILY, null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            val days = mutableListOf<Day>()
            for (i in 0 until array.length()) {
                val item = array.optJSONObject(i) ?: continue
                val sessions = mutableListOf<Session>()
                fun add(onKey: String, offKey: String) {
                    val on = parseTime(item.optString(onKey, ""))
                    val off = parseTime(item.optString(offKey, ""))
                    if (on != null && off != null && on != off) sessions.add(Session(on, off))
                }
                // Same rule as getDaySessions() in screenScheduler.ts: a day that is off
                // still runs its maintenance session (session 3) when that one is enabled.
                if (item.optBoolean("enabled", false)) {
                    add("onTime", "offTime")
                    if (item.optBoolean("enableSession2", false)) add("onTime2", "offTime2")
                }
                if (item.optBoolean("enableSession3", false)) add("onTime3", "offTime3")
                days.add(Day(item.optInt("day", -1), sessions))
            }
            days
        } catch (e: Exception) {
            Log.w(TAG, "Could not parse the mirrored schedule: ${e.message}")
            emptyList()
        }
    }

    private fun parseTime(value: String): Int? {
        val match = TIME_REGEX.matchEntire(value.trim()) ?: return null
        return match.groupValues[1].toInt() * 60 + match.groupValues[2].toInt()
    }

    // ───────────────────────────── computation ─────────────────────────────

    /** Earliest moment after [nowMs] at which a session starts (wake) or ends (sleep). */
    private fun nextEvent(days: List<Day>, nowMs: Long, pick: (Session) -> Int): Long? {
        if (days.isEmpty()) return null
        for (offset in 0..7) {
            val base = Calendar.getInstance().apply {
                timeInMillis = nowMs
                add(Calendar.DAY_OF_YEAR, offset)
            }
            // Calendar: Sunday = 1. JS Date.getDay(): Sunday = 0.
            val jsDay = base.get(Calendar.DAY_OF_WEEK) - 1
            val day = days.firstOrNull { it.day == jsDay } ?: continue
            val best = day.sessions
                .map { session ->
                    val minutes = pick(session)
                    (base.clone() as Calendar).apply {
                        set(Calendar.HOUR_OF_DAY, minutes / 60)
                        set(Calendar.MINUTE, minutes % 60)
                        set(Calendar.SECOND, 0)
                        set(Calendar.MILLISECOND, 0)
                    }.timeInMillis
                }
                .filter { it > nowMs }
                .minOrNull()
            if (best != null) return best
        }
        return null
    }

    fun nextWakeMillis(context: Context, nowMs: Long = System.currentTimeMillis()): Long? =
        nextEvent(readDays(context), nowMs) { it.on }

    fun nextSleepMillis(context: Context, nowMs: Long = System.currentTimeMillis()): Long? =
        nextEvent(readDays(context), nowMs) { it.off }

    // ─────────────────────────────── alarms ───────────────────────────────

    private fun broadcast(context: Context, action: String, requestCode: Int): PendingIntent =
        PendingIntent.getBroadcast(
            context,
            requestCode,
            Intent(context, ScreenSchedulerReceiver::class.java).apply { this.action = action },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

    /** What the system opens when the alarm is tapped in its own UI. */
    private fun showIntent(context: Context, requestCode: Int): PendingIntent =
        PendingIntent.getActivity(
            context,
            requestCode,
            Intent(context, MainActivity::class.java).apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                )
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

    /**
     * setAlarmClock (#307): exact, delivered in Doze, and needs no SCHEDULE_EXACT_ALARM.
     * An inexact alarm may slip by up to an hour, which is the fallback only.
     */
    private fun setAlarm(context: Context, timeMs: Long, operation: PendingIntent, show: PendingIntent) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        try {
            alarmManager.setAlarmClock(AlarmManager.AlarmClockInfo(timeMs, show), operation)
        } catch (e: Exception) {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, timeMs, operation)
        }
    }

    fun setWake(context: Context, timeMs: Long) {
        setAlarm(
            context, timeMs,
            broadcast(context, ScreenSchedulerReceiver.ACTION_SCREEN_WAKE, REQ_WAKE),
            showIntent(context, REQ_SHOW_WAKE)
        )
        Log.d(TAG, "Screen WAKE alarm set for ${describe(timeMs)}")
    }

    fun setSleep(context: Context, timeMs: Long) {
        setAlarm(
            context, timeMs,
            broadcast(context, ScreenSchedulerReceiver.ACTION_SCREEN_SLEEP, REQ_SLEEP),
            showIntent(context, REQ_SHOW_SLEEP)
        )
        Log.d(TAG, "Screen SLEEP alarm set for ${describe(timeMs)}")
    }

    fun cancelAll(context: Context) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        alarmManager.cancel(broadcast(context, ScreenSchedulerReceiver.ACTION_SCREEN_WAKE, REQ_WAKE))
        alarmManager.cancel(broadcast(context, ScreenSchedulerReceiver.ACTION_SCREEN_SLEEP, REQ_SLEEP))
    }

    /** Schedule the next wake from the mirrored schedule. Null when there is none. */
    fun scheduleNextWake(context: Context): Long? {
        val at = nextWakeMillis(context) ?: return null
        setWake(context, at)
        return at
    }

    /** Schedule the next sleep from the mirrored schedule. Null when there is none. */
    fun scheduleNextSleep(context: Context): Long? {
        val at = nextSleepMillis(context) ?: return null
        setSleep(context, at)
        return at
    }

    /**
     * Put both alarms back. AlarmManager forgets everything on a reboot and on a package
     * update, so this runs from BootReceiver, before React Native is up.
     */
    fun rescheduleFromStorage(context: Context) {
        try {
            if (!isEnabled(context)) return
            val wake = scheduleNextWake(context)
            val sleep = scheduleNextSleep(context)
            if (wake == null && sleep == null) {
                Log.d(TAG, "Scheduler enabled but no mirrored daily schedule yet; JS will schedule")
            }
        } catch (e: Exception) {
            Log.w(TAG, "Could not restore the scheduler alarms: ${e.message}")
        }
    }

    private fun describe(timeMs: Long): String {
        val c = Calendar.getInstance().apply { timeInMillis = timeMs }
        return String.format(
            java.util.Locale.US, "%04d-%02d-%02d %02d:%02d",
            c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH),
            c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE)
        )
    }
}
