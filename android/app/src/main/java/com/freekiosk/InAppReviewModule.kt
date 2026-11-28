package com.freekiosk

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Google Play's in-app review dialog, for the Play Store build only (`-Pplaystore`). The other
 * builds do not carry the Play library: [InAppReviewFlow] is a stub there, and `PLAY_STORE_BUILD`
 * is false so the JavaScript side never offers the prompt.
 */
class InAppReviewModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    companion object {
        private const val PLAY_STORE_PACKAGE = "com.android.vending"

        /** The flow always ends with a result; this only guards a restore that would never come. */
        private const val WHITELIST_TIMEOUT_MS = 60_000L
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var originalLockTaskPackages: Array<String>? = null
    private var restoreRunnable: Runnable? = null

    override fun getName(): String = "InAppReviewModule"

    override fun getConstants(): MutableMap<String, Any> =
        mutableMapOf("PLAY_STORE_BUILD" to BuildConfig.PLAY_STORE_BUILD)

    /**
     * Runs Google's flow. It resolves once the flow has finished and says nothing about whether the
     * dialog was shown or a review left: Google does not tell. It rejects only when the flow could
     * not start (no Play Store, no activity), and the JavaScript side then stays silent.
     */
    @ReactMethod
    fun requestReview(promise: Promise) {
        val activity = reactApplicationContext.currentActivity
        if (!BuildConfig.PLAY_STORE_BUILD || activity == null) {
            promise.reject("E_REVIEW_UNAVAILABLE", "The in-app review is not available here")
            return
        }
        allowPlayStoreInLockTask()
        InAppReviewFlow.launch(activity) { error ->
            restoreLockTaskPackages()
            if (error == null) promise.resolve(null)
            else promise.reject("E_REVIEW_FAILED", error.message ?: "The review flow failed", error)
        }
    }

    /**
     * The review dialog is drawn by an activity of the Play Store app, and lock task blocks any
     * activity outside its whitelist, so on a pinned kiosk the dialog would silently never appear.
     * Same approach as the battery-optimization dialog of KioskModule: whitelist the package for
     * the length of the flow, then put the list back. If the process dies in between, the next
     * startLockTask() rebuilds the whitelist from scratch.
     */
    private fun allowPlayStoreInLockTask() {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val admin = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) return

            // Android 7 cannot read the whitelist back: leave it as the lock task start built it.
            val current = LockTaskCompat.readPackages(dpm, admin) ?: return
            if (originalLockTaskPackages == null) originalLockTaskPackages = current
            if (!current.contains(PLAY_STORE_PACKAGE)) {
                dpm.setLockTaskPackages(admin, (current.toList() + PLAY_STORE_PACKAGE).distinct().toTypedArray())
            }
            restoreRunnable?.let { mainHandler.removeCallbacks(it) }
            val timeout = Runnable { restoreLockTaskPackages() }
            restoreRunnable = timeout
            mainHandler.postDelayed(timeout, WHITELIST_TIMEOUT_MS)
        } catch (e: Exception) {
            android.util.Log.w("InAppReview", "Could not update the lock task whitelist: ${e.message}")
        }
    }

    private fun restoreLockTaskPackages() {
        restoreRunnable?.let { mainHandler.removeCallbacks(it) }
        restoreRunnable = null
        val original = originalLockTaskPackages ?: return
        originalLockTaskPackages = null
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val admin = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                dpm.setLockTaskPackages(admin, original)
            }
        } catch (e: Exception) {
            android.util.Log.w("InAppReview", "Could not restore the lock task whitelist: ${e.message}")
        }
    }
}
