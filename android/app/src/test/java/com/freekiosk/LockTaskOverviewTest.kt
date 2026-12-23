package com.freekiosk

import android.app.admin.DevicePolicyManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockTaskOverviewTest {

    @Test
    fun allowedOnlyWithTheSettingOnInMultiAppMode() {
        assertTrue(LockTaskOverview.isAllowed("true", "external_app", "multi"))
        assertFalse(LockTaskOverview.isAllowed("false", "external_app", "multi"))
        assertFalse(LockTaskOverview.isAllowed(null, "external_app", "multi"))
        assertFalse(LockTaskOverview.isAllowed("true", "external_app", "single"))
        assertFalse(LockTaskOverview.isAllowed("true", "external_app", null))
        assertFalse(LockTaskOverview.isAllowed("true", "webview", "multi"))
        assertFalse(LockTaskOverview.isAllowed("true", null, "multi"))
    }

    @Test
    fun overviewAlwaysComesWithHome() {
        val base = DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS
        val features = LockTaskOverview.applyTo(base, true)
        assertEquals(
            base or DevicePolicyManager.LOCK_TASK_FEATURE_HOME or DevicePolicyManager.LOCK_TASK_FEATURE_OVERVIEW,
            features,
        )
    }

    @Test
    fun featuresUntouchedWhenNotAllowed() {
        val base = DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS or DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD
        assertEquals(base, LockTaskOverview.applyTo(base, false))
    }
}
