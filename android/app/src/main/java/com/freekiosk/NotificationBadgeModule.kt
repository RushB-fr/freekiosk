package com.freekiosk

import android.content.ComponentName
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.service.notification.NotificationListenerService
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * #428: gives JS the notification counts kept by [NotificationBadges] and the state of the
 * notification access, and emits [EVENT] when the counts change.
 *
 * Observes the counts only while JS has a listener (NativeEventEmitter calls addListener/removeListeners).
 */
class NotificationBadgeModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        const val EVENT = "freekioskNotificationBadgesChanged"
    }

    private var listenerCount = 0
    private val observer: (Map<String, Int>) -> Unit = { emit(it) }

    override fun getName(): String = "NotificationBadgeModule"

    @ReactMethod
    fun addListener(eventName: String) {
        listenerCount += 1
        if (listenerCount == 1) NotificationBadges.addObserver(observer)
    }

    @ReactMethod
    fun removeListeners(count: Double) {
        listenerCount = maxOf(0, listenerCount - count.toInt())
        if (listenerCount == 0) NotificationBadges.removeObserver(observer)
    }

    override fun invalidate() {
        NotificationBadges.removeObserver(observer)
        super.invalidate()
    }

    private fun listenerComponent() = ComponentName(reactContext, NotificationBadgeListener::class.java)

    private fun isAccessGranted(): Boolean = try {
        NotificationManagerCompat.getEnabledListenerPackages(reactContext).contains(reactContext.packageName)
    } catch (_: Exception) {
        false
    }

    /** Current counts: { [packageName]: count }. */
    @ReactMethod
    fun getCounts(promise: Promise) {
        promise.resolve(toWritableMap(NotificationBadges.counts))
    }

    /** { granted: notification access given to FreeKiosk, connected: listener bound right now }. */
    @ReactMethod
    fun getStatus(promise: Promise) {
        val granted = isAccessGranted()
        val status = Arguments.createMap().apply {
            putBoolean("granted", granted)
            putBoolean("connected", granted && NotificationBadges.connected)
        }
        promise.resolve(status)
    }

    /** Asks the system to bind the listener again, e.g. after access was granted while the app ran. */
    @ReactMethod
    fun requestRebind(promise: Promise) {
        try {
            if (isAccessGranted() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                NotificationListenerService.requestRebind(listenerComponent())
            }
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("REBIND_FAILED", e.message, e)
        }
    }

    /** Opens the notification access screen, on FreeKiosk's own entry where the system has one (Android 11+). */
    @ReactMethod
    fun openAccessSettings(promise: Promise) {
        val intents = mutableListOf<Intent>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            intents.add(
                Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                    Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                    listenerComponent().flattenToString(),
                ),
            )
        }
        intents.add(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        for (intent in intents) {
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                reactContext.startActivity(intent)
                promise.resolve(true)
                return
            } catch (_: Exception) {
                // Some builds lack the detail screen: try the list
            }
        }
        promise.resolve(false)
    }

    private fun toWritableMap(counts: Map<String, Int>): WritableMap {
        val map = Arguments.createMap()
        for ((pkg, count) in counts) map.putInt(pkg, count)
        return map
    }

    private fun emit(counts: Map<String, Int>) {
        if (!reactContext.hasActiveReactInstance()) return
        try {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(EVENT, toWritableMap(counts))
        } catch (_: Exception) {
        }
    }
}
