package com.freekiosk

import android.content.Context
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.telecom.TelecomManager

/**
 * #428: recounts the active notifications per package each time one is posted or removed and
 * publishes the result to [NotificationBadges].
 *
 * The system binds it only once notification access is granted to FreeKiosk, by the user in
 * Settings > Notification access or over ADB:
 *   adb shell cmd notification allow_listener com.freekiosk/com.freekiosk.NotificationBadgeListener
 * On Android 13+ a sideloaded app may first need "Allow restricted settings" (App info, or
 * adb shell appops set com.freekiosk ACCESS_RESTRICTED_SETTINGS allow).
 */
class NotificationBadgeListener : NotificationListenerService() {

    override fun onListenerConnected() {
        super.onListenerConnected()
        NotificationBadges.connected = true
        recount()
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        NotificationBadges.connected = false
        NotificationBadges.publish(emptyMap())
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        recount()
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        recount()
    }

    /** A channel's showBadge can change without a new notification. */
    override fun onNotificationRankingUpdate(rankingMap: RankingMap?) {
        recount()
    }

    private fun recount() {
        val active = try {
            activeNotifications
        } catch (e: Exception) {
            // SecurityException when called while the listener is not (or no longer) bound
            DebugLog.d(TAG, "activeNotifications unavailable: ${e.message}")
            null
        } ?: return

        val rankingMap = try { currentRanking } catch (_: Exception) { null }
        val entries = active.mapNotNull { sbn ->
            val notification = sbn.notification ?: return@mapNotNull null
            NotificationBadges.Entry(
                packageName = sbn.packageName,
                flags = notification.flags,
                number = notification.number,
                canShowBadge = canShowBadge(rankingMap, sbn.key),
            )
        }
        NotificationBadges.publish(NotificationBadges.count(entries, defaultDialerPackage()))
    }

    private fun canShowBadge(rankingMap: RankingMap?, key: String): Boolean {
        if (rankingMap == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val ranking = Ranking()
        return if (rankingMap.getRanking(key, ranking)) ranking.canShowBadge() else true
    }

    private fun defaultDialerPackage(): String? = try {
        (getSystemService(Context.TELECOM_SERVICE) as? TelecomManager)?.defaultDialerPackage
    } catch (_: Exception) {
        null
    }

    companion object {
        private const val TAG = "NotificationBadgeListener"
    }
}
