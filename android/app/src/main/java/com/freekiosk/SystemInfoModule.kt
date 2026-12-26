package com.freekiosk

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.Manifest
import android.content.pm.PackageManager
import android.location.LocationManager
import android.provider.Settings
import android.telephony.TelephonyManager
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.media.AudioManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import com.facebook.react.bridge.Arguments

class SystemInfoModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String {
        return "SystemInfoModule"
    }

    @ReactMethod
    fun getSystemInfo(promise: Promise) {
        try {
            val systemInfo = Arguments.createMap()

            // Battery info
            val batteryInfo = getBatteryInfo()
            systemInfo.putMap("battery", batteryInfo)

            // WiFi info
            val wifiInfo = getWiFiInfo()
            systemInfo.putMap("wifi", wifiInfo)

            // Cellular info, reported alongside WiFi so the dashboard can show both
            val cellularInfo = getCellularInfo()
            systemInfo.putMap("cellular", cellularInfo)

            // Bluetooth info
            val bluetoothInfo = getBluetoothInfo()
            systemInfo.putMap("bluetooth", bluetoothInfo)

            // Audio info
            val audioInfo = getAudioInfo()
            systemInfo.putMap("audio", audioInfo)

            promise.resolve(systemInfo)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to get system info: ${e.message}")
        }
    }

    private fun getBatteryInfo(): WritableMap {
        val batteryInfo = Arguments.createMap()

        try {
            // Use BatteryManager for real-time battery status (API 21+)
            // This ensures we always get fresh data, not cached broadcast
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                val batteryManager = reactApplicationContext.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
                
                val batteryPct = batteryManager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
                val status = batteryManager.getIntProperty(BatteryManager.BATTERY_PROPERTY_STATUS)
                val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                                status == BatteryManager.BATTERY_STATUS_FULL

                batteryInfo.putInt("level", batteryPct)
                batteryInfo.putBoolean("isCharging", isCharging)
            } else {
                // Fallback for older Android versions (< API 21)
                val batteryStatus: Intent? = reactApplicationContext.registerReceiver(
                    null,
                    IntentFilter(Intent.ACTION_BATTERY_CHANGED)
                )

                if (batteryStatus != null) {
                    val level = batteryStatus.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                    val scale = batteryStatus.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
                    val batteryPct = (level * 100 / scale.toFloat()).toInt()

                    val status = batteryStatus.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                    val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                                    status == BatteryManager.BATTERY_STATUS_FULL

                    batteryInfo.putInt("level", batteryPct)
                    batteryInfo.putBoolean("isCharging", isCharging)
                } else {
                    batteryInfo.putInt("level", -1)
                    batteryInfo.putBoolean("isCharging", false)
                }
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("SystemInfo", "Battery error: ${e.message}")
            batteryInfo.putInt("level", -1)
            batteryInfo.putBoolean("isCharging", false)
        }

        // False on a TV or a box: the status bar then hides the battery instead of showing a made-up level
        batteryInfo.putBoolean("present", TvSupport.hasBattery(reactApplicationContext))
        return batteryInfo
    }

    /**
     * Cellular state, shaped like getWiFiInfo so the two read the same in the payload.
     *
     * Three of the four values cost nothing: TRANSPORT_CELLULAR, the SIM operator name
     * and airplane mode are all readable with no permission. The network generation and
     * the signal in dBm need READ_PHONE_STATE, which is declared in the main manifest
     * and stripped from Play Store builds by the src/playstore overlay, so both are
     * guarded rather than assumed: without the permission they come back empty and the
     * rest still reports.
     *
     * Requested by a beta tester running tablets on mobile data, who had a device hang
     * on startup after someone enabled airplane mode with nothing on screen to say so.
     */
    /**
     * Cellular only, so the 30-second heartbeat does not pay for battery, WiFi,
     * bluetooth and audio just to read one section.
     */
    @ReactMethod
    fun getCellularInfo(promise: Promise) {
        try {
            promise.resolve(getCellularInfo())
        } catch (e: Exception) {
            promise.reject("CELLULAR_INFO_ERROR", e.message, e)
        }
    }

    private fun getCellularInfo(): WritableMap {
        val cellularInfo = Arguments.createMap()

        try {
            val connectivityManager = reactApplicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val network = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) connectivityManager.activeNetwork else null
            val capabilities = if (network != null) connectivityManager.getNetworkCapabilities(network) else null

            val isConnected = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true
            } else {
                @Suppress("DEPRECATION")
                connectivityManager.getNetworkInfo(ConnectivityManager.TYPE_MOBILE)?.isConnected == true
            }
            cellularInfo.putBoolean("isConnected", isConnected)

            val telephonyManager = reactApplicationContext.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
            cellularInfo.putString("carrier", telephonyManager.simOperatorName ?: "")

            cellularInfo.putString("networkType", getCellularGeneration(telephonyManager))
            val dbm = getCellularSignalDbm(telephonyManager)
            if (dbm != null) cellularInfo.putInt("signalDbm", dbm) else cellularInfo.putNull("signalDbm")

            cellularInfo.putBoolean("airplaneMode", isAirplaneModeOn())
        } catch (e: Exception) {
            DebugLog.errorProduction("SystemInfo", "Cellular error: ${e.message}")
            cellularInfo.putBoolean("isConnected", false)
            cellularInfo.putString("carrier", "")
            cellularInfo.putString("networkType", "")
            cellularInfo.putNull("signalDbm")
            cellularInfo.putBoolean("airplaneMode", false)
        }

        return cellularInfo
    }

    /** Whether READ_PHONE_STATE is actually held; a Play Store build never has it. */
    private fun hasPhoneStatePermission(): Boolean =
        reactApplicationContext.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) ==
            PackageManager.PERMISSION_GRANTED

    /**
     * "5G", "4G", "3G", "2G", or "" when unknown or unreadable.
     *
     * Note a known limit rather than hiding it: on a 5G non-standalone network the data
     * network type reads LTE while the device is in fact on 5G, because the anchor is
     * LTE. Reading through ServiceState to catch that needs more privilege than this is
     * worth, so a NSA device reports 4G.
     */
    private fun getCellularGeneration(telephonyManager: TelephonyManager): String {
        if (!hasPhoneStatePermission()) return ""
        return try {
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                telephonyManager.dataNetworkType
            } else {
                @Suppress("DEPRECATION")
                telephonyManager.networkType
            }
            when (type) {
                TelephonyManager.NETWORK_TYPE_NR -> "5G"
                TelephonyManager.NETWORK_TYPE_LTE, TelephonyManager.NETWORK_TYPE_IWLAN -> "4G"
                TelephonyManager.NETWORK_TYPE_HSPAP, TelephonyManager.NETWORK_TYPE_HSPA,
                TelephonyManager.NETWORK_TYPE_HSDPA, TelephonyManager.NETWORK_TYPE_HSUPA,
                TelephonyManager.NETWORK_TYPE_UMTS, TelephonyManager.NETWORK_TYPE_EVDO_A,
                TelephonyManager.NETWORK_TYPE_EVDO_B, TelephonyManager.NETWORK_TYPE_EHRPD -> "3G"
                TelephonyManager.NETWORK_TYPE_EDGE, TelephonyManager.NETWORK_TYPE_GPRS,
                TelephonyManager.NETWORK_TYPE_CDMA, TelephonyManager.NETWORK_TYPE_1xRTT,
                TelephonyManager.NETWORK_TYPE_GSM -> "2G"
                else -> ""
            }
        } catch (e: SecurityException) {
            ""
        }
    }

    /** Signal in dBm, or null without READ_PHONE_STATE or on Android below 10. */
    private fun getCellularSignalDbm(telephonyManager: TelephonyManager): Int? {
        if (!hasPhoneStatePermission()) return null
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        return try {
            telephonyManager.signalStrength?.cellSignalStrengths?.firstOrNull()?.dbm
        } catch (e: Exception) {
            null
        }
    }

    /** Airplane mode. Readable with no permission, and the point of the request. */
    private fun isAirplaneModeOn(): Boolean = try {
        Settings.Global.getInt(
            reactApplicationContext.contentResolver, Settings.Global.AIRPLANE_MODE_ON, 0
        ) == 1
    } catch (e: Exception) {
        false
    }

    private fun getWiFiInfo(): WritableMap {
        val wifiInfo = Arguments.createMap()

        try {
            val connectivityManager = reactApplicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

            val network = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) connectivityManager.activeNetwork else null
            val capabilities = if (network != null) connectivityManager.getNetworkCapabilities(network) else null

            val isConnected = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
            } else {
                @Suppress("DEPRECATION")
                connectivityManager.getNetworkInfo(ConnectivityManager.TYPE_WIFI)?.isConnected == true
            }
            wifiInfo.putBoolean("isConnected", isConnected)
            wifiInfo.putBoolean("ethernet", capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true)

            if (isConnected) {
                // API 31+: use transportInfo from NetworkCapabilities — connectionInfo returns <unknown ssid> on Android 12+
                val wifiInfoObj: WifiInfo? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && capabilities != null) {
                    capabilities.transportInfo as? WifiInfo
                } else {
                    val wifiManager = reactApplicationContext.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                    @Suppress("DEPRECATION")
                    wifiManager.connectionInfo
                }

                val ssid = getSsidSafe(wifiInfoObj?.ssid)
                wifiInfo.putString("ssid", ssid)

                val rssi = wifiInfoObj?.rssi ?: -100
                val level = WifiManager.calculateSignalLevel(rssi, 5)
                wifiInfo.putInt("signalLevel", level)
            } else {
                wifiInfo.putString("ssid", "")
                wifiInfo.putInt("signalLevel", 0)
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("SystemInfo", "WiFi error: ${e.message}")
            wifiInfo.putBoolean("isConnected", false)
            wifiInfo.putString("ssid", "")
            wifiInfo.putInt("signalLevel", 0)
        }

        return wifiInfo
    }

    /**
     * Safely extract SSID from WifiInfo.ssid.
     * Returns the real SSID if location permission is granted and location services are ON,
     * otherwise returns "WiFi (no location)" to make it clear why the SSID is unavailable.
     */
    private fun getSsidSafe(rawSsid: String?): String {
        val ssid = rawSsid?.replace("\"", "")?.trim() ?: ""
        if (ssid.isNotEmpty() && ssid != "<unknown ssid>" && ssid != "0x") {
            return ssid
        }
        // SSID unavailable — check why
        val hasLocationPermission = ContextCompat.checkSelfPermission(
            reactApplicationContext, Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val locationManager = reactApplicationContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        val locationEnabled = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            locationManager?.isLocationEnabled == true
        } else {
            @Suppress("DEPRECATION")
            (locationManager?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true ||
             locationManager?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true)
        }
        return when {
            !hasLocationPermission -> "WiFi (no permission)"
            !locationEnabled -> "WiFi (location off)"
            else -> "WiFi"
        }
    }

    private fun getBluetoothInfo(): WritableMap {
        val bluetoothInfo = Arguments.createMap()

        try {
            val bluetoothManager = reactApplicationContext.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            val bluetoothAdapter = bluetoothManager.adapter

            if (bluetoothAdapter != null) {
                bluetoothInfo.putBoolean("isEnabled", bluetoothAdapter.isEnabled)

                // Vérifier s'il y a des appareils RÉELLEMENT connectés
                try {
                    @Suppress("DEPRECATION")
                    val bondedDevices = bluetoothAdapter.bondedDevices
                    var connectedCount = 0

                    if (bondedDevices != null) {
                        for (device in bondedDevices) {
                            try {
                                // Utiliser réflexion pour accéder à isConnected() (méthode cachée)
                                val isConnectedMethod = device.javaClass.getMethod("isConnected")
                                val connected = isConnectedMethod.invoke(device) as? Boolean ?: false
                                if (connected) {
                                    connectedCount++
                                }
                            } catch (e: Exception) {
                                // Si la méthode ne fonctionne pas, on ignore
                            }
                        }
                    }

                    bluetoothInfo.putInt("connectedDevices", connectedCount)
                } catch (e: SecurityException) {
                    bluetoothInfo.putInt("connectedDevices", 0)
                }
            } else {
                bluetoothInfo.putBoolean("isEnabled", false)
                bluetoothInfo.putInt("connectedDevices", 0)
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("SystemInfo", "Bluetooth error: ${e.message}")
            bluetoothInfo.putBoolean("isEnabled", false)
            bluetoothInfo.putInt("connectedDevices", 0)
        }

        return bluetoothInfo
    }

    private fun getAudioInfo(): WritableMap {
        val audioInfo = Arguments.createMap()

        try {
            val audioManager = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager

            // Volume level (0-100%)
            val maxVolume = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val currentVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
            val volumePercent = (currentVolume * 100 / maxVolume)

            audioInfo.putInt("volume", volumePercent)

            // Ringer mode
            val ringerMode = audioManager.ringerMode
            val isMuted = ringerMode == AudioManager.RINGER_MODE_SILENT ||
                         ringerMode == AudioManager.RINGER_MODE_VIBRATE
            audioInfo.putBoolean("isMuted", isMuted)

            // Mode du ringer
            when (ringerMode) {
                AudioManager.RINGER_MODE_SILENT -> audioInfo.putString("mode", "silent")
                AudioManager.RINGER_MODE_VIBRATE -> audioInfo.putString("mode", "vibrate")
                AudioManager.RINGER_MODE_NORMAL -> audioInfo.putString("mode", "normal")
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("SystemInfo", "Audio error: ${e.message}")
            audioInfo.putInt("volume", 0)
            audioInfo.putBoolean("isMuted", false)
            audioInfo.putString("mode", "unknown")
        }

        return audioInfo
    }

    // ─── Location for the cloud heartbeat ("where is this tablet") ────────────

    private var lastFreshFixRequestMs = 0L
    private var lastGpsFixRequestMs = 0L
    private var locationAccessEnsured = false

    /**
     * The best recent fix, or null when there is none or no permission. Read from the
     * last-known cache, so it is cheap enough to call on every heartbeat.
     */
    @ReactMethod
    fun getLocation(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            ensureLocationAccess(ctx)
            val granted = listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
                .any { ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED }
            val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            if (!granted || lm == null) {
                promise.resolve(null)
                return
            }
            val enabled = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
                .filter { runCatching { lm.isProviderEnabled(it) }.getOrDefault(false) }
            var best: android.location.Location? = null
            for (provider in enabled) {
                @Suppress("MissingPermission")
                val fix = runCatching { lm.getLastKnownLocation(provider) }.getOrNull() ?: continue
                val current = best
                // The more accurate fix wins unless the other is much newer, so a GPS fix is
                // not replaced by a coarse network one taken a few minutes later.
                if (current == null || fix.time > current.time + MAX_FIX_AGE_GAP_MS ||
                    (fix.time > current.time - MAX_FIX_AGE_GAP_MS && fix.accuracy < current.accuracy)) {
                    best = fix
                }
            }
            requestFreshFix(lm, enabled, best)
            val fix = best
            if (fix == null) {
                promise.resolve(null)
                return
            }
            promise.resolve(Arguments.createMap().apply {
                putDouble("latitude", fix.latitude)
                putDouble("longitude", fix.longitude)
                putDouble("accuracy", fix.accuracy.toDouble())
                putDouble("time", fix.time.toDouble())
                putString("provider", fix.provider ?: "unknown")
            })
        } catch (e: Exception) {
            promise.resolve(null)
        }
    }

    /**
     * As Device Owner the app can grant itself the location permission and switch location
     * on, so a kiosk with nobody to accept a dialog still reports where it is. Once per process.
     */
    private fun ensureLocationAccess(ctx: Context) {
        if (locationAccessEnsured) return
        locationAccessEnsured = true
        try {
            val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            if (!dpm.isDeviceOwnerApp(ctx.packageName)) return
            val admin = ComponentName(ctx, DeviceAdminReceiver::class.java)
            for (permission in listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) {
                if (ContextCompat.checkSelfPermission(ctx, permission) != PackageManager.PERMISSION_GRANTED) {
                    dpm.setPermissionGrantState(admin, ctx.packageName, permission,
                        DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
                }
            }
            val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && lm != null && !lm.isLocationEnabled) {
                dpm.setLocationEnabled(admin, true)
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("SystemInfoModule", "Could not enable location: ${e.message}")
        }
    }

    /**
     * Nothing else on a kiosk asks for a location, so the last-known cache goes stale. Ask for
     * one fix every ten minutes, from the network provider when it is on (far cheaper than GPS).
     *
     * A network fix without Google's location accuracy is often only good to several hundred
     * metres (600 m on a Tecno T1102), useless for finding a lost tablet. When the best fix is
     * that coarse, GPS is asked too, as often as the network fix: a kiosk is on a charger, and
     * a fix taken near a window is worth the power. Indoors GPS may find nothing; the network
     * fix still stands then.
     */
    private fun requestFreshFix(lm: LocationManager, enabled: List<String>, best: android.location.Location?) {
        val now = System.currentTimeMillis()
        val coarse = best == null || best.accuracy > PRECISE_ENOUGH_M ||
            now - best.time > FRESH_FIX_INTERVAL_MS * 3
        if (coarse && LocationManager.GPS_PROVIDER in enabled &&
            now - lastGpsFixRequestMs >= FRESH_FIX_INTERVAL_MS) {
            lastGpsFixRequestMs = now
            requestOneFix(lm, LocationManager.GPS_PROVIDER)
        }
        if (now - lastFreshFixRequestMs < FRESH_FIX_INTERVAL_MS) return
        lastFreshFixRequestMs = now
        if (LocationManager.NETWORK_PROVIDER in enabled) {
            requestOneFix(lm, LocationManager.NETWORK_PROVIDER)
        }
    }

    private fun requestOneFix(lm: LocationManager, provider: String) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                @Suppress("MissingPermission")
                lm.getCurrentLocation(provider, null, ContextCompat.getMainExecutor(reactApplicationContext)) { /* fills the cache */ }
            } else {
                @Suppress("DEPRECATION", "MissingPermission")
                lm.requestSingleUpdate(provider, { _ -> }, android.os.Looper.getMainLooper())
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("SystemInfoModule", "Fresh location request failed: ${e.message}")
        }
    }

    companion object {
        private const val FRESH_FIX_INTERVAL_MS = 10 * 60_000L
        /** A fix coarser than this asks GPS for a better one. */
        private const val PRECISE_ENOUGH_M = 100f
        /** How much newer a coarser fix must be to replace a more accurate one. */
        private const val MAX_FIX_AGE_GAP_MS = 15 * 60_000L
    }
}
