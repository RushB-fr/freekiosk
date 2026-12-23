package com.freekiosk

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** #149: the pure part of IntentUriLauncher (Intent.parseUri itself needs a device). */
class IntentUriLauncherTest {
    @Test
    fun recognisesIntentUris() {
        assertTrue(IntentUriLauncher.isIntentUri("intent://cam:554/s#Intent;scheme=rtsp;end"))
        assertTrue(IntentUriLauncher.isIntentUri("  INTENT:#Intent;package=com.example;end"))
        assertFalse(IntentUriLauncher.isIntentUri("https://example.com"))
        assertFalse(IntentUriLauncher.isIntentUri("myintent://x"))
        assertFalse(IntentUriLauncher.isIntentUri(null))
    }

    @Test
    fun keepsOnlyAnHttpFallback() {
        assertEquals("https://example.com/app", IntentUriLauncher.safeFallbackUrl(" https://example.com/app "))
        assertEquals("http://example.com", IntentUriLauncher.safeFallbackUrl("HTTP://example.com".lowercase()))
        assertNull(IntentUriLauncher.safeFallbackUrl("javascript:alert(1)"))
        assertNull(IntentUriLauncher.safeFallbackUrl("file:///sdcard/x.html"))
        assertNull(IntentUriLauncher.safeFallbackUrl(null))
    }

    @Test
    fun dropsEveryUriGrantAndStartsANewTask() {
        val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        val flags = IntentUriLauncher.sanitizeFlags(grants or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        assertEquals(0, flags and grants)
        assertEquals(Intent.FLAG_ACTIVITY_CLEAR_TOP, flags and Intent.FLAG_ACTIVITY_CLEAR_TOP)
        assertEquals(Intent.FLAG_ACTIVITY_NEW_TASK, flags and Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
