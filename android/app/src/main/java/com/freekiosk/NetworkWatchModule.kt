package com.freekiosk

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Tells JS when the app's default network changes, so a page stuck on a load error can be
 * retried at once instead of at the next timed retry.
 *
 * Reported on 2.1.0 with an always-on VPN (Tailscale): at boot the page failed with
 * net::ERR_NETWORK_ACCESS_DENIED and kept failing after the VPN came up, until a new WebView was
 * built. The VPN coming up is a new default network for the app, delivered here as onAvailable.
 *
 * Listens only while JS has a listener (NativeEventEmitter calls addListener/removeListeners).
 */
class NetworkWatchModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        const val EVENT = "freekioskDefaultNetworkChanged"
    }

    private var listenerCount = 0
    private var callback: ConnectivityManager.NetworkCallback? = null

    override fun getName(): String = "NetworkWatchModule"

    @ReactMethod
    fun addListener(eventName: String) {
        listenerCount += 1
        if (listenerCount == 1) start()
    }

    @ReactMethod
    fun removeListeners(count: Double) {
        listenerCount = maxOf(0, listenerCount - count.toInt())
        if (listenerCount == 0) stop()
    }

    override fun invalidate() {
        stop()
        super.invalidate()
    }

    private fun connectivityManager(): ConnectivityManager? =
        reactContext.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

    private fun start() {
        if (callback != null) return
        val cm = connectivityManager() ?: return
        val cb = object : ConnectivityManager.NetworkCallback() {
            // Capabilities change often (signal strength, bandwidth): only a change of VPN or
            // validation state is worth an event, plus every new default network.
            private var lastState: String? = null

            override fun onAvailable(network: Network) {
                lastState = null
                send(network, cm.getNetworkCapabilities(network), "available")
            }

            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                send(network, caps, "capabilities")
            }

            private fun send(network: Network, caps: NetworkCapabilities?, reason: String) {
                val vpn = caps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
                val validated = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
                val state = "$network/$vpn/$validated"
                if (state == lastState) return
                lastState = state
                emit(reason, vpn, validated)
            }
        }
        try {
            cm.registerDefaultNetworkCallback(cb)
            callback = cb
        } catch (e: Exception) {
            android.util.Log.w("NetworkWatchModule", "registerDefaultNetworkCallback failed: ${e.message}")
        }
    }

    private fun stop() {
        val cb = callback ?: return
        callback = null
        try { connectivityManager()?.unregisterNetworkCallback(cb) } catch (_: Exception) {}
    }

    private fun emit(reason: String, vpn: Boolean, validated: Boolean) {
        if (!reactContext.hasActiveReactInstance()) return
        val params = Arguments.createMap().apply {
            putString("reason", reason)
            putBoolean("vpn", vpn)
            putBoolean("validated", validated)
        }
        try {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(EVENT, params)
        } catch (_: Exception) {
        }
    }
}
