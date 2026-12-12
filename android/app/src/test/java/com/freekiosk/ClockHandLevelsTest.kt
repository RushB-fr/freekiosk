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
}
