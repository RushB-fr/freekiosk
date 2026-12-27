package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The app in front, kept between two status reads. */
class ForegroundAppTest {
    private val tracker = ForegroundApp.Tracker()
    private val start = 1_800_000_000_000L
    private var asked: Pair<Long, Long>? = null

    private fun read(now: Long, resumed: String?): String? =
        tracker.update(now) { from, to ->
            asked = from to to
            resumed
        }

    @Test
    fun unknownUntilAnAppWasSeen() {
        assertNull(read(start, null))
        assertEquals(start - ForegroundApp.LOOKBACK_MS to start, asked)
    }

    @Test
    fun keepsTheAppWhileThereIsNoNewEvent() {
        assertEquals("com.android.chrome", read(start, "com.android.chrome"))
        assertEquals("com.android.chrome", read(start + 30_000, null))
        assertEquals(start - ForegroundApp.OVERLAP_MS to start + 30_000, asked)
        assertEquals("com.freekiosk", read(start + 60_000, "com.freekiosk"))
    }

    @Test
    fun neverLooksBackFurtherThanTheLimit() {
        read(start, "com.android.chrome")
        val muchLater = start + 3 * ForegroundApp.LOOKBACK_MS
        assertEquals("com.android.chrome", read(muchLater, null))
        assertEquals(muchLater - ForegroundApp.LOOKBACK_MS to muchLater, asked)
    }

    @Test
    fun looksBackAgainWhenTheClockWasSetBack() {
        read(start, "com.android.chrome")
        val earlier = start - 3_600_000
        assertEquals("com.freekiosk", read(earlier, "com.freekiosk"))
        assertEquals(earlier - ForegroundApp.LOOKBACK_MS to earlier, asked)
    }

    @Test
    fun forgetsTheAppAfterAReset() {
        read(start, "com.android.chrome")
        tracker.reset()
        assertNull(read(start + 30_000, null))
    }
}
