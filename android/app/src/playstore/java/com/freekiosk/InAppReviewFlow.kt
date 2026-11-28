package com.freekiosk

import android.app.Activity
import com.google.android.play.core.review.ReviewManagerFactory

/**
 * The Play Store build's half of the in-app review: Google's Play In-App Review library. Compiled
 * only with `-Pplaystore` (see the `sourceSets` block of app/build.gradle); the other builds get
 * the stub in src/nostore.
 */
object InAppReviewFlow {
    /** [done] gets null once the flow has finished, or the reason it could not run. */
    fun launch(activity: Activity, done: (Throwable?) -> Unit) {
        val manager = ReviewManagerFactory.create(activity)
        manager.requestReviewFlow().addOnCompleteListener { request ->
            if (!request.isSuccessful) {
                done(request.exception ?: IllegalStateException("requestReviewFlow failed"))
                return@addOnCompleteListener
            }
            manager.launchReviewFlow(activity, request.result).addOnCompleteListener { launch ->
                // Google tells nothing about what the person did, only that the flow is over.
                done(launch.exception)
            }
        }
    }
}
