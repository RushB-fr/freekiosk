package com.freekiosk

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.Process
import android.util.Log

/**
 * The package of the app in front, for the REST and MQTT status.
 *
 * Read from the usage events, so it needs Android's Usage Access. It is the app whose activity
 * was resumed last: it stays the same while the screen is off, and an overlay or the
 * notification shade does not change it.
 */
object ForegroundApp {
    private const val TAG = "ForegroundApp"
    private val tracker = Tracker()

    /** Null without Usage Access, or when no app was seen yet. */
    @Synchronized // REST and MQTT build their status on different threads
    fun packageName(context: Context): String? {
        return try {
            // Without the access Android returns no events instead of an error, which would leave
            // the last known app standing after the access was taken away.
            if (!hasUsageAccess(context)) {
                tracker.reset()
                return null
            }
            val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                ?: return null
            tracker.update(System.currentTimeMillis()) { from, to -> lastResumed(usm, from, to) }
        } catch (e: Exception) {
            Log.w(TAG, "Cannot read the foreground app: ${e.message}")
            null
        }
    }

    private fun hasUsageAccess(context: Context): Boolean {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        @Suppress("DEPRECATION")
        val mode = appOps.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    @Suppress("DEPRECATION") // same value as ACTIVITY_RESUMED, which needs API 29
    private fun lastResumed(usm: UsageStatsManager, from: Long, to: Long): String? {
        val events = usm.queryEvents(from, to) ?: return null
        val event = UsageEvents.Event()
        var last: String? = null
        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            if (event.eventType == UsageEvents.Event.MOVE_TO_FOREGROUND) last = event.packageName
        }
        return last
    }

    /**
     * Keeps the last app between two reads: an app that has been in front for a while has no new
     * event. Only the first read looks back [LOOKBACK_MS], the next ones start at the previous one.
     */
    internal class Tracker {
        private var lastQueryMs = 0L
        private var lastPackage: String? = null

        fun update(now: Long, lastResumed: (from: Long, to: Long) -> String?): String? {
            val oldest = now - LOOKBACK_MS
            // A clock that was set back would otherwise ask for a time span in the future
            val from = if (lastQueryMs > now) oldest else maxOf(lastQueryMs - OVERLAP_MS, oldest)
            lastResumed(from, now)?.let { lastPackage = it }
            lastQueryMs = now
            return lastPackage
        }

        fun reset() {
            lastQueryMs = 0L
            lastPackage = null
        }
    }

    internal const val LOOKBACK_MS = 24 * 60 * 60 * 1000L
    internal const val OVERLAP_MS = 1_000L
}
