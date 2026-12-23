package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MultiAppHomeButtonTest {

    @Test
    fun enabledOnlyWithTheSettingOnInMultiAppMode() {
        assertTrue(MultiAppHomeButton.isEnabled("true", "external_app", "multi"))
        assertFalse(MultiAppHomeButton.isEnabled("false", "external_app", "multi"))
        assertFalse(MultiAppHomeButton.isEnabled(null, "external_app", "multi"))
        assertFalse(MultiAppHomeButton.isEnabled("true", "external_app", "single"))
        assertFalse(MultiAppHomeButton.isEnabled("true", "external_app", null))
        assertFalse(MultiAppHomeButton.isEnabled("true", "webview", "multi"))
    }

    @Test
    fun unknownCornerFallsBackToBottomLeft() {
        for (corner in MultiAppHomeButton.POSITIONS) {
            assertEquals(corner, MultiAppHomeButton.normalizePosition(corner))
        }
        assertEquals("bottom-left", MultiAppHomeButton.normalizePosition(null))
        assertEquals("bottom-left", MultiAppHomeButton.normalizePosition("center"))
    }

    @Test
    fun hiddenWhileFreeKioskIsInFrontOrWithoutOverlayPermission() {
        assertTrue(MultiAppHomeButton.shouldShow(enabled = true, canDrawOverlays = true, freeKioskInFront = false))
        assertFalse(MultiAppHomeButton.shouldShow(enabled = true, canDrawOverlays = true, freeKioskInFront = true))
        assertFalse(MultiAppHomeButton.shouldShow(enabled = true, canDrawOverlays = false, freeKioskInFront = false))
        assertFalse(MultiAppHomeButton.shouldShow(enabled = false, canDrawOverlays = true, freeKioskInFront = false))
    }
}
