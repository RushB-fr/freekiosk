package com.freekiosk

import android.app.ActivityOptions
import android.app.AlarmManager
import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.system.exitProcess

/**
 * Last line of defence against a crash leaving an unattended kiosk dead.
 *
 * An uncaught exception anywhere (a native module, or a fatal JS error that React Native
 * rethrows on the JS thread) used to end in the system "FreeKiosk has stopped" dialog,
 * which nobody is there to dismiss. Now the crash is written to a local file, and on a
 * device that is meant to run unattended a clean restart is scheduled through
 * AlarmManager before the process is killed. KioskWatchdogService (START_STICKY) is the
 * second path back in when Lock Mode is on.
 *
 * A device that is not unattended keeps the platform behaviour: the previous handler
 * runs, so the user sees the normal crash dialog.
 *
 * Logs: <files>/crash_logs/crash-YYYYMMDD-HHmmss.txt, newest [MAX_LOGS] kept. On a debug
 * build: adb shell run-as com.freekiosk ls files/crash_logs. A release build is not
 * debuggable, so there the same stack trace is read from `adb logcat -s CrashGuard`.
 */
object CrashGuard {
    private const val TAG = "CrashGuard"
    private const val PREFS = "FreeKioskCrashGuard"
    private const val KEY_RECENT = "recent_crashes"
    private const val LOG_DIR = "crash_logs"
    private const val MAX_LOGS = 10

    private const val RESTART_DELAY_MS = 3_000L
    /** Three crashes inside this window means the restart itself is what crashes. */
    private const val LOOP_WINDOW_MS = 2 * 60_000L
    private const val LOOP_THRESHOLD = 3
    /** Back off instead of giving up: a kiosk that stays dead is the worse outcome. */
    private const val LOOP_RESTART_DELAY_MS = 5 * 60_000L

    fun install(app: Application) {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            var restartScheduled = false
            try {
                Log.e(TAG, "Uncaught exception on ${thread.name}", throwable)
                writeLog(app, thread, throwable)
                if (shouldRunUnattended(app)) {
                    val looping = recordCrashAndCheckLoop(app)
                    scheduleRestart(app, if (looping) LOOP_RESTART_DELAY_MS else RESTART_DELAY_MS)
                    restartScheduled = true
                }
            } catch (_: Throwable) {
                // Nothing in here may throw: we are already handling a crash.
            }

            if (restartScheduled || previous == null) {
                android.os.Process.killProcess(android.os.Process.myPid())
                exitProcess(10)
            } else {
                previous.uncaughtException(thread, throwable)
            }
        }
    }

    private fun writeLog(context: Context, thread: Thread, throwable: Throwable) {
        val dir = File(context.filesDir, LOG_DIR)
        if (!dir.exists() && !dir.mkdirs()) return
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        val trace = StringWriter().also { throwable.printStackTrace(PrintWriter(it)) }.toString()
        File(dir, "crash-$stamp.txt").writeText(
            "time: $stamp\n" +
                "thread: ${thread.name}\n" +
                "version: ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})\n" +
                "android: ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})\n" +
                "device: ${Build.MANUFACTURER} ${Build.MODEL}\n" +
                "uptime_ms: ${SystemClock.elapsedRealtime()}\n\n" +
                trace
        )
        dir.listFiles { f -> f.name.startsWith("crash-") }
            ?.sortedByDescending { it.name }
            ?.drop(MAX_LOGS)
            ?.forEach { it.delete() }
    }

    /** Remember this crash; true when it is the [LOOP_THRESHOLD]th inside the window. */
    private fun recordCrashAndCheckLoop(context: Context): Boolean {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val recent = (prefs.getString(KEY_RECENT, "") ?: "")
            .split(',')
            .mapNotNull { it.toLongOrNull() }
            .filter { now - it < LOOP_WINDOW_MS } + now
        // commit(): the process is about to die, apply() may never reach the disk.
        prefs.edit().putString(KEY_RECENT, recent.joinToString(",")).commit()
        return recent.size >= LOOP_THRESHOLD
    }

    private fun scheduleRestart(context: Context, delayMs: Long) {
        val intent = Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            putExtra("from_crash_restart", true)
        }
        // From Android 14 the creator of a PendingIntent has to opt in to let it start an
        // activity from the background, and this process is gone when the alarm fires.
        val options = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ActivityOptions.makeBasic().setPendingIntentCreatorBackgroundActivityStartMode(
                ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
            ).toBundle()
        } else null
        val pending = PendingIntent.getActivity(
            context, 4242, intent,
            PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            options
        )
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        alarmManager.setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            SystemClock.elapsedRealtime() + delayMs,
            pending
        )
        Log.w(TAG, "Restart scheduled in ${delayMs}ms")
    }

    /** Lock Mode on, or the screen scheduler running: nobody is there to reopen the app. */
    private fun shouldRunUnattended(context: Context): Boolean =
        ScreenScheduleAlarms.isEnabled(context) ||
            readFlag(context, "@kiosk_enabled") ||
            readFlag(context, "@kiosk_screen_scheduler_enabled")

    private fun readFlag(context: Context, key: String): Boolean {
        return try {
            val db = SQLiteDatabase.openDatabase(
                context.getDatabasePath("RKStorage").absolutePath, null, SQLiteDatabase.OPEN_READONLY
            )
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?", arrayOf(key)
            )
            val enabled = cursor.moveToFirst() && cursor.getString(0) == "true"
            cursor.close()
            db.close()
            enabled
        } catch (_: Exception) {
            false
        }
    }
}
