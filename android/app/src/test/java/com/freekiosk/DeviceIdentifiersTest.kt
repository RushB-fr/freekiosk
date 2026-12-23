package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** #442: what counts as a real serial number or IMEI. */
class DeviceIdentifiersTest {
    @Test
    fun keepsRealValuesTrimmed() {
        assertEquals("R52N1234567", DeviceIdentifiers.clean("R52N1234567"))
        assertEquals("356938035643809", DeviceIdentifiers.clean(" 356938035643809\n"))
    }

    @Test
    fun dropsWhatIsNotAnIdentifier() {
        assertNull(DeviceIdentifiers.clean(null))
        assertNull(DeviceIdentifiers.clean(""))
        assertNull(DeviceIdentifiers.clean("   "))
        // Build.UNKNOWN: what Build.SERIAL holds on Android 10+ and on devices that do not set it
        assertNull(DeviceIdentifiers.clean("unknown"))
        assertNull(DeviceIdentifiers.clean("UNKNOWN"))
    }
}
