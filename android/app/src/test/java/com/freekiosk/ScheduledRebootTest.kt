package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

/** #312: the pure part of ScheduledReboot, the same rules as src/types/scheduledReboot.ts. */
class ScheduledRebootTest {
    private val paris = TimeZone.getTimeZone("Europe/Paris")

    /** Local time in Paris. 2026-12-23 is a Wednesday. */
    private fun at(day: Int, hour: Int, minute: Int, month: Int = Calendar.DECEMBER, year: Int = 2026): Long =
        Calendar.getInstance(paris).apply {
            clear()
            set(year, month, day, hour, minute, 0)
        }.timeInMillis

    private val everyDay = ScheduledReboot.ALL_DAYS

    @Test
    fun parsesTimes() {
        assertEquals(3 to 0, ScheduledReboot.parseTime("03:00"))
        assertEquals(3 to 5, ScheduledReboot.parseTime("3:05"))
        assertNull(ScheduledReboot.parseTime("24:00"))
        assertNull(ScheduledReboot.parseTime("\"03:00\""))
        assertNull(ScheduledReboot.parseTime(null))
    }

    @Test
    fun parsesDaysFromJsonOrCommaList() {
        assertEquals(setOf(1, 2, 3), ScheduledReboot.parseDays("[1,2,3]"))
        assertEquals(setOf(1, 2, 3), ScheduledReboot.parseDays("1, 2,3"))
        assertEquals(setOf(1, 6), ScheduledReboot.parseDays("1,7,-1,x,6"))
        assertEquals(everyDay, ScheduledReboot.parseDays(null))
        assertEquals(everyDay, ScheduledReboot.parseDays("[]"))
    }

    @Test
    fun nextOccurrenceIsStrictlyAfterNow() {
        assertEquals(at(23, 3, 0), ScheduledReboot.nextOccurrence(at(23, 1, 0), 3, 0, everyDay, paris))
        assertEquals(at(24, 3, 0), ScheduledReboot.nextOccurrence(at(23, 3, 0), 3, 0, everyDay, paris))
    }

    @Test
    fun nextOccurrenceSkipsUnselectedDays() {
        val weekdays = setOf(1, 2, 3, 4, 5)
        assertEquals(at(28, 3, 0), ScheduledReboot.nextOccurrence(at(25, 4, 0), 3, 0, weekdays, paris))
        assertEquals(at(30, 3, 0), ScheduledReboot.nextOccurrence(at(23, 4, 0), 3, 0, setOf(3), paris))
        assertNull(ScheduledReboot.nextOccurrence(at(23, 4, 0), 3, 0, emptySet(), paris))
    }

    @Test
    fun nextOccurrenceKeepsLocalTimeAcrossDst() {
        // Paris leaves summer time on 2026-10-25: 03:00 local stays 03:00 local
        val before = at(24, 4, 0, Calendar.OCTOBER)
        assertEquals(at(25, 3, 0, Calendar.OCTOBER), ScheduledReboot.nextOccurrence(before, 3, 0, everyDay, paris))
    }

    @Test
    fun rebootsOnlyWhenEveryGuardAllows() {
        val slot = at(23, 3, 0)
        val longUp = 3 * 3_600_000L
        fun decide(
            enabled: Boolean = true, owner: Boolean = true, now: Long = slot + 1_000,
            uptime: Long = longUp, last: Long = -1L
        ) = ScheduledReboot.decide(enabled, owner, now, slot, uptime, last)

        assertEquals(ScheduledReboot.Decision.REBOOT, decide())
        assertEquals(ScheduledReboot.Decision.DISABLED, decide(enabled = false))
        assertEquals(ScheduledReboot.Decision.NOT_DEVICE_OWNER, decide(owner = false))
        assertEquals(ScheduledReboot.Decision.UPTIME_TOO_SHORT, decide(uptime = 9 * 60_000L))
        assertEquals(ScheduledReboot.Decision.SLOT_ALREADY_DONE, decide(last = slot))
        assertEquals(ScheduledReboot.Decision.TOO_LATE, decide(now = slot + 3 * 3_600_000L))
        // An inexact alarm up to an hour late still reboots
        assertEquals(ScheduledReboot.Decision.REBOOT, decide(now = slot + 3_600_000L))
    }
}
