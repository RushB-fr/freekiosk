package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class DynamicIconComponentsTest {
    private val calendars = configuredComponents("dynamic_calendar_components")
    private val clocks = configuredComponents("dynamic_clock_components")

    private fun configuredComponents(name: String): Array<String> {
        val document = DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(File("src/main/res/values/strings.xml"))
        val arrays = document.getElementsByTagName("string-array")
        val array = (0 until arrays.length).map { arrays.item(it) as Element }
            .first { it.getAttribute("name") == name }
        val items = array.getElementsByTagName("item")
        return Array(items.length) { items.item(it).textContent.trim() }
    }

    @Test
    fun lineageEtarUsesItsOwnPackageAndTheOriginalCalendarActivity() {
        assertEquals(
            "org.lineageos.etar/com.android.calendar.AllInOneActivity",
            DynamicIconComponents.forPackage("org.lineageos.etar", calendars),
        )
        assertNull(DynamicIconComponents.forPackage("org.lineageos.etar.other", calendars))
        assertNull(DynamicIconComponents.forPackage("org.lineageos.etar", clocks))
    }

    @Test
    fun onlyConfiguredCalendarPackagesAreSelected() {
        assertEquals(calendars[0], DynamicIconComponents.forPackage("com.android.calendar", calendars))
        assertEquals(calendars[1], DynamicIconComponents.forPackage("com.google.android.calendar", calendars))
        assertNull(DynamicIconComponents.forPackage("org.example.calendar", calendars))
        assertNull(DynamicIconComponents.forPackage("com.android.calendar.other", calendars))
    }

    @Test
    fun onlyConfiguredClockPackagesAreSelected() {
        assertEquals(clocks[0], DynamicIconComponents.forPackage("com.android.deskclock", clocks))
        assertEquals(clocks[1], DynamicIconComponents.forPackage("com.google.android.deskclock", clocks))
        assertNull(DynamicIconComponents.forPackage("org.example.clock", clocks))
        assertNull(DynamicIconComponents.forPackage("com.android.deskclock.other", clocks))
    }

    @Test
    fun calendarAndClockConfigurationAreIndependent() {
        assertNull(DynamicIconComponents.forPackage("com.android.calendar", clocks))
        assertNull(DynamicIconComponents.forPackage("com.android.deskclock", calendars))
    }

    @Test
    fun emptyOrIncompleteConfigurationDisablesDynamicIcons() {
        assertNull(DynamicIconComponents.forPackage("com.android.calendar", emptyArray()))
        assertNull(DynamicIconComponents.forPackage("com.android.calendar", arrayOf("com.android.calendar")))
        assertNull(DynamicIconComponents.forPackage("com.android.calendar", arrayOf("com.android.calendar/")))
    }
}
