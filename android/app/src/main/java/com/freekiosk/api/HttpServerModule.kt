package com.freekiosk.api

import android.app.ActivityManager
import com.freekiosk.VolumePolicy
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.location.Location
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.Manifest
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Environment
import android.os.PowerManager
import androidx.core.content.ContextCompat
import android.os.StatFs
import android.speech.tts.TextToSpeech
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Toast
import com.facebook.react.bridge.*
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.modules.core.DeviceEventManagerModule
import android.accessibilityservice.AccessibilityService
import android.os.Build
import com.freekiosk.DeviceAdminReceiver
import com.freekiosk.IntentUriLauncher
import com.freekiosk.MainActivity
import com.freekiosk.CameraPhotoModule
import com.freekiosk.camera.CameraStreamManager
import com.freekiosk.FreeKioskAccessibilityService
import com.freekiosk.ScreenCapture
import com.freekiosk.ScreenController
import com.freekiosk.LazyTts
import com.freekiosk.StatusSensors
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.Locale

/**
 * React Native Module for HTTP Server management
 */
class HttpServerModule(private val reactContext: ReactApplicationContext) : 
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        private const val TAG = "HttpServerModule"
        internal const val NAME = "HttpServerModule"

        /**
         * Time given to MotionDetector to release the camera before a stream opens it.
         * Measured on a Xiaomi tablet: unmounting the CameraView takes a few hundred ms.
         */
        private const val MOTION_RELEASE_WAIT_MS = 1200L

        /**
         * Commands the `when` in handleCommand() finishes on its own, with no help from
         * the JS thread. Only these may be dispatched by a caller that has no JS available,
         * which is the cloud command channel whenever the activity is backgrounded (React
         * Native freezes the JS thread there, so ApiService.executeAction never runs).
         *
         * Deliberately excludes the hybrid commands (wake, autoBrightness*, clearCache,
         * setMode): they do native work *and* notify JS, so running only their native half
         * would leave the app in a partial state. They stay on the JS path.
         */
        internal val NATIVELY_COMPLETE = setOf(
            "audioPlay", "playSound", "audioStop", "audioBeep",
            "screenOn", "screenOff",
            "reboot", "tts", "lockDevice", "restartUi",
            "remoteKey", "keyboardKey", "keyboardCombo", "keyboardText",
            "getLocation", "cameraList", "getAutoBrightness",
        )
    }

    private var server: KioskHttpServer? = null
    private var statusCallback: (() -> JSONObject)? = null
    private var commandCallback: ((String, JSONObject?) -> JSONObject)? = null
    
    // Callbacks set from JS
    private var jsStatusCallback: Callback? = null
    
    // Status data from JS side (updated via updateStatus method)
    private var jsCurrentUrl: String = ""
    private var jsCanGoBack: Boolean = false
    private var jsLoading: Boolean = false
    private var jsBrightness: Int = 50
    private var jsScreensaverActive: Boolean = false
    private var jsMotionAlwaysOn: Boolean = false
    private var jsMotionSensitivity: String = "medium"
    private var jsKioskMode: Boolean = false
    private var jsRotationEnabled: Boolean = false
    private var jsRotationUrls: List<String> = emptyList()
    private var jsRotationInterval: Int = 30
    private var jsRotationCurrentIndex: Int = 0
    
    // Auto-brightness status (updated via updateStatus method)
    private var jsAutoBrightnessEnabled: Boolean = false
    private var jsAutoBrightnessMin: Int = 10
    private var jsAutoBrightnessMax: Int = 100
    
    // Sensor readings for the status, listening only while the server runs
    private val sensors = StatusSensors(reactContext.applicationContext)

    // Audio playback
    private var mediaPlayer: MediaPlayer? = null
    
    private var toneGenerator: ToneGenerator? = null
    
    // Server lifecycle management
    private var wifiLock: WifiManager.WifiLock? = null
    private var cpuWakeLock: PowerManager.WakeLock? = null
    
    // Camera
    private var cameraPhotoModule: CameraPhotoModule? = null
    private var cameraStreamManager: CameraStreamManager? = null
    
    // Text-to-Speech, bound on first use
    private val tts = LazyTts(reactContext.applicationContext, TAG)
    private var ttsVoicesCache: List<Map<String, String>> = emptyList()

    /**
     * Cache available TTS voices for the WebView speechSynthesis polyfill.
     * Exposes Google TTS voices (and any other engine voices) so web apps
     * can enumerate and select them via speechSynthesis.getVoices().
     */
    private fun cacheTtsVoices(ttsEngine: TextToSpeech) {
        try {
            val voices = mutableListOf<Map<String, String>>()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                for (voice in ttsEngine.voices) {
                    voices.add(mapOf(
                        "name" to voice.name,
                        "lang" to voice.locale.toLanguageTag(),
                        "voiceUri" to voice.name,
                        "localService" to (!voice.isNetworkConnectionRequired).toString(),
                        "default" to (voices.isEmpty()).toString()  // first voice is default
                    ))
                }
            }
            // Fallback: if no voices via API, create voice from default engine info
            if (voices.isEmpty()) {
                val defaultLocale = ttsEngine.defaultVoice?.locale ?: ttsEngine.language ?: Locale.getDefault()
                voices.add(mapOf(
                    "name" to "Default TTS",
                    "lang" to defaultLocale.toLanguageTag(),
                    "voiceUri" to "default",
                    "localService" to "true",
                    "default" to "true"
                ))
            }
            ttsVoicesCache = voices
            Log.d(TAG, "TTS voices cached: ${voices.size} voices")
            for (v in voices) {
                Log.d(TAG, "  Voice: ${v["name"]} (${v["lang"]})")
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to cache TTS voices: ${e.message}")
        }
    }

    override fun getName(): String = NAME

    @ReactMethod
    fun startServer(port: Int, apiKey: String?, allowControl: Boolean, promise: Promise) {
        try {
            if (server != null) {
                promise.reject("ALREADY_RUNNING", "Server is already running")
                return
            }

            // Acquire locks to keep server running even when screen is off
            acquireServerLocks()

            // Initialize camera module
            if (cameraPhotoModule == null) {
                cameraPhotoModule = CameraPhotoModule(reactContext.applicationContext)
            }

            // Initialize the MJPEG stream manager and wire the camera arbitration:
            // motion detection holds the camera through vision-camera, so it must release it
            // before we can open a streaming session (and resume once the last viewer left).
            val streamManager = cameraStreamManager ?: CameraStreamManager(reactContext.applicationContext).also {
                cameraStreamManager = it
            }
            streamManager.prepareCamera = {
                emitCameraStreamState(true)
                // Give MotionDetector time to unmount its CameraView. Only worth waiting when
                // motion detection can actually be running.
                if (jsMotionActive()) MOTION_RELEASE_WAIT_MS else 0L
            }
            streamManager.releaseCamera = { emitCameraStreamState(false) }
            // While a stream holds the camera, motion is derived from its own frames: the
            // regular detector cannot open the sensor at the same time.
            streamManager.motionThreshold = motionThresholdForSensitivity()
            // Reported unconditionally: whether movement should wake the screen depends on
            // settings and screensaver state that JS already arbitrates for the regular
            // detector. Duplicating that decision here would drift out of sync.
            streamManager.onMotionDetected = {
                sendEvent("onCameraStreamMotion", Arguments.createMap())
            }

            server = KioskHttpServer(
                port = port,
                apiKey = if (apiKey.isNullOrEmpty()) null else apiKey,
                allowControl = allowControl,
                statusProvider = { getDeviceStatus() },
                commandHandler = { command, params -> handleCommand(command, params) },
                screenshotProvider = { captureScreenshot() },
                screenshotErrorProvider = { ScreenCapture.lastError },
                cameraPhotoProvider = { camera, quality, rotation -> cameraPhotoModule?.capturePhoto(camera, quality, rotation) },
                cameraPhotoErrorProvider = { cameraPhotoModule?.lastError },
                cameraStreamProvider = { params -> streamManager.openClient(params) },
                cameraStreamDefaults = {
                    CameraStreamManager.StreamParams(
                        facing = streamManager.defaultFacing,
                        fps = streamManager.defaultFps,
                        quality = streamManager.defaultQuality,
                        maxWidth = streamManager.defaultWidth,
                        rotate = streamManager.defaultRotate
                    )
                }
            )

            sensors.start()
            server?.start()

            Log.i(TAG, "HTTP Server started on port $port with locks acquired")
            
            val result = Arguments.createMap().apply {
                putBoolean("success", true)
                putInt("port", port)
                putString("ip", getLocalIpAddress())
            }
            promise.resolve(result)
            
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start server", e)
            // e.g. port in use: without this the dead server stayed set, every later start
            // answered ALREADY_RUNNING, and the wake and WiFi locks were held for good
            try { server?.stop() } catch (_: Exception) {}
            server = null
            releaseServerLocks()
            sensors.stop()
            promise.reject("START_ERROR", e.message)
        }
    }

    @ReactMethod
    fun stopServer(promise: Promise) {
        try {
            // Drop viewers first so the camera is released before the server goes away
            cameraStreamManager?.stopAll()
            server?.stop()
            server = null
            releaseServerLocks()
            sensors.stop()
            Log.i(TAG, "HTTP Server stopped and locks released")
            promise.resolve(true)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop server", e)
            promise.reject("STOP_ERROR", e.message)
        }
    }

    @ReactMethod
    fun isRunning(promise: Promise) {
        promise.resolve(server?.isAlive == true)
    }

    @ReactMethod
    fun getServerInfo(promise: Promise) {
        val result = Arguments.createMap().apply {
            putBoolean("running", server?.isAlive == true)
            putString("ip", getLocalIpAddress())
        }
        promise.resolve(result)
    }

    /**
     * Acquire WifiLock and CPU WakeLock to keep server running when screen is off
     */
    private fun acquireServerLocks() {
        try {
            // WiFi Lock - prevents WiFi from going to sleep
            val wifiManager = reactContext.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            wifiLock = wifiManager.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "FreeKiosk:HttpServer")
            wifiLock?.acquire()
            Log.d(TAG, "WifiLock acquired for HTTP Server")
            
            // CPU Partial Wake Lock - keeps CPU running for background processing
            val powerManager = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            cpuWakeLock = powerManager.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "FreeKiosk:HttpServerCPU"
            )
            cpuWakeLock?.acquire()
            Log.d(TAG, "CPU WakeLock acquired for HTTP Server")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to acquire server locks: ${e.message}")
        }
    }
    
    /**
     * Release WifiLock and CPU WakeLock when server stops
     */
    private fun releaseServerLocks() {
        try {
            wifiLock?.let {
                if (it.isHeld) {
                    it.release()
                    Log.d(TAG, "WifiLock released")
                }
            }
            wifiLock = null
            
            cpuWakeLock?.let {
                if (it.isHeld) {
                    it.release()
                    Log.d(TAG, "CPU WakeLock released")
                }
            }
            cpuWakeLock = null
        } catch (e: Exception) {
            Log.e(TAG, "Failed to release server locks: ${e.message}")
        }
    }

    @ReactMethod
    fun getLocalIp(promise: Promise) {
        promise.resolve(getLocalIpAddress())
    }

    /**
     * Get available cameras via Camera2 API directly.
     * This bypasses CameraX/ProcessCameraProvider which can fail on certain devices
     * (e.g. MediaTek LEGACY front-only cameras where CameraValidator rejects the device).
     * Used as a fallback when react-native-vision-camera reports no cameras.
     */
    @ReactMethod
    fun getCamera2Devices(promise: Promise) {
        try {
            if (cameraPhotoModule == null) {
                cameraPhotoModule = CameraPhotoModule(reactContext.applicationContext)
            }
            val cameras = cameraPhotoModule?.getAvailableCameras() ?: emptyList()
            val result = Arguments.createArray()
            cameras.forEach { cam ->
                val cameraMap = Arguments.createMap().apply {
                    putString("id", cam["id"].toString())
                    putString("position", when (cam["facing"]) {
                        "front" -> "front"
                        "back" -> "back"
                        else -> cam["facing"].toString()
                    })
                    putInt("maxWidth", (cam["maxWidth"] as? Int) ?: 0)
                    putInt("maxHeight", (cam["maxHeight"] as? Int) ?: 0)
                }
                result.pushMap(cameraMap)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get Camera2 devices: ${e.message}")
            promise.reject("CAMERA2_ERROR", "Failed to enumerate cameras: ${e.message}")
        }
    }

    /**
     * Capture a photo via Camera2 API directly and save to a temp file.
     * Used as a fallback for motion detection on devices where vision-camera/CameraX
     * cannot access the camera (e.g. MediaTek LEGACY front-only devices).
     * @param cameraFacing "front" or "back"
     * @param quality JPEG quality 0-100
     * @return Promise resolving to the temp file path
     */
    @ReactMethod
    fun captureCamera2Photo(cameraFacing: String, quality: Int, promise: Promise) {
        Thread {
            try {
                if (cameraPhotoModule == null) {
                    cameraPhotoModule = CameraPhotoModule(reactContext.applicationContext)
                }
                // Upright from the sensor and the screen, like the CameraX path (ROTATION_AUTO, not the Camera
                // Rotation setting of the stream, which would turn it again): the face check only finds
                // upright faces, and the raw sensor frame is usually turned 90°
                val inputStream = cameraPhotoModule?.capturePhoto(cameraFacing, quality, CameraPhotoModule.ROTATION_AUTO)
                if (inputStream == null) {
                    promise.reject("CAPTURE_FAILED", "Camera2 photo capture returned null")
                    return@Thread
                }
                // Write to temp file
                val tempFile = java.io.File.createTempFile("motion_cam2_", ".jpg", reactContext.cacheDir)
                tempFile.outputStream().use { out ->
                    inputStream.copyTo(out)
                }
                inputStream.close()
                promise.resolve(tempFile.absolutePath)
            } catch (e: Exception) {
                Log.e(TAG, "Camera2 photo capture failed: ${e.message}")
                promise.reject("CAPTURE_ERROR", "Camera2 capture failed: ${e.message}")
            }
        }.start()
    }

    // ==================== Status Provider ====================

    private fun getDeviceStatus(): JSONObject {
        val status = JSONObject()
        
        // Battery
        val batteryStatus = getBatteryInfo()
        status.put("battery", batteryStatus)
        
        // Screen - use values from JS + actual screen state
        val screenStatus = JSONObject().apply {
            // Get actual screen state from PowerManager
            val powerManager = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            val isInteractive = powerManager.isInteractive
            
            // "on" reflects the PHYSICAL screen state (PowerManager.isInteractive)
            // "screensaverActive" is separate - indicates if screensaver overlay is showing
            // This allows clients to distinguish: screen physically on vs content visible
            put("on", isInteractive)
            put("brightness", jsBrightness)
            put("screensaverActive", jsScreensaverActive)
        }
        status.put("screen", screenStatus)
        
        // Audio - get current volume
        val audioStatus = JSONObject().apply {
            try {
                val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                val currentVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
                val maxVolume = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                val volumePercent = (currentVolume * 100) / maxVolume
                put("volume", volumePercent)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to get volume for status: ${e.message}")
                put("volume", 50) // Default fallback
            }
        }
        status.put("audio", audioStatus)
        
        // WebView - use values from JS
        val webviewStatus = JSONObject().apply {
            put("currentUrl", jsCurrentUrl)
            put("canGoBack", jsCanGoBack)
            put("loading", jsLoading)
        }
        status.put("webview", webviewStatus)

        // Display mode (webview / external_app / media_player), read from storage:
        // webview.currentUrl is the saved URL in every mode, so it cannot tell them apart.
        status.put("displayMode", com.freekiosk.VolumePolicy.readAsyncStorageValue(
            reactContext, "@kiosk_display_mode", "webview"))

        // Package of the app in front; null without Usage Access
        status.put("foregroundApp", com.freekiosk.ForegroundApp.packageName(reactContext) ?: JSONObject.NULL)
        
        // Device
        val deviceStatus = JSONObject().apply {
            put("ip", getLocalIpAddress())
            put("hostname", "freekiosk")
            put("version", com.freekiosk.BuildConfig.VERSION_NAME)
            // Check real Device Owner status via DevicePolicyManager
            val dpm = reactContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as android.app.admin.DevicePolicyManager
            put("isDeviceOwner", dpm.isDeviceOwnerApp(reactContext.packageName))
            put("kioskMode", jsKioskMode)
            put("manufacturer", Build.MANUFACTURER)
            put("model", Build.MODEL)
            put("androidVersion", Build.VERSION.RELEASE)
            put("apiLevel", Build.VERSION.SDK_INT)
            put("processor", Build.HARDWARE)
            put("deviceName", Build.DEVICE)
            put("product", Build.PRODUCT)
            put("uptime", android.os.SystemClock.elapsedRealtime() / 1000)
            // #300: a stable identifier per tablet (see KioskModule.androidId), left out when unreadable
            com.freekiosk.KioskModule.androidId(reactContext)?.let { put("androidId", it) }
            // #442: hardware serial number and IMEI, Device Owner only, left out when unavailable
            com.freekiosk.DeviceIdentifiers.serialNumber(reactContext)?.let { put("serialNumber", it) }
            com.freekiosk.DeviceIdentifiers.imei(reactContext)?.let { put("imei", it) }
        }
        status.put("device", deviceStatus)
        
        // WiFi
        val wifiStatus = getWifiInfo()
        status.put("wifi", wifiStatus)
        
        // URL Rotation
        val rotationStatus = JSONObject().apply {
            put("enabled", jsRotationEnabled)
            put("urls", org.json.JSONArray(jsRotationUrls))
            put("interval", jsRotationInterval)
            put("currentIndex", jsRotationCurrentIndex)
        }
        status.put("rotation", rotationStatus)
        
        // Sensors
        val sensorsStatus = JSONObject().apply {
            put("light", sensors.light)
            put("proximity", sensors.proximity)
            put("accelerometer", JSONObject().apply {
                put("x", sensors.accelX)
                put("y", sensors.accelY)
                put("z", sensors.accelZ)
            })
        }
        status.put("sensors", sensorsStatus)
        
        // Auto-brightness
        val autoBrightnessStatus = JSONObject().apply {
            put("enabled", jsAutoBrightnessEnabled)
            put("min", jsAutoBrightnessMin)
            put("max", jsAutoBrightnessMax)
            put("currentLightLevel", sensors.light)
        }
        status.put("autoBrightness", autoBrightnessStatus)
        
        // Storage
        val storageStatus = getStorageInfo()
        status.put("storage", storageStatus)
        
        // Memory
        val memoryStatus = getMemoryInfo()
        status.put("memory", memoryStatus)
        
        return status
    }

    private fun getBatteryInfo(): JSONObject {
        val intentFilter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
        val batteryIntent = reactContext.registerReceiver(null, intentFilter)
        
        val level = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: 0
        val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val percentage = (level * 100) / scale
        
        val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                         status == BatteryManager.BATTERY_STATUS_FULL
        
        val plugged = batteryIntent?.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) ?: -1
        val pluggedType = when (plugged) {
            BatteryManager.BATTERY_PLUGGED_USB -> "usb"
            BatteryManager.BATTERY_PLUGGED_AC -> "ac"
            BatteryManager.BATTERY_PLUGGED_WIRELESS -> "wireless"
            else -> "none"
        }
        
        // Additional battery details
        val temperature = (batteryIntent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0
        val voltage = (batteryIntent?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, 0) ?: 0) / 1000.0
        val technology = batteryIntent?.getStringExtra(BatteryManager.EXTRA_TECHNOLOGY) ?: "unknown"
        val health = batteryIntent?.getIntExtra(BatteryManager.EXTRA_HEALTH, -1) ?: -1
        val healthStr = when (health) {
            BatteryManager.BATTERY_HEALTH_GOOD -> "good"
            BatteryManager.BATTERY_HEALTH_OVERHEAT -> "overheat"
            BatteryManager.BATTERY_HEALTH_DEAD -> "dead"
            BatteryManager.BATTERY_HEALTH_OVER_VOLTAGE -> "over_voltage"
            BatteryManager.BATTERY_HEALTH_UNSPECIFIED_FAILURE -> "failure"
            BatteryManager.BATTERY_HEALTH_COLD -> "cold"
            else -> "unknown"
        }
        
        return JSONObject().apply {
            put("level", percentage)
            put("charging", isCharging)
            put("plugged", pluggedType)
            put("temperature", temperature)
            put("voltage", voltage)
            put("health", healthStr)
            put("technology", technology)
            put("present", batteryIntent?.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true) ?: true)
        }
    }

    private fun getWifiInfo(): JSONObject {
        return try {
            val connectivityManager = reactContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

            val network = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) connectivityManager.activeNetwork else null
            val capabilities = if (network != null) connectivityManager.getNetworkCapabilities(network) else null

            val isConnected = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
            } else {
                @Suppress("DEPRECATION")
                connectivityManager.getNetworkInfo(ConnectivityManager.TYPE_WIFI)?.isConnected == true
            }

            // API 31+: use transportInfo from NetworkCapabilities — connectionInfo returns <unknown ssid> on Android 12+
            val wifiInfoObj: WifiInfo? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && capabilities != null) {
                capabilities.transportInfo as? WifiInfo
            } else {
                val wifiManager = reactContext.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                @Suppress("DEPRECATION")
                wifiManager.connectionInfo
            }

            val ssid = getSsidSafe(wifiInfoObj?.ssid)
            val rssi = wifiInfoObj?.rssi ?: -100
            val signalLevel = WifiManager.calculateSignalLevel(rssi, 100)

            JSONObject().apply {
                put("ssid", ssid)
                put("signalStrength", rssi)
                put("signalLevel", signalLevel)
                put("connected", isConnected)
                put("linkSpeed", wifiInfoObj?.linkSpeed ?: 0)
                put("frequency", wifiInfoObj?.frequency ?: 0)
                put("ipAddress", getLocalIpAddress())
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("ssid", "")
                put("signalStrength", 0)
                put("signalLevel", 0)
                put("connected", false)
                put("linkSpeed", 0)
                put("frequency", 0)
                put("ipAddress", "0.0.0.0")
            }
        }
    }

    private fun getSsidSafe(rawSsid: String?): String {
        val ssid = rawSsid?.replace("\"", "")?.trim() ?: ""
        if (ssid.isNotEmpty() && ssid != "<unknown ssid>" && ssid != "0x") {
            return ssid
        }
        val hasLocationPermission = ContextCompat.checkSelfPermission(
            reactContext, Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val locationManager = reactContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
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

    private fun getLocalIpAddress(): String {
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val networkInterface = interfaces.nextElement()
                val addresses = networkInterface.inetAddresses
                while (addresses.hasMoreElements()) {
                    val address = addresses.nextElement()
                    if (!address.isLoopbackAddress && address is Inet4Address) {
                        return address.hostAddress ?: "0.0.0.0"
                    }
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get IP address", e)
        }
        return "0.0.0.0"
    }

    // ==================== Command Handler ====================

    /** Runs a natively-complete command for another native caller (MQTT), without the JS thread. */
    internal fun executeNative(command: String, params: JSONObject?): JSONObject =
        handleCommand(command, params, dispatchToJs = false)

    /**
     * @param dispatchToJs when false, the caller has no usable JS thread: only the
     *   natively-complete commands run, and anything else is refused with
     *   `nativelyHandled: false` so the caller can fall back to its own JS path.
     *   The REST/MQTT server calls this with the default and is unaffected.
     */
    private fun handleCommand(
        command: String,
        params: JSONObject?,
        dispatchToJs: Boolean = true,
    ): JSONObject {
        Log.d(TAG, "Handling command: $command")

        // Refuse before executing anything, so a command is never half-applied.
        if (!dispatchToJs && command !in NATIVELY_COMPLETE) {
            return JSONObject().apply {
                put("nativelyHandled", false)
                put("command", command)
            }
        }

        // Handle audio commands directly (don't need JS)
        when (command) {
            // `playSound` is the name ApiService/the cloud channel use for the same action.
            "audioPlay", "playSound" -> {
                val url = params?.optString("url", "")
                val loop = params?.optBoolean("loop", false) ?: false
                val volume = params?.optInt("volume", 50) ?: 50
                playAudio(url, loop, volume)
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "audioStop" -> {
                stopAudio()
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "audioBeep" -> {
                playBeep()
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "screenOn" -> {
                turnScreenOn()
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "screenOff" -> {
                turnScreenOff()
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "wake" -> {
                // Wake must also turn on the physical screen (after lockNow)
                turnScreenOn()
                // Also send to JS to deactivate screensaver overlay
                sendEvent("onApiCommand", Arguments.createMap().apply {
                    putString("command", "wake")
                    putString("params", "{}")
                })
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "autoBrightnessEnable" -> {
                val min = params?.optInt("min", 10) ?: 10
                val max = params?.optInt("max", 100) ?: 100
                // The offset is optional: without it the app keeps the current one
                val offset = if (params?.has("offset") == true) params.optInt("offset") else null
                // Send to JS for handling
                sendEvent("onApiCommand", Arguments.createMap().apply {
                    putString("command", "autoBrightnessEnable")
                    putString("params", JSONObject().apply {
                        put("min", min)
                        put("max", max)
                        offset?.let { put("offset", it) }
                    }.toString())
                })
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                    put("min", min)
                    put("max", max)
                    offset?.let { put("offset", it) }
                }
            }
            "autoBrightnessDisable" -> {
                sendEvent("onApiCommand", Arguments.createMap().apply {
                    putString("command", "autoBrightnessDisable")
                    putString("params", "{}")
                })
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "getAutoBrightness" -> {
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                    put("autoBrightness", JSONObject().apply {
                        put("enabled", jsAutoBrightnessEnabled)
                        put("min", jsAutoBrightnessMin)
                        put("max", jsAutoBrightnessMax)
                        put("currentLightLevel", sensors.light)
                    })
                }
            }
            "cameraList" -> {
                val cameras = cameraPhotoModule?.getAvailableCameras() ?: emptyList()
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                    put("cameras", org.json.JSONArray().apply {
                        cameras.forEach { cam ->
                            put(JSONObject().apply {
                                put("id", cam["id"])
                                put("facing", cam["facing"])
                                put("maxWidth", cam["maxWidth"])
                                put("maxHeight", cam["maxHeight"])
                            })
                        }
                    })
                }
            }
            // #149: POST /api/url with an intent: URI. Native, so the REST answer can say
            // whether the app started (or why not); the fallback URL is loaded by the caller.
            IntentUriLauncher.COMMAND -> {
                val uri = params?.optString("uri", "") ?: ""
                return IntentUriLauncher.open(reactContext, uri, IntentUriLauncher.Source.REMOTE)
            }
            "reboot" -> {
                return try {
                    val dpm = reactContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as android.app.admin.DevicePolicyManager
                    val adminComponent = android.content.ComponentName(reactContext, DeviceAdminReceiver::class.java)
                    if (dpm.isDeviceOwnerApp(reactContext.packageName)) {
                        Log.d(TAG, "Rebooting device via Device Owner API")
                        dpm.reboot(adminComponent)
                        JSONObject().apply {
                            put("executed", true)
                            put("command", command)
                        }
                    } else {
                        Log.w(TAG, "Reboot failed: not Device Owner")
                        JSONObject().apply {
                            put("executed", false)
                            put("command", command)
                            put("error", "Reboot requires Device Owner mode")
                        }
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Reboot failed: ${e.message}")
                    JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Reboot failed: ${e.message}")
                    }
                }
            }
            "tts" -> {
                val text = params?.optString("text", "") ?: ""
                val language = params?.optString("language", "") ?: ""
                val voice = params?.optString("voice", "") ?: ""
                if (text.isNotEmpty()) {
                    speakText(text, language.ifEmpty { null }, voice.ifEmpty { null })
                    return JSONObject().apply {
                        put("executed", true)
                        put("command", command)
                    }
                } else {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Text is required")
                    }
                }
            }
            "clearCache" -> {
                clearWebViewCache()
                // Also send to JS to reload the WebView
                sendEvent("onApiCommand", Arguments.createMap().apply {
                    putString("command", "clearCache")
                    putString("params", "{}")
                })
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "lockDevice" -> {
                return try {
                    val dpm = reactContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as android.app.admin.DevicePolicyManager
                    val adminComp = android.content.ComponentName(reactContext, DeviceAdminReceiver::class.java)
                    if (dpm.isDeviceOwnerApp(reactContext.packageName) || dpm.isAdminActive(adminComp)) {
                        dpm.lockNow()
                        val method = if (dpm.isDeviceOwnerApp(reactContext.packageName)) "DeviceOwner" else "DeviceAdmin"
                        Log.d(TAG, "Device locked via $method lockNow()")
                        JSONObject().apply {
                            put("executed", true)
                            put("command", command)
                            put("method", method)
                        }
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && FreeKioskAccessibilityService.isRunning()) {
                        // AccessibilityService fallback (API 28+)
                        val ok = FreeKioskAccessibilityService.performAction(AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN)
                        if (ok) {
                            Log.d(TAG, "Device locked via AccessibilityService GLOBAL_ACTION_LOCK_SCREEN")
                            JSONObject().apply {
                                put("executed", true)
                                put("command", command)
                                put("method", "AccessibilityService")
                            }
                        } else {
                            JSONObject().apply {
                                put("executed", false)
                                put("command", command)
                                put("error", "GLOBAL_ACTION_LOCK_SCREEN failed")
                            }
                        }
                    } else {
                        Log.w(TAG, "Lock device failed: not Device Owner and no AccessibilityService")
                        JSONObject().apply {
                            put("executed", false)
                            put("command", command)
                            put("error", "Lock device requires Device Owner mode or AccessibilityService (API 28+)")
                        }
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Lock device failed: ${e.message}")
                    JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Lock device failed: ${e.message}")
                    }
                }
            }
            "restartUi" -> {
                // Restart the React Native activity to refresh the UI
                UiThreadUtil.runOnUiThread {
                    try {
                        val activity = reactContext.currentActivity
                        if (activity != null) {
                            activity.recreate()
                            Log.d(TAG, "UI restarted via activity.recreate()")
                        } else {
                            Log.w(TAG, "Cannot restart UI: activity is null")
                        }
                    } catch (e: Exception) {
                        Log.e(TAG, "Failed to restart UI: ${e.message}")
                    }
                }
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
            "remoteKey" -> {
                val key = params?.optString("key", "") ?: ""
                if (key.isEmpty()) {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Key name is required")
                    }
                }
                val keyCode = when (key.lowercase()) {
                    "up" -> KeyEvent.KEYCODE_DPAD_UP
                    "down" -> KeyEvent.KEYCODE_DPAD_DOWN
                    "left" -> KeyEvent.KEYCODE_DPAD_LEFT
                    "right" -> KeyEvent.KEYCODE_DPAD_RIGHT
                    "select", "center", "enter" -> KeyEvent.KEYCODE_DPAD_CENTER
                    "back" -> KeyEvent.KEYCODE_BACK
                    "home" -> KeyEvent.KEYCODE_HOME
                    "menu" -> KeyEvent.KEYCODE_MENU
                    "playpause" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                    "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
                    "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
                    "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
                    "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
                    "previous" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
                    "volumeup" -> KeyEvent.KEYCODE_VOLUME_UP
                    "volumedown" -> KeyEvent.KEYCODE_VOLUME_DOWN
                    "mute" -> KeyEvent.KEYCODE_VOLUME_MUTE
                    else -> null
                }
                if (keyCode == null) {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Unknown remote key: $key. Use up, down, left, right, select, back, home, menu, playpause, play, pause, stop, next, previous, volumeup, volumedown, mute")
                    }
                }
                // Home is a system action: without the AccessibilityService the key only reaches
                // FreeKiosk's own Activity, where it does nothing. Say so instead of reporting success (#379).
                if (keyCode == KeyEvent.KEYCODE_HOME && !FreeKioskAccessibilityService.isRunning()) {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("key", key)
                        put("error", "Home needs the FreeKiosk accessibility service, which is not running. It is not part of the cloud (QR setup) and Play Store builds; on the GitHub APK, enable it in Settings > Accessibility.")
                    }
                }
                dispatchKeyDown(keyCode)
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                    put("key", key)
                    put("keyCode", keyCode)
                }
            }
            "keyboardKey" -> {
                val key = params?.optString("key", "") ?: ""
                if (key.isEmpty()) {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Key name is required")
                    }
                }
                val keyCode = mapKeyNameToKeyCode(key.lowercase())
                if (keyCode == null) {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Unknown key: $key. Use a-z, 0-9, f1-f12, space, tab, enter, escape, backspace, delete, etc.")
                    }
                }
                dispatchKeyDown(keyCode)
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                    put("key", key)
                    put("keyCode", keyCode)
                }
            }
            "keyboardCombo" -> {
                val map = params?.optString("map", "") ?: ""
                if (map.isEmpty()) {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Key combination (map) is required, e.g. ctrl+c, alt+f4, ctrl+shift+a")
                    }
                }
                return sendKeyboardCombo(map)
            }
            "keyboardText" -> {
                val text = params?.optString("text", "") ?: ""
                if (text.isEmpty()) {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", command)
                        put("error", "Text is required")
                    }
                }
                return sendKeyboardText(text)
            }
            "getLocation" -> {
                return getLocationInfo()
            }
            "openSettings" -> {
                // KioskScreen opens the PIN screen. Behind an external app its JS thread is
                // frozen, so bring FreeKiosk forward first, as setMode does below; then on to JS.
                if (!isAppInForeground()) {
                    MainActivity.blockAutoRelaunch = true
                    bringAppToFront()
                }
            }
            "setMode" -> {
                // #209: The actual mode switch runs in the JS onSetMode handler, but when
                // FreeKiosk is backgrounded behind an external app the JS thread is frozen,
                // so a REST/MQTT setMode returned success while nothing happened on screen
                // until the user manually brought FreeKiosk forward (home/back). When switching
                // to a foreground mode (webview / media_player) we bring FreeKiosk to the front
                // from native code here so the JS thread resumes and completes the switch. We
                // set blockAutoRelaunch first so MainActivity.onResume does NOT take the
                // involuntary-return fast-path and relaunch the external app we are leaving
                // (the "app relaunches after switching to webview" report). The JS AppState
                // handler consumes and clears the flag. Switching TO external_app is unchanged:
                // loadSettings() re-launches the app over us as before.
                val targetMode = params?.optString("mode", "") ?: ""
                // Only intervene when FreeKiosk is actually backgrounded (behind an external
                // app): that is the only case where the JS handler is frozen and where an
                // involuntary-return relaunch could fire. When already in the foreground the JS
                // handler runs normally and does its own bringToFront, so we do nothing here
                // (and never leave a stale blockAutoRelaunch flag set).
                if ((targetMode == "webview" || targetMode == "media_player") && !isAppInForeground()) {
                    MainActivity.blockAutoRelaunch = true
                    bringAppToFront()
                }
                sendEvent("onApiCommand", Arguments.createMap().apply {
                    putString("command", command)
                    putString("params", params?.toString() ?: "{}")
                })
                return JSONObject().apply {
                    put("executed", true)
                    put("command", command)
                }
            }
        }

        // Send other commands to JS side
        sendEvent("onApiCommand", Arguments.createMap().apply {
            putString("command", command)
            putString("params", params?.toString() ?: "{}")
        })
        
        return JSONObject().apply {
            put("executed", true)
            put("command", command)
        }
    }

    private fun sendEvent(eventName: String, params: WritableMap) {
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, params)
    }

    // ==================== Camera stream arbitration ====================

    /**
     * Whether motion detection may currently be holding the camera: it runs continuously in
     * always-on mode, and during the screensaver otherwise.
     */
    private fun jsMotionActive(): Boolean = jsMotionAlwaysOn || jsScreensaverActive

    /**
     * Same thresholds as MotionDetector on the JS side, so switching between the two detection
     * paths does not change how sensitive the kiosk feels.
     */
    private fun motionThresholdForSensitivity(): Double = when (jsMotionSensitivity) {
        "low" -> 0.15
        "high" -> 0.04
        else -> 0.08
    }

    /**
     * Tell JS that a camera stream started or stopped, so MotionDetector can release the
     * camera and pick it up again afterwards.
     */
    private fun emitCameraStreamState(streaming: Boolean) {
        Log.i(TAG, "Camera stream state: streaming=$streaming")
        sendEvent("onCameraStreamState", Arguments.createMap().apply {
            putBoolean("streaming", streaming)
        })
    }

    /**
     * #209: Bring FreeKiosk's MainActivity to the foreground from native code. Used when a
     * REST/MQTT setMode switches away from an external app while the JS thread is frozen in
     * the background. Same REORDER_TO_FRONT pattern as BackgroundAppMonitorService, so the
     * activity is reused (not recreated) and no WebView state is lost.
     */
    private fun bringAppToFront() {
        try {
            val intent = Intent(reactContext, MainActivity::class.java).apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
                )
            }
            reactContext.startActivity(intent)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to bring app to front: ${e.message}")
        }
    }

    /**
     * #209: True when FreeKiosk itself is the current foreground app. Used to skip the native
     * bring-to-front (and the blockAutoRelaunch guard) when it is not needed. Returns false on
     * error so we still perform the switch-assist rather than silently doing nothing.
     */
    private fun isAppInForeground(): Boolean {
        return try {
            val am = reactContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            @Suppress("DEPRECATION")
            am.runningAppProcesses?.any {
                it.processName == reactContext.packageName &&
                    it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
            } ?: false
        } catch (e: Exception) {
            false
        }
    }

    // ==================== JS Interface for Status Updates ====================

    /**
     * Whether a camera stream is currently running. JS state is lost whenever the kiosk screen
     * remounts, so it must be able to ask the native side for the truth — otherwise motion
     * detection restarts and steals the camera from a live stream.
     */
    /**
     * Apply the live stream settings. Streaming stays refused until this is called with
     * `enabled: true`, so the endpoint is opt-in like the rest of the camera features.
     * Disabling it also drops any viewer currently connected.
     */
    @ReactMethod
    fun updateCameraStreamSettings(configMap: ReadableMap, promise: Promise) {
        try {
            val manager = cameraStreamManager
            if (manager == null) {
                promise.resolve(false)
                return
            }

            val enabled = if (configMap.hasKey("enabled")) configMap.getBoolean("enabled") else false
            val wasEnabled = manager.enabled
            manager.enabled = enabled
            if (configMap.hasKey("camera")) {
                manager.defaultFacing = configMap.getString("camera") ?: "front"
            }
            if (configMap.hasKey("fps")) manager.defaultFps = configMap.getInt("fps")
            if (configMap.hasKey("quality")) manager.defaultQuality = configMap.getInt("quality")
            if (configMap.hasKey("width")) manager.defaultWidth = configMap.getInt("width")
            if (configMap.hasKey("rotate")) {
                val rotate = configMap.getInt("rotate")
                manager.defaultRotate = if (rotate < 0) null else rotate
            }

            if (wasEnabled && !enabled) {
                Log.i(TAG, "Camera streaming disabled, dropping viewers")
                manager.stopAll()
            }

            Log.i(
                TAG,
                "Camera stream settings: enabled=$enabled, camera=${manager.defaultFacing}, " +
                    "fps=${manager.defaultFps}, quality=${manager.defaultQuality}, " +
                    "width=${manager.defaultWidth}, rotate=${manager.defaultRotate ?: "auto"}"
            )
            promise.resolve(true)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to update camera stream settings", e)
            promise.reject("UPDATE_ERROR", e.message)
        }
    }

    @ReactMethod
    fun isCameraStreaming(promise: Promise) {
        promise.resolve(cameraStreamManager?.isStreaming == true)
    }

    @ReactMethod
    fun updateStatus(statusJson: String) {
        // Parse status from JS and update local variables
        try {
            val status = JSONObject(statusJson)
            if (status.has("currentUrl")) jsCurrentUrl = status.getString("currentUrl")
            if (status.has("canGoBack")) jsCanGoBack = status.getBoolean("canGoBack")
            if (status.has("loading")) jsLoading = status.getBoolean("loading")
            if (status.has("brightness")) jsBrightness = status.getInt("brightness")
            if (status.has("screensaverActive")) jsScreensaverActive = status.getBoolean("screensaverActive")
            if (status.has("kioskMode")) jsKioskMode = status.getBoolean("kioskMode")
            if (status.has("rotationEnabled")) jsRotationEnabled = status.getBoolean("rotationEnabled")
            if (status.has("rotationInterval")) jsRotationInterval = status.getInt("rotationInterval")
            if (status.has("rotationCurrentIndex")) jsRotationCurrentIndex = status.getInt("rotationCurrentIndex")
            if (status.has("rotationUrls")) {
                val urlsArray = status.getJSONArray("rotationUrls")
                jsRotationUrls = (0 until urlsArray.length()).map { urlsArray.getString(it) }
            }
            // Auto-brightness status
            if (status.has("autoBrightnessEnabled")) jsAutoBrightnessEnabled = status.getBoolean("autoBrightnessEnabled")
            if (status.has("autoBrightnessMin")) jsAutoBrightnessMin = status.getInt("autoBrightnessMin")
            if (status.has("autoBrightnessMax")) jsAutoBrightnessMax = status.getInt("autoBrightnessMax")
            // Tells the stream manager whether motion detection may be holding the camera,
            // and how sensitive the stream-based detection should be
            if (status.has("motionAlwaysOn")) jsMotionAlwaysOn = status.getBoolean("motionAlwaysOn")
            if (status.has("motionSensitivity")) {
                jsMotionSensitivity = status.getString("motionSensitivity")
                cameraStreamManager?.motionThreshold = motionThresholdForSensitivity()
            }
            Log.d(TAG, "Status updated: url=$jsCurrentUrl, screensaver=$jsScreensaverActive, rotation=$jsRotationEnabled, autoBrightness=$jsAutoBrightnessEnabled")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to parse status update from JS", e)
        }
    }

    /**
     * Run a command through the native handler only, never touching the JS thread.
     *
     * This exists for the cloud command channel, which until now dispatched everything
     * through ApiService.executeAction, i.e. through callbacks registered by KioskScreen.
     * That made a cloud `reboot` strictly less reliable than the same command over the
     * local REST API, which has always taken this native path.
     *
     * Resolves a JSON string. `nativelyHandled: false` means the command needs JS, and
     * the caller should fall back to its normal path.
     */
    @ReactMethod
    fun executeNativeCommand(command: String, paramsJson: String?, promise: Promise) {
        try {
            val params = if (paramsJson.isNullOrBlank()) JSONObject() else JSONObject(paramsJson)
            val result = handleCommand(command, params, dispatchToJs = false)
            promise.resolve(result.toString())
        } catch (e: Exception) {
            Log.e(TAG, "executeNativeCommand failed for $command: ${e.message}")
            promise.reject("NATIVE_COMMAND_FAILED", e.message ?: "Unknown error")
        }
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for RN event emitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for RN event emitter
    }
    @ReactMethod
    fun setVolume(value: Int, promise: Promise) {
        try {
            val audioManager =
                reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager

            val maxVolume =
                audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)

            val mode =
                VolumePolicy.readAsyncStorageValue(
                    reactContext,
                    "@kiosk_volume_control_mode",
                    "normal"
                )

            // Locked mode: prevent remote volume changes.
            if (mode == "locked") {
                Log.d(TAG, "Remote volume change blocked: locked mode")
                promise.resolve(false)
                return
            }

            var targetVolume =
                (value.coerceIn(0, 100) * maxVolume / 100).coerceIn(0, maxVolume)

            // Minimum mode: enforce the configured minimum.
            if (mode == "minimum") {
                val minimumPercent = VolumePolicy.readAsyncStorageValue(
                    reactContext,
                    "@kiosk_volume_minimum_percent",
                    "20"
                ).toIntOrNull()?.coerceIn(0, 100) ?: 20
                val minimumRaw = VolumePolicy.minimumRawVolume(maxVolume, minimumPercent)

                targetVolume = maxOf(targetVolume, minimumRaw)
            }

            audioManager.setStreamVolume(
                AudioManager.STREAM_MUSIC,
                targetVolume,
                0
            )

            Log.d(TAG, "Volume set to $value% (raw: $targetVolume/$maxVolume)")
            promise.resolve(true)

        } catch (e: Exception) {
            Log.e(TAG, "Failed to set volume", e)
            promise.reject("VOLUME_ERROR", e.message)
        }
    }
    @ReactMethod
    fun getVolume(promise: Promise) {
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val currentVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
            val maxVolume = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val volumePercent = (currentVolume * 100) / maxVolume
            Log.d(TAG, "Current volume: $volumePercent% (raw: $currentVolume/$maxVolume)")
            promise.resolve(volumePercent)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get volume: ${e.message}")
            promise.reject("ERROR", "Failed to get volume: ${e.message}")
        }
    }

    @ReactMethod
    fun showToast(message: String, promise: Promise) {
        try {
            UiThreadUtil.runOnUiThread {
                Toast.makeText(reactContext, message, Toast.LENGTH_LONG).show()
            }
            promise.resolve(true)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to show toast", e)
            promise.reject("TOAST_ERROR", e.message)
        }
    }

    /**
     * Return the list of available TTS voices as a JSON array.
     * Called by the WebView speechSynthesis polyfill to populate getVoices().
     */
    @ReactMethod
    fun getTtsVoices(promise: Promise) {
        // Binds the engine on the first call and answers once it is up
        tts.use { engine ->
            try {
                if (engine != null && ttsVoicesCache.isEmpty()) cacheTtsVoices(engine)
                val voices = Arguments.createArray()
                for (voice in ttsVoicesCache) {
                    val v = Arguments.createMap()
                    v.putString("name", voice["name"] ?: "")
                    v.putString("lang", voice["lang"] ?: "")
                    v.putString("voiceUri", voice["voiceUri"] ?: "")
                    v.putBoolean("localService", voice["localService"] == "true")
                    v.putBoolean("default", voice["default"] == "true")
                    voices.pushMap(v)
                }
                promise.resolve(voices)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to get TTS voices: ${e.message}")
                promise.reject("TTS_ERROR", e.message)
            }
        }
    }

    /**
     * Speak text using the native Android TTS engine.
     * Exposed as a @ReactMethod so the WebView speechSynthesis polyfill can call it
     * via NativeModules.HttpServerModule.speak() from React Native.
     * @param voiceUri optional voice name to use (from getTtsVoices)
     */
    @ReactMethod
    fun speak(text: String, language: String, voiceUri: String, promise: Promise) {
        try {
            val lang = if (language.isNotEmpty()) language else null
            val voice = if (voiceUri.isNotEmpty() && voiceUri != "default") voiceUri else null
            speakText(text, lang, voice)
            promise.resolve(true)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to speak text", e)
            promise.reject("TTS_ERROR", e.message)
        }
    }

    /**
     * Stop any ongoing TTS playback.
     * Used by the WebView speechSynthesis polyfill for cancel().
     */
    @ReactMethod
    fun stopSpeaking(promise: Promise) {
        try {
            tts.stop()
            promise.resolve(true)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop speaking", e)
            promise.reject("TTS_ERROR", e.message)
        }
    }

    private fun getStorageInfo(): JSONObject {
        return try {
            val stat = StatFs(Environment.getDataDirectory().path)
            val blockSize = stat.blockSizeLong
            val totalBlocks = stat.blockCountLong
            val availableBlocks = stat.availableBlocksLong
            
            val totalBytes = totalBlocks * blockSize
            val availableBytes = availableBlocks * blockSize
            val usedBytes = totalBytes - availableBytes
            
            JSONObject().apply {
                put("totalMB", totalBytes / (1024 * 1024))
                put("availableMB", availableBytes / (1024 * 1024))
                put("usedMB", usedBytes / (1024 * 1024))
                put("usedPercent", ((usedBytes.toDouble() / totalBytes) * 100).toInt())
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get storage info", e)
            JSONObject().apply {
                put("totalMB", 0)
                put("availableMB", 0)
                put("usedMB", 0)
                put("usedPercent", 0)
            }
        }
    }

    private fun getMemoryInfo(): JSONObject {
        return try {
            val activityManager = reactContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val memInfo = ActivityManager.MemoryInfo()
            activityManager.getMemoryInfo(memInfo)
            
            val totalMB = memInfo.totalMem / (1024 * 1024)
            val availableMB = memInfo.availMem / (1024 * 1024)
            val usedMB = totalMB - availableMB
            
            JSONObject().apply {
                put("totalMB", totalMB)
                put("availableMB", availableMB)
                put("usedMB", usedMB)
                put("usedPercent", ((usedMB.toDouble() / totalMB) * 100).toInt())
                put("lowMemory", memInfo.lowMemory)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get memory info", e)
            JSONObject().apply {
                put("totalMB", 0)
                put("availableMB", 0)
                put("usedMB", 0)
                put("usedPercent", 0)
                put("lowMemory", false)
            }
        }
    }

    // ==================== Audio Methods ====================

    private fun playAudio(url: String?, loop: Boolean, volume: Int) {
        try {
            stopAudio()
            
            if (url.isNullOrEmpty()) {
                Log.w(TAG, "No URL provided for audio playback")
                return
            }
            
            mediaPlayer = MediaPlayer().apply {
                setDataSource(url)
                isLooping = loop
                setVolume(volume / 100f, volume / 100f)
                prepareAsync()
                setOnPreparedListener { start() }
                setOnErrorListener { _, what, extra ->
                    Log.e(TAG, "MediaPlayer error: $what, $extra")
                    true
                }
            }
            Log.d(TAG, "Playing audio: $url, loop=$loop, volume=$volume")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to play audio", e)
        }
    }

    private fun stopAudio() {
        try {
            mediaPlayer?.apply {
                if (isPlaying) stop()
                release()
            }
            mediaPlayer = null
            Log.d(TAG, "Audio stopped")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop audio", e)
        }
    }

    private fun playBeep() {
        Thread {
            try {
                // Generate a 440Hz beep (note A) for 200ms on MUSIC stream
                val sampleRate = 44100
                val durationMs = 200
                val numSamples = sampleRate * durationMs / 1000
                val samples = ShortArray(numSamples)
                val freqHz = 440.0 // Note A4
                
                // Generate sine wave
                for (i in 0 until numSamples) {
                    val angle = 2.0 * Math.PI * i * freqHz / sampleRate
                    samples[i] = (Math.sin(angle) * Short.MAX_VALUE * 0.3).toInt().toShort() // 30% volume
                }
                
                val audioTrack = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setSampleRate(sampleRate)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build()
                    )
                    .setBufferSizeInBytes(samples.size * 2)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build()
                
                audioTrack.write(samples, 0, samples.size)
                audioTrack.play()
                
                // Wait for playback to finish then release
                Thread.sleep(durationMs.toLong() + 50)
                audioTrack.stop()
                audioTrack.release()
                
                Log.d(TAG, "Beep played (440Hz tone)")
            } catch (e: Exception) {
                Log.e(TAG, "Failed to play beep", e)
            }
        }.start()
    }

    // ==================== Screen Control Methods ====================

    private fun turnScreenOn() = ScreenController.turnScreenOn(reactContext)

    private fun turnScreenOff() = ScreenController.turnScreenOff(reactContext)

    // ==================== Text-to-Speech ====================

    /**
     * Detect the best locale for the given text based on Unicode script analysis.
     * Checks the dominant script in the text and returns the appropriate Locale.
     */
    private fun detectLocaleForText(text: String): Locale {
        var cjkCount = 0
        var koreanCount = 0
        var japaneseCount = 0
        var arabicCount = 0
        var thaiCount = 0
        var devanagariCount = 0
        var cyrillicCount = 0
        var latinCount = 0
        var totalLetters = 0

        for (char in text) {
            if (!Character.isLetterOrDigit(char)) continue
            totalLetters++
            when {
                // Korean Hangul
                char in '\uAC00'..'\uD7AF' || char in '\u1100'..'\u11FF' || char in '\u3130'..'\u318F' -> koreanCount++
                // Japanese Hiragana + Katakana
                char in '\u3040'..'\u309F' || char in '\u30A0'..'\u30FF' -> japaneseCount++
                // CJK Unified Ideographs (Chinese/Japanese Kanji)
                char in '\u4E00'..'\u9FFF' || char in '\u3400'..'\u4DBF' || char in '\uF900'..'\uFAFF' -> cjkCount++
                // Arabic
                char in '\u0600'..'\u06FF' || char in '\u0750'..'\u077F' -> arabicCount++
                // Thai
                char in '\u0E00'..'\u0E7F' -> thaiCount++
                // Devanagari (Hindi)
                char in '\u0900'..'\u097F' -> devanagariCount++
                // Cyrillic
                char in '\u0400'..'\u04FF' -> cyrillicCount++
                // Latin
                char in 'A'..'Z' || char in 'a'..'z' || char in '\u00C0'..'\u024F' -> latinCount++
            }
        }

        if (totalLetters == 0) return Locale.getDefault()

        // Find the dominant non-Latin script
        val scriptCounts = mapOf(
            "korean" to koreanCount,
            "japanese" to japaneseCount,
            "cjk" to cjkCount,
            "arabic" to arabicCount,
            "thai" to thaiCount,
            "devanagari" to devanagariCount,
            "cyrillic" to cyrillicCount
        )
        val dominant = scriptCounts.maxByOrNull { it.value }

        // If any non-Latin script is present, use that language
        if (dominant != null && dominant.value > 0) {
            return when (dominant.key) {
                "korean" -> Locale.KOREAN
                "japanese" -> Locale.JAPANESE
                "cjk" -> Locale.SIMPLIFIED_CHINESE
                "arabic" -> Locale("ar")
                "thai" -> Locale("th")
                "devanagari" -> Locale("hi")
                "cyrillic" -> Locale("ru")
                else -> Locale.getDefault()
            }
        }

        // All Latin — use device default locale
        return Locale.getDefault()
    }

    /**
     * Parse a language string (e.g. "zh-CN", "en", "fr-FR") into a Locale.
     * Uses Locale.forLanguageTag() for proper BCP 47 handling, with a manual
     * split fallback for older Android versions or non-standard tags.
     */
    private fun parseLocale(language: String): Locale {
        val tag = language.replace("_", "-")
        return try {
            val locale = Locale.forLanguageTag(tag)
            // forLanguageTag returns und (undetermined) for unknown tags — fall back in that case
            if (locale.language.isNotEmpty() && locale.language != "und") locale
            else {
                val parts = tag.split("-")
                when (parts.size) {
                    1 -> Locale(parts[0])
                    2 -> Locale(parts[0], parts[1])
                    else -> Locale(parts[0], parts[1], parts[2])
                }
            }
        } catch (e: Exception) {
            val parts = tag.split("-")
            when (parts.size) {
                1 -> Locale(parts[0])
                2 -> Locale(parts[0], parts[1])
                else -> Locale(parts[0], parts[1], parts[2])
            }
        }
    }

    private fun speakText(text: String, language: String? = null, voiceName: String? = null) {
        // Binds the engine on first use; the text waits until it is up instead of being lost
        tts.use { engine ->
            if (engine == null) {
                Log.w(TAG, "TTS unavailable, dropping: $text")
                return@use
            }
            try {
                // If a specific voice name is requested, try to find and set it
                var voiceSet = false
                if (!voiceName.isNullOrEmpty()) {
                    val matchingVoice = engine.voices?.find { it.name == voiceName }
                    if (matchingVoice != null) {
                        val setResult = engine.setVoice(matchingVoice)
                        voiceSet = true
                        Log.d(TAG, "TTS set voice: $voiceName (result=$setResult)")
                    } else {
                        Log.w(TAG, "TTS voice not found: $voiceName, using locale-based selection")
                    }
                }

                // No voice set: pick one by locale. This used to check `voice == null`, which
                // is practically never true, so a voice that was not found skipped it.
                if (!voiceSet) {
                    val targetLocale = if (!language.isNullOrEmpty()) {
                        parseLocale(language)
                    } else {
                        detectLocaleForText(text)
                    }

                    val result = engine.setLanguage(targetLocale)
                    if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) {
                        Log.w(TAG, "TTS language not supported: $targetLocale, falling back to default")
                        engine.setLanguage(Locale.getDefault())
                    } else {
                        Log.d(TAG, "TTS language set to: $targetLocale")
                    }
                }

                engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "freekiosk_tts_${System.currentTimeMillis()}")
                Log.d(TAG, "TTS speaking: $text (voice=$voiceName)")
            } catch (e: Exception) {
                Log.e(TAG, "TTS speak failed: ${e.message}")
            }
        }
    }

    // ==================== Key Dispatch Helpers ====================

    /**
     * Dispatch a simple key press (DOWN + UP) via the current Activity.
     * Works on all ROMs including e/OS, LineageOS, CalyxOS, GrapheneOS.
     * No Instrumentation / INJECT_EVENTS permission needed.
     */
    private fun dispatchKeyDown(keyCode: Int) {
        // Try AccessibilityService first (works cross-app on all ROMs)
        if (FreeKioskAccessibilityService.isRunning()) {
            FreeKioskAccessibilityService.sendKey(keyCode)
            return
        }
        // Fallback to Activity dispatchKeyEvent (works only in FreeKiosk's own Activity)
        UiThreadUtil.runOnUiThread {
            try {
                val activity = reactContext.currentActivity
                if (activity != null) {
                    activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
                    activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
                    Log.d(TAG, "Dispatched key via activity: $keyCode")
                } else {
                    Log.e(TAG, "Cannot dispatch key: no activity and AccessibilityService not running")
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to dispatch key: ${e.message}")
            }
        }
    }

    /**
     * Dispatch a key press with modifier meta state (e.g., Ctrl+C, Alt+F4).
     * Constructs full KeyEvent with meta flags and dispatches via Activity.
     */
    private fun dispatchKeyWithMeta(keyCode: Int, metaState: Int) {
        // Try AccessibilityService first (works cross-app on all ROMs)
        if (FreeKioskAccessibilityService.isRunning()) {
            FreeKioskAccessibilityService.sendKeyWithMeta(keyCode, metaState)
            return
        }
        // Fallback to Activity dispatchKeyEvent (works only in FreeKiosk's own Activity)
        UiThreadUtil.runOnUiThread {
            try {
                val activity = reactContext.currentActivity
                if (activity != null) {
                    val now = android.os.SystemClock.uptimeMillis()
                    val downEvent = KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0, metaState)
                    val upEvent = KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0, metaState)
                    activity.dispatchKeyEvent(downEvent)
                    activity.dispatchKeyEvent(upEvent)
                    Log.d(TAG, "Dispatched key combo via activity: keyCode=$keyCode, metaState=$metaState")
                } else {
                    Log.e(TAG, "Cannot dispatch key combo: no activity and AccessibilityService not running")
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to dispatch key combo: ${e.message}")
            }
        }
    }

    // ==================== Keyboard Key Mapping ====================

    /**
     * Map a key name (string) to an Android KeyEvent keycode.
     * Supports: single characters (a-z, 0-9, symbols), named keys (space, tab, enter, etc.),
     * function keys (f1-f12), navigation, media keys, and modifiers.
     */
    private fun mapKeyNameToKeyCode(key: String): Int? {
        // Single character keys
        if (key.length == 1) {
            val char = key[0]
            return when {
                char in 'a'..'z' -> KeyEvent.KEYCODE_A + (char - 'a')
                char in '0'..'9' -> KeyEvent.KEYCODE_0 + (char - '0')
                char == ' ' -> KeyEvent.KEYCODE_SPACE
                char == '.' -> KeyEvent.KEYCODE_PERIOD
                char == ',' -> KeyEvent.KEYCODE_COMMA
                char == '-' -> KeyEvent.KEYCODE_MINUS
                char == '=' -> KeyEvent.KEYCODE_EQUALS
                char == '+' -> KeyEvent.KEYCODE_PLUS
                char == '[' -> KeyEvent.KEYCODE_LEFT_BRACKET
                char == ']' -> KeyEvent.KEYCODE_RIGHT_BRACKET
                char == '\\' -> KeyEvent.KEYCODE_BACKSLASH
                char == '/' -> KeyEvent.KEYCODE_SLASH
                char == ';' -> KeyEvent.KEYCODE_SEMICOLON
                char == '\'' -> KeyEvent.KEYCODE_APOSTROPHE
                char == '`' -> KeyEvent.KEYCODE_GRAVE
                char == '@' -> KeyEvent.KEYCODE_AT
                char == '#' -> KeyEvent.KEYCODE_POUND
                char == '*' -> KeyEvent.KEYCODE_STAR
                char == '\t' -> KeyEvent.KEYCODE_TAB
                char == '\n' -> KeyEvent.KEYCODE_ENTER
                else -> null
            }
        }

        // Named keys
        return when (key) {
            // Whitespace / editing
            "space" -> KeyEvent.KEYCODE_SPACE
            "tab" -> KeyEvent.KEYCODE_TAB
            "enter", "return" -> KeyEvent.KEYCODE_ENTER
            "escape", "esc" -> KeyEvent.KEYCODE_ESCAPE
            "backspace" -> KeyEvent.KEYCODE_DEL
            "delete", "del" -> KeyEvent.KEYCODE_FORWARD_DEL
            "insert", "ins" -> KeyEvent.KEYCODE_INSERT

            // Cursor / navigation (keyboard Home/End, not Android Home button)
            "up" -> KeyEvent.KEYCODE_DPAD_UP
            "down" -> KeyEvent.KEYCODE_DPAD_DOWN
            "left" -> KeyEvent.KEYCODE_DPAD_LEFT
            "right" -> KeyEvent.KEYCODE_DPAD_RIGHT
            "home" -> KeyEvent.KEYCODE_MOVE_HOME
            "end" -> KeyEvent.KEYCODE_MOVE_END
            "pageup" -> KeyEvent.KEYCODE_PAGE_UP
            "pagedown" -> KeyEvent.KEYCODE_PAGE_DOWN

            // Function keys
            "f1" -> KeyEvent.KEYCODE_F1
            "f2" -> KeyEvent.KEYCODE_F2
            "f3" -> KeyEvent.KEYCODE_F3
            "f4" -> KeyEvent.KEYCODE_F4
            "f5" -> KeyEvent.KEYCODE_F5
            "f6" -> KeyEvent.KEYCODE_F6
            "f7" -> KeyEvent.KEYCODE_F7
            "f8" -> KeyEvent.KEYCODE_F8
            "f9" -> KeyEvent.KEYCODE_F9
            "f10" -> KeyEvent.KEYCODE_F10
            "f11" -> KeyEvent.KEYCODE_F11
            "f12" -> KeyEvent.KEYCODE_F12

            // Toggle keys
            "capslock" -> KeyEvent.KEYCODE_CAPS_LOCK
            "numlock" -> KeyEvent.KEYCODE_NUM_LOCK
            "scrolllock" -> KeyEvent.KEYCODE_SCROLL_LOCK

            // Modifier keys (as standalone presses)
            "shift" -> KeyEvent.KEYCODE_SHIFT_LEFT
            "ctrl", "control" -> KeyEvent.KEYCODE_CTRL_LEFT
            "alt" -> KeyEvent.KEYCODE_ALT_LEFT
            "meta", "win", "cmd", "command" -> KeyEvent.KEYCODE_META_LEFT

            // Media keys
            "playpause" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
            "next", "nexttrack" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "previous", "prevtrack" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            "volumeup" -> KeyEvent.KEYCODE_VOLUME_UP
            "volumedown" -> KeyEvent.KEYCODE_VOLUME_DOWN
            "mute" -> KeyEvent.KEYCODE_VOLUME_MUTE

            // Android system keys
            "back" -> KeyEvent.KEYCODE_BACK
            "menu" -> KeyEvent.KEYCODE_MENU
            "search" -> KeyEvent.KEYCODE_SEARCH
            "power" -> KeyEvent.KEYCODE_POWER
            "select", "center", "dpadcenter" -> KeyEvent.KEYCODE_DPAD_CENTER
            "androidhome" -> KeyEvent.KEYCODE_HOME

            // Symbol names
            "period", "dot" -> KeyEvent.KEYCODE_PERIOD
            "comma" -> KeyEvent.KEYCODE_COMMA
            "minus", "dash" -> KeyEvent.KEYCODE_MINUS
            "plus" -> KeyEvent.KEYCODE_PLUS
            "equals" -> KeyEvent.KEYCODE_EQUALS
            "semicolon" -> KeyEvent.KEYCODE_SEMICOLON
            "apostrophe", "quote" -> KeyEvent.KEYCODE_APOSTROPHE
            "slash" -> KeyEvent.KEYCODE_SLASH
            "backslash" -> KeyEvent.KEYCODE_BACKSLASH
            "leftbracket" -> KeyEvent.KEYCODE_LEFT_BRACKET
            "rightbracket" -> KeyEvent.KEYCODE_RIGHT_BRACKET
            "grave", "backtick" -> KeyEvent.KEYCODE_GRAVE
            "at" -> KeyEvent.KEYCODE_AT
            "pound", "hash" -> KeyEvent.KEYCODE_POUND
            "star", "asterisk" -> KeyEvent.KEYCODE_STAR

            else -> null
        }
    }

    /**
     * Send a keyboard shortcut combination (e.g., "ctrl+c", "alt+f4", "ctrl+shift+a").
     * The last part is the key, preceding parts are modifiers (ctrl, alt, shift, meta).
     */
    private fun sendKeyboardCombo(map: String): JSONObject {
        // NanoHTTPD decodes '+' in query params as space, so split on both '+' and ' '
        val parts = map.lowercase().split(Regex("[+ ]")).map { it.trim() }.filter { it.isNotEmpty() }
        if (parts.isEmpty()) {
            return JSONObject().apply {
                put("executed", false)
                put("command", "keyboardCombo")
                put("error", "Empty key combination")
            }
        }

        // Last part is the key, everything before is a modifier
        val keyName = parts.last()
        val modifiers = parts.dropLast(1)

        val keyCode = mapKeyNameToKeyCode(keyName)
        if (keyCode == null) {
            return JSONObject().apply {
                put("executed", false)
                put("command", "keyboardCombo")
                put("error", "Unknown key in combination: $keyName")
            }
        }

        // Build meta state from modifiers
        var metaState = 0
        for (mod in modifiers) {
            metaState = metaState or when (mod) {
                "ctrl", "control" -> KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
                "alt" -> KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON
                "shift" -> KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
                "meta", "win", "cmd", "command" -> KeyEvent.META_META_ON or KeyEvent.META_META_LEFT_ON
                else -> {
                    return JSONObject().apply {
                        put("executed", false)
                        put("command", "keyboardCombo")
                        put("error", "Unknown modifier: $mod. Valid modifiers: ctrl, alt, shift, meta")
                    }
                }
            }
        }

        val finalMetaState = metaState
        dispatchKeyWithMeta(keyCode, finalMetaState)

        return JSONObject().apply {
            put("executed", true)
            put("command", "keyboardCombo")
            put("map", map)
            put("key", keyName)
            put("keyCode", keyCode)
            put("modifiers", org.json.JSONArray(modifiers))
            put("metaState", finalMetaState)
        }
    }

    /**
     * Type a text string by dispatching key events for each character.
     * Uses KeyCharacterMap.getEvents() to convert chars to KeyEvent sequences,
     * then dispatches via activity.dispatchKeyEvent() (no Instrumentation needed).
     */
    private fun sendKeyboardText(text: String): JSONObject {
        // Try AccessibilityService first (works cross-app on all ROMs)
        if (FreeKioskAccessibilityService.isRunning()) {
            FreeKioskAccessibilityService.sendText(text)
            return JSONObject().apply {
                put("executed", true)
                put("command", "keyboardText")
                put("textLength", text.length)
                put("method", "accessibilityService")
            }
        }
        // Fallback to Activity dispatchKeyEvent (works only in FreeKiosk's own Activity)
        UiThreadUtil.runOnUiThread {
            try {
                val activity = reactContext.currentActivity
                if (activity != null) {
                    val kcm = android.view.KeyCharacterMap.load(android.view.KeyCharacterMap.VIRTUAL_KEYBOARD)
                    val events = kcm.getEvents(text.toCharArray())
                    if (events != null) {
                        for (event in events) {
                            activity.dispatchKeyEvent(event)
                        }
                    }
                    Log.d(TAG, "Keyboard text sent via activity: ${text.take(50)}${if (text.length > 50) "..." else ""}")
                } else {
                    Log.e(TAG, "Cannot send keyboard text: no activity and AccessibilityService not running")
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to send keyboard text: ${e.message}")
            }
        }

        return JSONObject().apply {
            put("executed", true)
            put("command", "keyboardText")
            put("textLength", text.length)
        }
    }

    // ==================== GPS Location ====================

    /**
     * Get the device's last known GPS location.
     * Tries GPS, Network, and Passive providers, returns the most accurate.
     * Requires ACCESS_FINE_LOCATION permission (already declared in manifest).
     */
    private fun getLocationInfo(): JSONObject {
        return try {
            val locationManager = reactContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager

            // Try to get last known location from various providers (best accuracy wins)
            var bestLocation: Location? = null
            val providers = listOf(
                LocationManager.GPS_PROVIDER,
                LocationManager.NETWORK_PROVIDER,
                LocationManager.PASSIVE_PROVIDER
            )

            for (provider in providers) {
                try {
                    if (locationManager.isProviderEnabled(provider)) {
                        @Suppress("MissingPermission")
                        val location = locationManager.getLastKnownLocation(provider)
                        if (location != null) {
                            if (bestLocation == null || location.accuracy < bestLocation!!.accuracy) {
                                bestLocation = location
                            }
                        }
                    }
                } catch (e: SecurityException) {
                    Log.w(TAG, "No location permission for provider: $provider")
                }
            }

            // Check which providers are enabled
            val enabledProviders = providers.filter {
                try { locationManager.isProviderEnabled(it) } catch (e: Exception) { false }
            }

            JSONObject().apply {
                put("executed", true)
                put("command", "getLocation")
                put("providers", org.json.JSONArray(enabledProviders))
                if (bestLocation != null) {
                    put("available", true)
                    put("latitude", bestLocation!!.latitude)
                    put("longitude", bestLocation!!.longitude)
                    put("accuracy", bestLocation!!.accuracy.toDouble())
                    put("altitude", bestLocation!!.altitude)
                    put("speed", bestLocation!!.speed.toDouble())
                    put("bearing", bestLocation!!.bearing.toDouble())
                    put("provider", bestLocation!!.provider ?: "unknown")
                    put("time", bestLocation!!.time)
                } else {
                    put("available", false)
                    put("error", "No location available. Ensure GPS is enabled and location permission is granted.")
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get location: ${e.message}")
            JSONObject().apply {
                put("executed", false)
                put("command", "getLocation")
                put("error", "Failed to get location: ${e.message}")
            }
        }
    }

    // ==================== WebView Cache Clearing ====================

    /**
     * Wipes the WebView cache, form data, history, cookies and web storage.
     *
     * [onDone] runs once the cookies are gone. Cookie removal is asynchronous, so a page
     * loaded straight after this call can still read the old session: callers that
     * reload the page (the "Reset session" button, #156) wait for it.
     */
    private fun clearWebViewCache(onDone: (() -> Unit)? = null) {
        UiThreadUtil.runOnUiThread {
            try {
                // Clear WebView cache and data
                android.webkit.WebView(reactContext.applicationContext).apply {
                    clearCache(true)
                    clearFormData()
                    clearHistory()
                    destroy()
                }
                // Clear WebStorage (localStorage, IndexedDB, WebSQL)
                android.webkit.WebStorage.getInstance().deleteAllData()
                // Also clear cookies; done once they are really gone
                val cookies = android.webkit.CookieManager.getInstance()
                cookies.removeAllCookies {
                    cookies.flush()
                    Log.d(TAG, "WebView cache, cookies, and storage cleared")
                    onDone?.invoke()
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to clear WebView cache: ${e.message}")
                onDone?.invoke()
            }
        }
    }

    /**
     * Wipes the WebView session for the "Reset session" button (#156) and resolves when
     * done. Unlike the `clearCache` command it does not ask JS to remount the WebView:
     * the caller does that once this has resolved, so the new page cannot read the old
     * cookies.
     */
    @ReactMethod
    fun clearWebViewSession(promise: Promise) {
        clearWebViewCache { promise.resolve(true) }
    }

    // ==================== Screenshot Method ====================

    /**
     * Screenshot for `GET /api/screenshot` and the cloud `screenshot` command.
     *
     * The two capture paths (#229) and the Device Owner policy handling now live in
     * [ScreenCapture], shared with the MQTT image publisher. PNG at quality 90 and no
     * downscale keeps this endpoint byte-identical to what it returned before the move.
     * Called from a NanoHTTPD worker thread, never from the main thread.
     */
    private fun captureScreenshot(): java.io.InputStream? {
        val bytes = ScreenCapture.capture(reactContext) ?: return null
        return ByteArrayInputStream(bytes)
    }

    /**
     * JS-callable wrapper around captureScreenshot(): returns the current screen
     * as a base64-encoded PNG. Used by the cloud command channel (screenshot
     * command) to capture and upload, reusing the same capture path as the local
     * REST `/api/screenshot` endpoint.
     */
    @ReactMethod
    fun captureScreenshotBase64(promise: Promise) {
        try {
            val stream = captureScreenshot()
            if (stream == null) {
                promise.reject("CAPTURE_FAILED", ScreenCapture.lastError ?: "Unable to capture screenshot")
                return
            }
            val bytes = stream.readBytes()
            val base64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
            promise.resolve(base64)
        } catch (e: Exception) {
            promise.reject("CAPTURE_ERROR", e.message ?: "Screenshot capture error", e)
        }
    }

    /**
     * Clean up resources when module is destroyed
     */
    override fun onCatalystInstanceDestroy() {
        super.onCatalystInstanceDestroy()
        try {
            server?.stop()
            server = null
            releaseServerLocks()
            mediaPlayer?.release()
            mediaPlayer = null
            toneGenerator?.release()
            toneGenerator = null
            tts.shutdown()
            sensors.stop()
            cameraStreamManager?.stopAll()
            cameraStreamManager = null
            cameraPhotoModule = null
            Log.d(TAG, "HttpServerModule cleaned up")
        } catch (e: Exception) {
            Log.e(TAG, "Error during cleanup: ${e.message}")
        }
    }
}
