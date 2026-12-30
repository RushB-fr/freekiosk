package com.freekiosk

import android.app.Notification
import java.util.concurrent.CopyOnWriteArraySet

/**
 * #428: notification count badges on the tiles of the Multi-App home grid.
 *
 * Android has no public API to read another app's badge count: launchers (Launcher3, One UI,
 * Nova) all derive it from the active notifications seen by a NotificationListenerService.
 * [NotificationBadgeListener] does the same and keeps the result here; NotificationBadgeModule
 * passes it to JS, which draws the badge on the tile.
 *
 * Only the package name, the flags, Notification.number and the channel's showBadge are read.
 * No title, text or other content leaves the listener.
 *
 * Works in lock task with the notification shade disabled: apps still post their notifications,
 * lock task only hides the shade.
 */
object NotificationBadges {
    /** AsyncStorage key of the opt-in setting ("true" when on). Also the ADB key notification_badges_enabled. */
    const val STORAGE_KEY = "@kiosk_notification_badges_enabled"

    /**
     * On some AOSP-based builds the missed-call notification is posted by Telecom itself, not by
     * the dialer app. Its count is put on the default dialer's tile so it lands on the Phone tile.
     */
    const val TELECOM_PACKAGE = "com.android.server.telecom"

    /**
     * Not counted, like Launcher3: group summaries (they repeat their children, so one missed call
     * would count twice - seen on the Google dialer: GroupSummary_MissedCall + MissedCall_<time>),
     * ongoing notifications (calls in progress, music, USB) and foreground services (FreeKiosk's own).
     */
    private const val SKIPPED_FLAGS =
        Notification.FLAG_GROUP_SUMMARY or Notification.FLAG_ONGOING_EVENT or Notification.FLAG_FOREGROUND_SERVICE

    /** What the counting needs from one active notification. */
    data class Entry(
        val packageName: String,
        val flags: Int,
        /** Notification.number: 0 when the app does not set it. */
        val number: Int,
        /** NotificationListenerService.Ranking.canShowBadge(): false when the channel turned badges off. */
        val canShowBadge: Boolean,
    )

    /**
     * Badge count per package. A notification counts for its `number` when the app sets one
     * (messaging apps often post one notification for several messages), otherwise for 1.
     * Packages with nothing to show are absent from the map.
     */
    fun count(entries: List<Entry>, defaultDialerPackage: String? = null): Map<String, Int> {
        val counts = HashMap<String, Int>()
        for (entry in entries) {
            if (entry.flags and SKIPPED_FLAGS != 0) continue
            if (!entry.canShowBadge) continue
            val pkg =
                if (entry.packageName == TELECOM_PACKAGE && !defaultDialerPackage.isNullOrEmpty()) {
                    defaultDialerPackage
                } else {
                    entry.packageName
                }
            val amount = if (entry.number > 0) entry.number else 1
            counts[pkg] = (counts[pkg] ?: 0) + amount
        }
        return counts
    }

    /** Last counts published by the listener. Empty while notification access is not granted. */
    @Volatile
    var counts: Map<String, Int> = emptyMap()
        private set

    /** True while the system has the listener bound (notification access granted and connected). */
    @Volatile
    var connected: Boolean = false

    private val observers = CopyOnWriteArraySet<(Map<String, Int>) -> Unit>()

    fun addObserver(observer: (Map<String, Int>) -> Unit) {
        observers.add(observer)
    }

    fun removeObserver(observer: (Map<String, Int>) -> Unit) {
        observers.remove(observer)
    }

    /** Stores the new counts and tells the observers, only when they changed. */
    fun publish(newCounts: Map<String, Int>) {
        if (newCounts == counts) return
        counts = newCounts
        for (observer in observers) {
            try {
                observer(newCounts)
            } catch (e: Exception) {
                DebugLog.d("NotificationBadges", "Observer failed: ${e.message}")
            }
        }
    }
}
