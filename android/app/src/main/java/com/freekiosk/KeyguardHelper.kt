package com.freekiosk

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.os.Build

/**
 * Dismisses a lock screen that has no PIN, pattern or password.
 *
 * Such a lock screen only asks for a swipe, and on some devices (Amazon Fire tablets, where it
 * cannot be turned off in Settings) it stays in front of FreeKiosk after a boot until someone
 * swipes it away. A secure lock screen is left alone: dismissing it would ask for the credential.
 */
object KeyguardHelper {
    /**
     * #444: FreeKiosk is allowed to draw over the lock screen, which is what lets it wake the
     * screen after a lockNow(). With "System screen-lock compatibility" on and a PIN, pattern or
     * password set, the lock screen must come first: showing the kiosk over it skips the credential.
     */
    fun allowShowWhenLocked(context: Context): Boolean =
        !(BootReceiver.readScreenLockCompatFlag(context) && BootReceiver.isDeviceSecure(context))

    /** Sets the show-over-lock-screen and turn-screen-on flags (Android 8.1+), see [allowShowWhenLocked]. */
    fun applyShowWhenLocked(activity: Activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) return
        activity.setShowWhenLocked(allowShowWhenLocked(activity))
        activity.setTurnScreenOn(true)
    }

    fun dismissIfInsecure(activity: Activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        try {
            val km = activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
            if (km.isKeyguardLocked && !km.isDeviceSecure) {
                DebugLog.d("KeyguardHelper", "Dismissing the insecure lock screen")
                km.requestDismissKeyguard(activity, null)
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("KeyguardHelper", "Could not dismiss the lock screen: ${e.message}")
        }
    }
}
