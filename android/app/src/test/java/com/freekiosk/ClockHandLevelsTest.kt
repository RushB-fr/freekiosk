package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Test

class ClockHandLevelsTest {
    @Test
    fun midnightAndNoonUseTheSameLevels() {
        assertEquals(0, ClockHandLevels.hour(0, 0, 0))
        assertEquals(0, ClockHandLevels.minute(0, 0, 0))
        assertEquals(0, ClockHandLevels.second(0, 0))
    }

    @Test
    fun handsIncludeTheProgressWithinTheHour() {
        assertEquals(635, ClockHandLevels.hour(10, 35, 0))
        assertEquals(635, ClockHandLevels.minute(10, 35, 0))
        assertEquals(420, ClockHandLevels.second(42, 0))
    }

    @Test
    fun artworkDefaultTimeIsSubtractedWithWraparound() {
        assertEquals(185, ClockHandLevels.hour(1, 5, 10))
        assertEquals(90, ClockHandLevels.minute(1, 5, 35))
        assertEquals(520, ClockHandLevels.second(2, 10))
    }

    @Test
    fun lastTickStaysWithinDrawableLevelRanges() {
        assertEquals(719, ClockHandLevels.hour(11, 59, 0))
        assertEquals(719, ClockHandLevels.minute(11, 59, 0))
        assertEquals(590, ClockHandLevels.second(59, 0))
    }

    @Test
    fun secondHandUpdatesAtTheNextWallClockSecond() {
        assertEquals(1_000L, ClockIconTiming.nextUpdateDelayMillis(12_000L, true))
        assertEquals(655L, ClockIconTiming.nextUpdateDelayMillis(12_345L, true))
        assertEquals(1L, ClockIconTiming.nextUpdateDelayMillis(12_999L, true))
    }

    @Test
    fun clocksWithoutASecondHandWaitForTheNextMinute() {
        assertEquals(60_000L, ClockIconTiming.nextUpdateDelayMillis(120_000L, false))
        assertEquals(47_655L, ClockIconTiming.nextUpdateDelayMillis(132_345L, false))
        assertEquals(1L, ClockIconTiming.nextUpdateDelayMillis(179_999L, false))
    }

    @Test
    fun lateCallbacksRealignInsteadOfAccumulatingDrift() {
        assertEquals(983L, ClockIconTiming.nextUpdateDelayMillis(13_017L, true))
        assertEquals(59_983L, ClockIconTiming.nextUpdateDelayMillis(180_017L, false))
    }

    @Test
    fun clockAdjustmentsRecalculateTheNextBoundary() {
        assertEquals(550L, ClockIconTiming.nextUpdateDelayMillis(3_612_450L, true))
        assertEquals(550L, ClockIconTiming.nextUpdateDelayMillis(12_450L, true))
        assertEquals(47_550L, ClockIconTiming.nextUpdateDelayMillis(3_612_450L, false))
        assertEquals(47_550L, ClockIconTiming.nextUpdateDelayMillis(12_450L, false))
        assertEquals(1L, ClockIconTiming.nextUpdateDelayMillis(-1L, true))
        assertEquals(1L, ClockIconTiming.nextUpdateDelayMillis(-1L, false))
    }
}
