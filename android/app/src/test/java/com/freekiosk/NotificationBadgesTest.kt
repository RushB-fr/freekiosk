package com.freekiosk

import android.app.Notification
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationBadgesTest {

    private fun entry(pkg: String, flags: Int = 0, number: Int = 0, canShowBadge: Boolean = true) =
        NotificationBadges.Entry(pkg, flags, number, canShowBadge)

    @Test
    fun oneMissedCallWithItsGroupSummaryCountsOnce() {
        // Seen on a Realme RMX3834 with the Google dialer: a summary plus the missed call itself
        val counts = NotificationBadges.count(
            listOf(
                entry("com.google.android.dialer", flags = Notification.FLAG_AUTO_CANCEL or Notification.FLAG_GROUP_SUMMARY),
                entry("com.google.android.dialer", flags = Notification.FLAG_AUTO_CANCEL),
            ),
        )
        assertEquals(mapOf("com.google.android.dialer" to 1), counts)
    }

    @Test
    fun numberIsUsedWhenSetOtherwiseOnePerNotification() {
        val counts = NotificationBadges.count(
            listOf(
                entry("com.viber.voip", number = 3),
                entry("com.google.android.apps.messaging"),
                entry("com.google.android.apps.messaging"),
            ),
        )
        assertEquals(3, counts["com.viber.voip"])
        assertEquals(2, counts["com.google.android.apps.messaging"])
    }

    @Test
    fun ongoingForegroundAndBadgelessChannelsAreSkipped() {
        val counts = NotificationBadges.count(
            listOf(
                entry("android", flags = Notification.FLAG_ONGOING_EVENT),
                entry("com.freekiosk", flags = Notification.FLAG_ONGOING_EVENT or Notification.FLAG_FOREGROUND_SERVICE),
                entry("com.example.news", canShowBadge = false),
            ),
        )
        assertTrue(counts.isEmpty())
    }

    @Test
    fun telecomMissedCallGoesToTheDefaultDialer() {
        val counts = NotificationBadges.count(
            listOf(entry(NotificationBadges.TELECOM_PACKAGE)),
            defaultDialerPackage = "com.samsung.android.dialer",
        )
        assertEquals(mapOf("com.samsung.android.dialer" to 1), counts)
    }

    @Test
    fun telecomKeepsItsOwnNameWithoutADefaultDialer() {
        val counts = NotificationBadges.count(listOf(entry(NotificationBadges.TELECOM_PACKAGE)))
        assertEquals(mapOf(NotificationBadges.TELECOM_PACKAGE to 1), counts)
    }
}
