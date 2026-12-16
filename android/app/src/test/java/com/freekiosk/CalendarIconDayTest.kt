package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Test

class CalendarIconDayTest {
    private val iconIds = IntArray(31) { 100 + it }

    @Test
    fun calendarDaysSelectZeroIndexedArtwork() {
        assertEquals(100, CalendarIconDay.resourceId(iconIds, 1))
        assertEquals(111, CalendarIconDay.resourceId(iconIds, 12))
        assertEquals(130, CalendarIconDay.resourceId(iconIds, 31))
    }

    @Test
    fun missingDaysUseTheStaticFallback() {
        assertEquals(0, CalendarIconDay.resourceId(intArrayOf(100), 2))
        assertEquals(0, CalendarIconDay.resourceId(intArrayOf(), 1))
        assertEquals(0, CalendarIconDay.resourceId(intArrayOf(0), 1))
        assertEquals(0, CalendarIconDay.resourceId(iconIds, 0))
        assertEquals(0, CalendarIconDay.resourceId(iconIds, 32))
    }

    @Test
    fun monthRolloverReturnsToFirstArtwork() {
        assertEquals(130, CalendarIconDay.resourceId(iconIds, 31))
        assertEquals(100, CalendarIconDay.resourceId(iconIds, 1))
    }

}
