package com.freekiosk

import android.app.Activity

/** What every build but the Play Store one carries instead of the Play library: it never runs. */
object InAppReviewFlow {
    fun launch(@Suppress("UNUSED_PARAMETER") activity: Activity, done: (Throwable?) -> Unit) {
        done(UnsupportedOperationException("The in-app review exists only in the Play Store build"))
    }
}
