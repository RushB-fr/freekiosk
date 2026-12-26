package com.freekiosk

import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Environment
import android.os.StatFs
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import com.facebook.react.bridge.Arguments
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import android.accessibilityservice.AccessibilityService
import android.os.Build
import android.os.PowerManager
import android.view.WindowManager
import android.provider.Settings
import android.net.Uri
import android.hardware.usb.UsbManager
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ActivityCompat
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.net.Inet4Address
import java.net.NetworkInterface

class KioskModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    private var wakeLock: PowerManager.WakeLock? = null
    // Cloud sync keep-alive: CPU + WiFi locks so the RN JS heartbeat/poll loop keeps
    // running when the screen is off (mirrors HttpServerModule's server locks).
    private var cloudCpuWakeLock: PowerManager.WakeLock? = null
    private var cloudWifiLock: WifiManager.WifiLock? = null

    // #234: state for the temporary lock-task whitelist around the battery dialog.
    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var batteryDialogOriginalLockTaskPackages: Array<String>? = null
    private var batteryDialogRestoreRunnable: Runnable? = null
    private var batteryDialogLifecycleListener: com.facebook.react.bridge.LifecycleEventListener? = null
    private val emergencyDialAction = "android.intent.action.DIAL_EMERGENCY"
    private val emergencyDialerAction = "com.android.phone.EmergencyDialer.DIAL"
    private val safetyHubPackage = "com.google.android.apps.safetyhub"

    companion object {
        // #234: how long the battery dialog may stay whitelisted if we never see the user
        // come back (dialog dismissed by the system, activity never resumed).
        private const val BATTERY_DIALOG_WHITELIST_TIMEOUT_MS = 60_000L

        /**
         * #238: set once JS has completed a full settings load. Read by MainActivity's
         * startup safety valve.
         */
        @Volatile
        var jsReachedSettingsLoaded = false

        // Store the current instance to allow sending events from MainActivity
        @Volatile
        private var currentInstance: KioskModule? = null
        
        /**
         * Send an event to React Native from outside the module (e.g., from MainActivity)
         * This is used for the 5-tap Volume Up gesture
         */
        fun sendEventFromNative(eventName: String, params: Any? = null) {
            try {
                currentInstance?.reactApplicationContext
                    ?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    ?.emit(eventName, params)
                android.util.Log.d("KioskModule", "Event '$eventName' sent to React Native")
            } catch (e: Exception) {
                android.util.Log.e("KioskModule", "Failed to send event '$eventName': ${e.message}")
            }
        }

        /**
         * Keep USB OTG active ONLY when an existing OS OTG setting was turned off ("0").
         * Reading current value before writing guarantees we NEVER fire ContentObserver
         * or re-enumerate/relog USB RFID/barcode scanners on Infinix/Tecno/etc. every 60s.
         */
        fun applyOtgAlwaysOnSetting(context: Context) {
            try {
                val prefs = context.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
                if (!prefs.getBoolean("otg_always_on", false)) return

                // 1. Read-only check on UsbManager (never resets or re-enumerates USB bus)
                try {
                    val usbManager = context.getSystemService(Context.USB_SERVICE) as? UsbManager
                    usbManager?.deviceList
                } catch (_: Exception) {}

                // 2. Only write "1" if a known OTG key actually exists AND is currently "0"
                val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
                val adminComponent = ComponentName(context, DeviceAdminReceiver::class.java)
                val isOwner = dpm?.isDeviceOwnerApp(context.packageName) == true
                val canWriteSys = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.System.canWrite(context)

                val otgKeys = listOf("otg_switch", "oppo_otg_switch", "usb_otg_enable", "persist.sys.oplus.otg_support")
                for (key in otgKeys) {
                    val curSys = try { Settings.System.getString(context.contentResolver, key) } catch (_: Exception) { null }
                    if (curSys == "0") {
                        if (isOwner && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            try { dpm?.setSystemSetting(adminComponent, key, "1") } catch (_: Exception) {}
                        }
                        if (canWriteSys) {
                            try { Settings.System.putInt(context.contentResolver, key, 1) } catch (_: Exception) {}
                        }
                    }

                    val curGlobal = try { Settings.Global.getString(context.contentResolver, key) } catch (_: Exception) { null }
                    if (curGlobal == "0") {
                        if (isOwner) {
                            try { dpm?.setGlobalSetting(adminComponent, key, "1") } catch (_: Exception) {}
                        }
                        try { Settings.Global.putInt(context.contentResolver, key, 1) } catch (_: Exception) {}
                    }

                    val curSecure = try { Settings.Secure.getString(context.contentResolver, key) } catch (_: Exception) { null }
                    if (curSecure == "0") {
                        if (isOwner) {
                            try { dpm?.setSecureSetting(adminComponent, key, "1") } catch (_: Exception) {}
                        }
                        try { Settings.Secure.putInt(context.contentResolver, key, 1) } catch (_: Exception) {}
                    }
                }
                if (isOwner) {
                    val autoDisable = try { Settings.Global.getString(context.contentResolver, "oneplus_otg_auto_disable") } catch (_: Exception) { null }
                    if (autoDisable == "1") {
                        try { dpm?.setGlobalSetting(adminComponent, "oneplus_otg_auto_disable", "0") } catch (_: Exception) {}
                    }
                }
            } catch (e: Exception) {
                android.util.Log.w("KioskModule", "applyOtgAlwaysOnSetting error: ${e.message}")
            }
        }

        /**
         * The activity React Native is attached to, or null when there is none (process
         * started in the background by an alarm or a service). For receivers, which have
         * no React context of their own.
         */
        fun currentActivityOrNull(): android.app.Activity? =
            try { currentInstance?.reactApplicationContext?.currentActivity } catch (_: Exception) { null }

        /**
         * Thermal protection level: 0 = normal, 1 = warm (>= 42°C), 2 = hot (>= 45°C or
         * the battery reports BATTERY_HEALTH_OVERHEAT).
         */
        @Volatile
        var thermalLevel = 0
            private set

        val isThermalCoolingDown: Boolean
            get() = thermalLevel > 0

        private const val THERMAL_WARM_C = 42.0
        private const val THERMAL_HOT_C = 45.0
        /** Leave "hot" only once clearly below it, so the level does not flap around 45. */
        private const val THERMAL_HOT_EXIT_C = 43.0
        private const val THERMAL_NORMAL_C = 40.0
        private const val THERMAL_CAP_WARM = 0.35f
        private const val THERMAL_CAP_HOT = 0.15f

        private fun thermalCapFor(level: Int): Float = when (level) {
            2 -> THERMAL_CAP_HOT
            1 -> THERMAL_CAP_WARM
            else -> 1f
        }

        /** Battery temperature in °C and whether the battery itself reports overheating. */
        private fun readBatteryThermal(context: Context): Pair<Double, Boolean> {
            val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val tempTenths = batteryIntent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0
            val health = batteryIntent?.getIntExtra(BatteryManager.EXTRA_HEALTH, BatteryManager.BATTERY_HEALTH_UNKNOWN)
                ?: BatteryManager.BATTERY_HEALTH_UNKNOWN
            return Pair(tempTenths / 10.0, health == BatteryManager.BATTERY_HEALTH_OVERHEAT)
        }

        /**
         * Monitor battery temperature and step the backlight down as it rises: capped at
         * 35% from 42°C, at 15% from 45°C (or when the battery reports overheating), and
         * released at 40°C. The backlight is the largest heat source FreeKiosk controls on
         * an IPS panel; charging is paused by the hardware PMIC, not by us.
         *
         * Called every ~60s by KioskWatchdogService, so it only runs while that service
         * does (Lock Mode, the screen scheduler, MQTT or a cloud enrolment). On by default.
         *
         * The cap is a ceiling, never a target: a window already darker than it (the
         * scheduled-sleep dim, the screensaver) is left alone, and leaving a level only
         * restores a brightness that this function itself had put there.
         */
        fun checkAndHandleThermalState(context: Context) {
            try {
                val prefs = context.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
                val activity = currentInstance?.reactApplicationContext?.currentActivity

                if (!prefs.getBoolean("thermal_protection_enabled", true)) {
                    if (thermalLevel != 0) {
                        val previousCap = BrightnessPrefs.thermalCap
                        thermalLevel = 0
                        BrightnessPrefs.thermalCap = 1f
                        applyThermalCap(context, activity, previousCap)
                        emitThermalState(0, readBatteryThermal(context).first)
                    }
                    return
                }

                val (tempC, overheat) = readBatteryThermal(context)
                val newLevel = when {
                    overheat || tempC >= THERMAL_HOT_C -> 2
                    tempC >= THERMAL_WARM_C -> if (thermalLevel == 2 && tempC > THERMAL_HOT_EXIT_C) 2 else 1
                    tempC <= THERMAL_NORMAL_C -> 0
                    // 40..42°C: hold a warm level that is already active, never start one.
                    else -> thermalLevel.coerceAtMost(1)
                }

                val previousCap = BrightnessPrefs.thermalCap
                if (newLevel != thermalLevel) {
                    android.util.Log.w("KioskModule", "Thermal level $thermalLevel -> $newLevel at ${tempC}°C (cap ${thermalCapFor(newLevel)})")
                    thermalLevel = newLevel
                    BrightnessPrefs.thermalCap = thermalCapFor(newLevel)
                    applyThermalCap(context, activity, previousCap)
                    emitThermalState(newLevel, tempC)
                } else if (newLevel > 0) {
                    // Something (JS brightness, auto-brightness) may have raised the level
                    // since the last tick. Put the ceiling back.
                    applyThermalCap(context, activity, previousCap)
                }
            } catch (e: Exception) {
                android.util.Log.w("KioskModule", "checkAndHandleThermalState error: ${e.message}")
            }
        }

        private fun applyThermalCap(context: Context, activity: android.app.Activity?, previousCap: Float) {
            activity ?: return
            activity.runOnUiThread {
                try {
                    val window = activity.window
                    val lp = window.attributes
                    val current = lp.screenBrightness
                    val cap = BrightnessPrefs.thermalCap
                    // True when the window is still at the brightness a previous cap set.
                    val atPreviousCap = previousCap < 1f && kotlin.math.abs(current - previousCap) < 0.02f
                    when {
                        // Cap lifted or relaxed: only undo our own dimming.
                        cap > previousCap -> {
                            if (atPreviousCap) BrightnessPrefs.applyToWindow(context, window)
                        }
                        // System-managed brightness: cap only if the system value is above it.
                        current < 0f -> {
                            val system = BrightnessPrefs.systemLevel(context)
                            if (system == BrightnessPrefs.UNSET || system > cap) {
                                lp.screenBrightness = cap
                                window.attributes = lp
                            }
                        }
                        current > cap -> {
                            lp.screenBrightness = cap
                            window.attributes = lp
                        }
                        else -> {}
                    }
                } catch (_: Exception) {}
            }
        }

        private fun emitThermalState(level: Int, tempC: Double) {
            val params = Arguments.createMap().apply {
                putBoolean("coolingDown", level > 0)
                putInt("level", level)
                putDouble("temperatureC", tempC)
                putDouble("brightnessCap", thermalCapFor(level).toDouble())
            }
            sendEventFromNative("onThermalStateChanged", params)
        }

        /**
         * #229 — Is the Device Owner screen-capture policy currently blocking screenshots?
         *
         * startLockTask() calls setScreenCaptureDisabled(true) (#172) so end users cannot
         * grab the screen with Power+Volume Down. That policy is user-wide: it also blacks
         * out MediaProjection and AccessibilityService.takeScreenshot(), which are the only
         * ways to capture an external app in multi-app mode. PixelCopy on our own window is
         * unaffected, which is why the local REST screenshot kept working until now.
         */
        fun isScreenCapturePolicyBlocked(context: Context): Boolean {
            return try {
                val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                dpm.isDeviceOwnerApp(context.packageName) && dpm.getScreenCaptureDisabled(null)
            } catch (e: Exception) {
                android.util.Log.w("KioskModule", "Could not read screen capture policy: ${e.message}")
                false
            }
        }

        /**
         * #277 — Has the admin allowed Power+Volume Down screenshots while Lock Mode is on?
         * Read straight from the AsyncStorage database, like ScreenCapture does for #229:
         * lock task can start while JS is not around to be asked.
         */
        fun isHardwareScreenshotAllowed(context: Context): Boolean {
            return try {
                val dbPath = context.getDatabasePath("RKStorage").absolutePath
                val db = android.database.sqlite.SQLiteDatabase.openDatabase(
                    dbPath, null, android.database.sqlite.SQLiteDatabase.OPEN_READONLY
                )
                val cursor = db.rawQuery(
                    "SELECT value FROM catalystLocalStorage WHERE key = ?",
                    arrayOf("@kiosk_allow_hardware_screenshot")
                )
                val result = if (cursor.moveToFirst()) cursor.getString(0) == "true" else false
                cursor.close()
                db.close()
                result
            } catch (e: Exception) {
                android.util.Log.w("KioskModule", "Could not read hardware screenshot setting: ${e.message}")
                false
            }
        }

        /**
         * #229 — Toggle the screen-capture policy. Used to lift it for the few hundred
         * milliseconds a remote screenshot takes, then put it straight back; callers MUST
         * restore it in a finally block. Returns true when the policy was actually changed.
         */
        fun setScreenCapturePolicyBlocked(context: Context, blocked: Boolean): Boolean {
            return try {
                val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                if (!dpm.isDeviceOwnerApp(context.packageName)) return false
                val adminComponent = ComponentName(context, DeviceAdminReceiver::class.java)
                dpm.setScreenCaptureDisabled(adminComponent, blocked)
                android.util.Log.d("KioskModule", "Screen capture policy set to blocked=$blocked")
                true
            } catch (e: Exception) {
                android.util.Log.e("KioskModule", "Could not set screen capture policy: ${e.message}")
                false
            }
        }
    }

    init {
        currentInstance = this
    }

    override fun getName(): String {
        return "KioskModule"
    }

    override fun invalidate() {
        super.invalidate()
        // Release WakeLock when module is destroyed to prevent battery drain
        wakeLock?.release()
        wakeLock = null
        cloudCpuWakeLock?.let { if (it.isHeld) it.release() }
        cloudCpuWakeLock = null
        cloudWifiLock?.let { if (it.isHeld) it.release() }
        cloudWifiLock = null
        if (currentInstance == this) {
            currentInstance = null
        }
        android.util.Log.d("KioskModule", "Module invalidated, WakeLock released")
    }

    // #180 — Tells MainActivity whether the Kiosk screen is the active route, so the
    // native tap-to-settings fallback (dispatchTouchEvent) only fires on the kiosk
    // screen and not while the user is inside Pin/Settings. Revert: delete this method.
    @ReactMethod
    fun setKioskScreenActive(active: Boolean, promise: Promise) {
        try {
            MainActivity.kioskScreenActive = active
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    // #135 — Dismiss the soft keyboard at the window level. React Native's
    // Keyboard.dismiss() only affects RN TextInput components, so a keyboard
    // raised by an <input> inside the WebView stays up when the screensaver
    // activates (screen on, no ACTION_SCREEN_OFF). This closes it regardless.
    @ReactMethod
    fun hideKeyboard(promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity != null) {
                KeyboardUtils.dismiss(activity)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    // #177 — Pause/resume the Android WebView identified by [tag] (its React node handle).
    // react-native-webview's onHostPause() is a no-op, so WebView media keeps playing when the
    // app is backgrounded / the screen is off / the screensaver overlay is shown. WebView.onPause()
    // suspends the renderer (media, animations, WebRTC). Targeted by tag so only the main content
    // WebView is affected — never the screensaver's own WebView.
    @ReactMethod
    fun pauseWebView(tag: Int, promise: Promise) = setWebViewPaused(tag, true, promise)

    @ReactMethod
    fun resumeWebView(tag: Int, promise: Promise) = setWebViewPaused(tag, false, promise)

    // #234: the WifiLock is near-useless and must not be trusted. HIGH_PERF is deprecated
    // and silently replaced by LOW_LATENCY, which the SDK documents as active only while the
    // screen is on AND the app is in the foreground. The PARTIAL_WAKE_LOCK is what carries
    // screen-off operation.
    // Cloud sync must survive screen-off. The heartbeat/command-poll loop runs on the RN
    // JS thread, which the OS freezes once the CPU sleeps (screen off, Device Owner). Holding
    // a PARTIAL_WAKE_LOCK (CPU) + WifiLock (network) keeps that loop alive, so the device
    // stays reachable and a `wake`/`screenOn` command can still land to turn the screen back
    // on. Acquired from CloudSyncService.start(), released on stop(). Idempotent.
    @ReactMethod
    fun acquireCloudWakeLock(promise: Promise) {
        try {
            // The Wi-Fi lock is optional: a box that is Ethernet-only has no Wi-Fi service, and
            // that must not stop the CPU wake lock below from being taken.
            if (cloudWifiLock?.isHeld != true) {
                val wifiManager = reactApplicationContext.applicationContext
                    .getSystemService(Context.WIFI_SERVICE) as? WifiManager
                cloudWifiLock = wifiManager?.createWifiLock(
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF, "FreeKiosk:CloudSync"
                )?.also { it.acquire() }
            }
            if (cloudCpuWakeLock?.isHeld != true) {
                val powerManager = reactApplicationContext
                    .getSystemService(Context.POWER_SERVICE) as PowerManager
                cloudCpuWakeLock = powerManager.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK, "FreeKiosk:CloudSyncCPU"
                ).also { it.acquire() }
            }
            android.util.Log.d("KioskModule", "Cloud sync wake locks acquired")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to acquire cloud wake locks: ${e.message}")
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun releaseCloudWakeLock(promise: Promise) {
        try {
            cloudCpuWakeLock?.let { if (it.isHeld) it.release() }
            cloudCpuWakeLock = null
            cloudWifiLock?.let { if (it.isHeld) it.release() }
            cloudWifiLock = null
            android.util.Log.d("KioskModule", "Cloud sync wake locks released")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to release cloud wake locks: ${e.message}")
            promise.resolve(false)
        }
    }

    // Exempt the app from Doze/battery optimization so the cloud loop holds up on
    // battery-powered devices (the PARTIAL_WAKE_LOCK keeps the CPU awake, but Doze can still
    // defer network/wakelocks once the device is unplugged and idle). Uses the public
    // ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS intent (a one-time system dialog; grant it
    // during provisioning, before lock task). No public silent path exists even for a Device
    // Owner (setApplicationExemptions is a @SystemApi). The permission is stripped from Play
    // builds, so there startActivity throws, is caught, and the wake lock alone is relied upon.
    // No-op once already exempted.
    // #234: report whether the app is already exempt from Doze/battery optimization.
    // MQTT holds a PARTIAL_WAKE_LOCK + WifiLock while connected, but Doze still defers its
    // network once the device is unplugged and idle, so the broker misses the keepalive and
    // Home Assistant shows the device as unavailable after a couple of hours. Used by the
    // MQTT settings section to warn about it instead of leaving the user to discover it.
    @ReactMethod
    fun isIgnoringBatteryOptimizations(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
            promise.resolve(pm.isIgnoringBatteryOptimizations(ctx.packageName))
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "isIgnoringBatteryOptimizations failed: ${e.message}")
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun requestIgnoreBatteryOptimizations(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val pkg = ctx.packageName
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
            if (pm.isIgnoringBatteryOptimizations(pkg)) {
                promise.resolve(true)
                return
            }
            val intent = Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = android.net.Uri.parse("package:$pkg")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            // #234: without this the dialog silently never appears on a pinned kiosk.
            allowBatteryDialogInLockTask()
            ctx.startActivity(intent)
            scheduleBatteryDialogRestore()
            promise.resolve(true)
        } catch (e: Exception) {
            // Play builds have the permission stripped, so startActivity throws here. Put the
            // lock task whitelist back rather than leaving it open until the next kiosk start.
            restoreBatteryDialogLockTaskPackages()
            android.util.Log.e("KioskModule", "requestIgnoreBatteryOptimizations failed: ${e.message}")
            promise.resolve(false)
        }
    }

    /**
     * #234: the battery-optimization dialog is a system activity, and lock task blocks any
     * activity outside the whitelist, so on a pinned kiosk the request simply did nothing
     * and the only way left was `adb shell dumpsys deviceidle whitelist +com.freekiosk`.
     *
     * Same approach WifiControlModule and BluetoothControlModule already use for their own
     * system dialogs: whitelist the handling package for the few seconds the dialog is up,
     * then restore. If the process dies in between, the next startLockTask() rebuilds the
     * whitelist from scratch, so the opening cannot outlive a restart.
     */
    private fun allowBatteryDialogInLockTask() {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val admin = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) return

            // Android 7 cannot read the whitelist back: leave it as the lock task start built it.
            val currentPackages = LockTaskCompat.readPackages(dpm, admin) ?: return
            if (batteryDialogOriginalLockTaskPackages == null) {
                batteryDialogOriginalLockTaskPackages = currentPackages
            }

            val updated = (currentPackages.toList() + resolveBatteryDialogPackages()).distinct()
            if (updated.size != currentPackages.size) {
                dpm.setLockTaskPackages(admin, updated.toTypedArray())
                android.util.Log.d("KioskModule", "Temporarily whitelisted battery optimization dialog packages")
            }
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not update lock task whitelist for battery dialog: ${e.message}")
        }
    }

    private fun restoreBatteryDialogLockTaskPackages() {
        batteryDialogRestoreRunnable?.let { mainHandler.removeCallbacks(it) }
        batteryDialogRestoreRunnable = null
        batteryDialogLifecycleListener?.let {
            try {
                reactApplicationContext.removeLifecycleEventListener(it)
            } catch (_: Exception) {}
        }
        batteryDialogLifecycleListener = null

        val original = batteryDialogOriginalLockTaskPackages ?: return
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val admin = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                dpm.setLockTaskPackages(admin, original)
                android.util.Log.d("KioskModule", "Restored lock task packages after battery dialog")
            }
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not restore lock task packages after battery dialog: ${e.message}")
        } finally {
            batteryDialogOriginalLockTaskPackages = null
        }
    }

    /**
     * Restore as soon as FreeKiosk is back in the foreground (the user answered or dismissed
     * the dialog), with a timeout in case that event never comes.
     */
    private fun scheduleBatteryDialogRestore() {
        if (batteryDialogOriginalLockTaskPackages == null) return

        val listener = object : com.facebook.react.bridge.LifecycleEventListener {
            override fun onHostResume() = restoreBatteryDialogLockTaskPackages()
            override fun onHostPause() {}
            override fun onHostDestroy() = restoreBatteryDialogLockTaskPackages()
        }
        batteryDialogLifecycleListener = listener
        reactApplicationContext.addLifecycleEventListener(listener)

        val timeout = Runnable { restoreBatteryDialogLockTaskPackages() }
        batteryDialogRestoreRunnable = timeout
        mainHandler.postDelayed(timeout, BATTERY_DIALOG_WHITELIST_TIMEOUT_MS)
    }

    private fun resolveBatteryDialogPackages(): List<String> {
        val packages = mutableSetOf("com.android.settings")
        try {
            val intent = Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = android.net.Uri.parse("package:${reactApplicationContext.packageName}")
            }
            reactApplicationContext.packageManager
                .queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
                .forEach { info -> info.activityInfo?.packageName?.let { packages.add(it) } }
        } catch (_: Exception) {}
        return packages.toList()
    }

    private fun setWebViewPaused(tag: Int, paused: Boolean, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                val uiManager = UIManagerHelper.getUIManager(reactApplicationContext, UIManagerType.FABRIC)
                val webView = findWebView(uiManager?.resolveView(tag))
                if (webView == null) {
                    promise.resolve(false)
                    return@runOnUiThread
                }
                if (paused) webView.onPause() else webView.onResume()
                promise.resolve(true)
            } catch (e: Exception) {
                // Never crash: the view may have been unmounted (race) or resolveView may throw.
                promise.resolve(false)
            }
        }
    }

    private fun findWebView(view: View?): WebView? {
        if (view == null) return null
        if (view is WebView) return view
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) {
                findWebView(view.getChildAt(i))?.let { return it }
            }
        }
        return null
    }

    @ReactMethod
    fun exitKioskMode(promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity != null && activity is MainActivity) {
                // Do NOT write @kiosk_enabled=false here — the watchdog is stopped
                // explicitly below, so the AsyncStorage write is unnecessary for that.
                // Writing false was permanently disabling Lock Mode after an admin exit,
                // which is a regression: kiosk mode should re-engage on the next FK launch.
                // (#124, #138)
                //
                // Only clear the DE fast-boot flag so BootLockActivity does not
                // hard-lock the device on the next reboot (the admin just exited
                // intentionally; normal kiosk start via MainActivity still fires
                // because @kiosk_enabled remains true in AsyncStorage).
                try {
                    BootReceiver.updateDeBootFlag(reactApplicationContext, false)
                } catch (e: Exception) {
                    android.util.Log.e("KioskModule", "Failed to clear DE boot flag: ${e.message}")
                }

                // Explicitly stop KioskWatchdogService (#96 fix)
                stopKioskWatchdog()

                activity.runOnUiThread {
                    try {
                        val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                        val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
                        if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                            dpm.setScreenCaptureDisabled(adminComponent, false)
                        }
                        activity.disableKioskRestrictions()
                        activity.stopLockTask()
                        activity.finish()
                        promise.resolve(true)
                    } catch (e: Exception) {
                        promise.reject("ERROR", "Failed to exit kiosk mode: ${e.message}")
                    }
                }
            } else {
                promise.reject("ERROR", "Activity not available")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to exit kiosk mode: ${e.message}")
        }
    }

    /**
     * #199 — Persist the opt-in "system screen-lock compatibility" flag to device-encrypted
     * storage the moment the user toggles it, so BootReceiver can honour it at the very next
     * LOCKED_BOOT_COMPLETED (before AsyncStorage/CE is available). No-op effect on boot unless
     * the user also has a secure screen-lock set.
     */
    @ReactMethod
    fun setScreenLockCompatMode(enabled: Boolean, promise: Promise) {
        try {
            BootReceiver.updateScreenLockCompatFlag(reactApplicationContext, enabled)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to set screen-lock compat mode: ${e.message}")
        }
    }

    /**
     * #199 — Opt-in: register/unregister FreeKiosk as the PERSISTENT default Home launcher via the
     * Device Owner policy, applied the instant the user toggles the setting. When ON, the system
     * relaunches FreeKiosk at boot/Home without relying on OEM "appear on top" / autostart
     * permissions (which Samsung resets on OS updates). Requires Device Owner. MainActivity also
     * re-applies this on every launch (self-healing); clearing on toggle-OFF here restores the
     * normal launcher immediately.
     */
    @ReactMethod
    fun setDefaultLauncherMode(enabled: Boolean, promise: Promise) {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val admin = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                promise.reject("NOT_DEVICE_OWNER", "Default launcher mode requires Device Owner")
                return
            }
            // Clear our own persistent preferences first (idempotent), then re-add when enabling.
            dpm.clearPackagePersistentPreferredActivities(admin, reactApplicationContext.packageName)
            if (enabled) {
                val filter = android.content.IntentFilter(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_HOME)
                    addCategory(Intent.CATEGORY_DEFAULT)
                }
                dpm.addPersistentPreferredActivity(
                    admin, filter, ComponentName(reactApplicationContext, MainActivity::class.java)
                )
            }
            android.util.Log.d("KioskModule", "Default launcher mode set: $enabled")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to set default launcher mode: ${e.message}")
        }
    }

    /**
     * Stop the KioskWatchdogService and cancel its notification.
     * Called on intentional kiosk exit to prevent the watchdog from relaunching the app.
     */
    /**
     * Start the keep-alive foreground service if something now needs it. Called by the
     * cloud sync layer right after enrolling or starting: MainActivity already does this
     * on every launch, but on a first enrolment the flag is written after that point, so
     * without this the process would stay freezable until the next restart.
     *
     * No-op when the flag is not set or when Lock Mode already runs the kiosk guard.
     */
    @ReactMethod
    fun ensureKeepAliveWatchdog(promise: Promise) {
        try {
            KioskWatchdogService.startKeepAliveIfNeeded(reactApplicationContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("KEEPALIVE_FAILED", e.message ?: "Unknown error")
        }
    }

    private fun stopKioskWatchdog() {
        try {
            val serviceIntent = Intent(reactApplicationContext, KioskWatchdogService::class.java)
            reactApplicationContext.stopService(serviceIntent)
            // Also cancel the notification in case stopService races with onDestroy
            val nm = reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
            nm.cancel(2002) // KioskWatchdogService.NOTIFICATION_ID
            android.util.Log.d("KioskModule", "KioskWatchdogService stopped and notification cleared")
            // #234: the kiosk guard is gone, but an MQTT user still needs the process kept
            // alive. force=true because @kiosk_enabled stays true across an admin exit, and
            // keep-alive mode never relaunches, so the admin is not dragged back in.
            KioskWatchdogService.startKeepAliveIfNeeded(reactApplicationContext, force = true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Error stopping KioskWatchdogService: ${e.message}")
        }
    }

    /**
     * Block (or unblock) the factory reset option in system Settings via a Device Owner
     * user restriction (#201). Unlike lock-task features, DISALLOW_FACTORY_RESET is a
     * persistent restriction that survives reboots, so it just needs to be set/cleared here.
     * No-op (resolves false) when not Device Owner.
     */
    @ReactMethod
    fun setFactoryResetBlocked(blocked: Boolean, promise: Promise) {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)

            if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                android.util.Log.d("KioskModule", "setFactoryResetBlocked: not Device Owner, no-op")
                promise.resolve(false)
                return
            }

            if (blocked) {
                dpm.addUserRestriction(adminComponent, android.os.UserManager.DISALLOW_FACTORY_RESET)
            } else {
                dpm.clearUserRestriction(adminComponent, android.os.UserManager.DISALLOW_FACTORY_RESET)
            }
            android.util.Log.d("KioskModule", "Factory reset restriction ${if (blocked) "applied" else "cleared"}")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "setFactoryResetBlocked error: ${e.message}")
            promise.resolve(false)
        }
    }

    /**
     * Block (or unblock) airplane mode via a Device Owner user restriction (#130).
     *
     * A beta tester had a tablet hang on startup after someone enabled airplane mode:
     * the kiosk sat on a URL it could not load. He asked for airplane mode to be turned
     * off at boot, and DISALLOW_AIRPLANE_MODE is better than that, because it stops the
     * user reaching the toggle at all rather than undoing the damage one reboot later.
     * Persistent across reboots, like DISALLOW_FACTORY_RESET above.
     *
     * Device Owner only, and there is no fallback: switching airplane mode from a
     * third-party app has been closed off since Android 4.2, the broadcast is the
     * system's. No-op (resolves false) when not Device Owner or below API 28.
     */
    @ReactMethod
    fun setAirplaneModeBlocked(blocked: Boolean, promise: Promise) {
        try {
            if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.P) {
                android.util.Log.d("KioskModule", "setAirplaneModeBlocked: needs API 28, no-op")
                promise.resolve(false)
                return
            }

            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)

            if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                android.util.Log.d("KioskModule", "setAirplaneModeBlocked: not Device Owner, no-op")
                promise.resolve(false)
                return
            }

            if (blocked) {
                dpm.addUserRestriction(adminComponent, android.os.UserManager.DISALLOW_AIRPLANE_MODE)
            } else {
                dpm.clearUserRestriction(adminComponent, android.os.UserManager.DISALLOW_AIRPLANE_MODE)
            }
            android.util.Log.d("KioskModule", "Airplane mode restriction ${if (blocked) "applied" else "cleared"}")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "setAirplaneModeBlocked error: ${e.message}")
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun startLockTask(externalAppPackage: String?, allowPowerButton: Boolean, allowNotifications: Boolean, allowSystemInfo: Boolean, allowEmergencyCall: Boolean, promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity != null && activity is MainActivity) {
                activity.runOnUiThread {
                    try {
                        val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                        val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)

                        if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                            // Build whitelist: FreeKiosk + external app + all managed apps
                            val whitelist = mutableListOf(reactApplicationContext.packageName)

                            // Use the passed parameter directly (more reliable than SharedPreferences timing)
                            if (!externalAppPackage.isNullOrEmpty()) {
                                try {
                                    reactApplicationContext.packageManager.getPackageInfo(externalAppPackage, 0)
                                    whitelist.add(externalAppPackage)
                                    android.util.Log.d("KioskModule", "External app added to whitelist: $externalAppPackage")
                                } catch (e: Exception) {
                                    android.util.Log.e("KioskModule", "External app not found: $externalAppPackage")
                                }
                            }

                            // Add all managed apps to the lock task whitelist
                            whitelist.addAll(getManagedAppPackages())

                            // Add print spooler packages if window.print() is enabled
                            if (isWindowPrintEnabled()) {
                                whitelist.addAll(getPrintSpoolerPackages())
                            }

                            // Whitelist the emergency dialer so the power-screen red button works
                            if (allowEmergencyCall) {
                                whitelist.addAll(getEmergencyDialerPackages())
                            }

                            // #268: opt-in, so the "Allow USB debugging?" dialog can be answered in lock mode
                            if (isUsbDebugDialogAllowed()) {
                                whitelist.add("com.android.systemui")
                            }
                            
                            val uniqueWhitelist = whitelist.distinct()
                            
                            // Configure Lock Task features based on settings
                            // GLOBAL_ACTIONS is included by default (Android's own default when setLockTaskFeatures is never called)
                            // This prevents Samsung/OneUI from muting audio streams in lock task mode
                            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
                                // Start with GLOBAL_ACTIONS as base (matches Android default behavior)
                                var lockTaskFeatures = DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS
                                
                                // allowPowerButton=false means admin wants to BLOCK the power menu
                                if (!allowPowerButton) {
                                    lockTaskFeatures = lockTaskFeatures and DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS.inv()
                                }
                                
                                // SYSTEM_INFO: shows non-interactive status bar info (time, battery)
                                if (allowSystemInfo) {
                                    lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO
                                }
                                if (allowNotifications) {
                                    lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_NOTIFICATIONS
                                    // Android requires HOME feature when NOTIFICATIONS is enabled
                                    lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_HOME
                                }

                                // #208 — Keep the system keyguard alive while in lock task so a native
                                // screen-lock (PIN/pattern/password) actually prompts after screen off/on.
                                // Without LOCK_TASK_FEATURE_KEYGUARD, Android disables the keyguard in
                                // LockTask mode and the configured screen-lock never appears. Gated on the
                                // opt-in "System screen-lock compatibility" setting AND a secure lock being set.
                                val screenLockCompat = BootReceiver.readScreenLockCompatFlag(reactApplicationContext) &&
                                    BootReceiver.isDeviceSecure(reactApplicationContext)
                                if (screenLockCompat) {
                                    lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD
                                }

                                dpm.setLockTaskFeatures(adminComponent, lockTaskFeatures)
                                android.util.Log.d("KioskModule", "Lock task features set: blockPowerButton=${!allowPowerButton}, notifications=$allowNotifications, systemInfo=$allowSystemInfo, keyguard=$screenLockCompat (flags=$lockTaskFeatures)")
                            }

                            dpm.setLockTaskPackages(adminComponent, uniqueWhitelist.toTypedArray())
                            activity.startLockTask()
                            // #277: blocked unless the admin allowed hardware screenshots
                            dpm.setScreenCaptureDisabled(adminComponent, !isHardwareScreenshotAllowed(reactApplicationContext))
                            android.util.Log.d("KioskModule", "Full lock task started (Device Owner) with whitelist: $uniqueWhitelist")
                            // Update DE boot flag so the next LOCKED_BOOT_COMPLETED also locks immediately
                            BootReceiver.updateDeBootFlag(reactApplicationContext, true)
                            
                            // Safety net: force unmute audio streams after entering lock task
                            // Samsung/OneUI devices may mute audio in LOCK_TASK_MODE_LOCKED
                            try {
                                dpm.setMasterVolumeMuted(adminComponent, false)
                                val audioManager = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
                                val streams = intArrayOf(
                                    android.media.AudioManager.STREAM_MUSIC,
                                    android.media.AudioManager.STREAM_NOTIFICATION,
                                    android.media.AudioManager.STREAM_ALARM,
                                    android.media.AudioManager.STREAM_RING
                                )
                                for (stream in streams) {
                                    audioManager.adjustStreamVolume(stream, android.media.AudioManager.ADJUST_UNMUTE, 0)
                                }
                                android.util.Log.d("KioskModule", "Audio streams unmuted (Samsung audio fix)")
                            } catch (e: Exception) {
                                android.util.Log.w("KioskModule", "Could not unmute audio streams: ${e.message}")
                            }
                        } else if (!externalAppPackage.isNullOrEmpty()) {
                            // #275: without Device Owner there is no whitelist, and pinning
                            // FreeKiosk's task keeps the external app from coming to the front.
                            android.util.Log.d("KioskModule", "External app without Device Owner - screen pinning skipped")
                        } else {
                            activity.startLockTask()
                            android.util.Log.d("KioskModule", "Screen pinning started")
                        }
                        promise.resolve(true)
                    } catch (e: Exception) {
                        android.util.Log.e("KioskModule", "Failed to start lock task: ${e.message}")
                        promise.reject("ERROR", "Failed to start lock task: ${e.message}")
                    }
                }
            } else {
                promise.reject("ERROR", "Activity not available")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to start lock task: ${e.message}")
        }
    }

    @ReactMethod
    fun stopLockTask(promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity != null && activity is MainActivity) {
                activity.runOnUiThread {
                    try {
                        val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                        val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
                        if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                            dpm.setScreenCaptureDisabled(adminComponent, false)
                        }
                        activity.stopLockTask()
                        android.util.Log.d("KioskModule", "Lock task stopped")
                        promise.resolve(true)
                    } catch (e: Exception) {
                        promise.reject("ERROR", "Failed to stop lock task: ${e.message}")
                    }
                }
            } else {
                promise.reject("ERROR", "Activity not available")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to stop lock task: ${e.message}")
        }
    }

    @ReactMethod
    fun launchEmergencyDial(promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity == null) {
                promise.reject("ERROR", "Activity not available")
                return
            }
            ensureEmergencyDialerWhitelisted()
            val intent = createEmergencyDialIntent()
            activity.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to launch emergency dialer: ${e.message}")
            promise.reject("ERROR", "Failed to launch emergency dialer: ${e.message}")
        }
    }

    @ReactMethod
    fun isSafetyHubEnabled(promise: Promise) {
        try {
            promise.resolve(isPackageEnabledAndVisible(safetyHubPackage))
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to check Safety Hub status: ${e.message}")
            promise.reject("ERROR", "Failed to check Safety Hub status: ${e.message}")
        }
    }

    @ReactMethod
    fun disableSafetyHub(promise: Promise) {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)

            if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                promise.reject("NOT_DEVICE_OWNER", "Disabling Safety Hub requires Device Owner mode")
                return
            }

            if (!isPackageInstalled(safetyHubPackage)) {
                promise.resolve(false)
                return
            }

            dpm.setApplicationHidden(adminComponent, safetyHubPackage, true)
            promise.resolve(!isPackageEnabledAndVisible(safetyHubPackage))
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to disable Safety Hub: ${e.message}")
            promise.reject("ERROR", "Failed to disable Safety Hub: ${e.message}")
        }
    }

    @ReactMethod
    fun isInLockTaskMode(promise: Promise) {
        try {
            val activityManager = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val lockTaskMode = activityManager.lockTaskModeState
            val isLocked = lockTaskMode != ActivityManager.LOCK_TASK_MODE_NONE
            promise.resolve(isLocked)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to check lock task mode: ${e.message}")
        }
    }

    private fun isPackageInstalled(packageName: String): Boolean {
        return try {
            reactApplicationContext.packageManager.getPackageInfo(packageName, 0)
            true
        } catch (e: PackageManager.NameNotFoundException) {
            false
        }
    }

    private fun isPackageEnabledAndVisible(packageName: String): Boolean {
        return try {
            val pm = reactApplicationContext.packageManager
            val appInfo = pm.getApplicationInfo(packageName, PackageManager.MATCH_DISABLED_COMPONENTS)
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            val hidden = try {
                dpm.isDeviceOwnerApp(reactApplicationContext.packageName) &&
                    dpm.isApplicationHidden(adminComponent, packageName)
            } catch (_: Exception) {
                false
            }
            appInfo.enabled && !hidden
        } catch (e: PackageManager.NameNotFoundException) {
            false
        }
    }

    @ReactMethod
    fun getLockTaskModeState(promise: Promise) {
        try {
            val activityManager = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val state = activityManager.lockTaskModeState
            promise.resolve(state)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to get lock task state: ${e.message}")
        }
    }

    @ReactMethod
    fun enableAutoLaunch(promise: Promise) {
        try {
            val componentName = ComponentName(reactApplicationContext, BootReceiver::class.java)
            reactApplicationContext.packageManager.setComponentEnabledSetting(
                componentName,
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                PackageManager.DONT_KILL_APP
            )
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR_ENABLE_AUTO_LAUNCH", e)
        }
    }

    @ReactMethod
    fun disableAutoLaunch(promise: Promise) {
        try {
            val componentName = ComponentName(reactApplicationContext, BootReceiver::class.java)
            reactApplicationContext.packageManager.setComponentEnabledSetting(
                componentName,
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP
            )
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR_DISABLE_AUTO_LAUNCH", e)
        }
    }

    @ReactMethod
    fun isDeviceOwner(promise: Promise) {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val isOwner = dpm.isDeviceOwnerApp(reactApplicationContext.packageName)
            promise.resolve(isOwner)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to check device owner status: ${e.message}")
        }
    }

    @ReactMethod
    fun hasUsageStatsPermission(promise: Promise) {
        try {
            val appOps = reactApplicationContext.getSystemService(Context.APP_OPS_SERVICE) as android.app.AppOpsManager
            val mode = appOps.checkOpNoThrow(
                android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
                android.os.Process.myUid(),
                reactApplicationContext.packageName
            )
            promise.resolve(mode == android.app.AppOpsManager.MODE_ALLOWED)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to check usage stats permission: ${e.message}")
        }
    }

    @ReactMethod
    fun requestUsageStatsPermission(promise: Promise) {
        try {
            val intent = Intent(android.provider.Settings.ACTION_USAGE_ACCESS_SETTINGS)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            reactApplicationContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to open usage stats settings: ${e.message}")
        }
    }

    @ReactMethod
    fun shouldBlockAutoRelaunch(promise: Promise) {
        // Juste retourner la valeur, ne pas reset automatiquement
        val shouldBlock = MainActivity.blockAutoRelaunch
        DebugLog.d("KioskModule", "shouldBlockAutoRelaunch = $shouldBlock")
        promise.resolve(shouldBlock)
    }

    @ReactMethod
    fun clearBlockAutoRelaunch(promise: Promise) {
        // Reset explicite appelé par React après navigation vers PIN
        MainActivity.blockAutoRelaunch = false
        DebugLog.d("KioskModule", "clearBlockAutoRelaunch - flag reset to false")
        promise.resolve(true)
    }

    @ReactMethod
    fun setBlockAutoRelaunch(block: Boolean, promise: Promise) {
        MainActivity.blockAutoRelaunch = block
        DebugLog.d("KioskModule", "setBlockAutoRelaunch = $block")
        promise.resolve(true)
    }

    @ReactMethod
    fun removeDeviceOwner(promise: Promise) {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            
            if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                try {
                    // #199 — Restore the normal launcher before relinquishing Device Owner, so the
                    // user isn't left stuck with FreeKiosk as the persistent Home with no DO to undo it.
                    try {
                        dpm.clearPackagePersistentPreferredActivities(adminComponent, reactApplicationContext.packageName)
                    } catch (e: Exception) {
                        android.util.Log.w("KioskModule", "Could not clear launcher policy before DO removal: ${e.message}")
                    }
                    dpm.clearDeviceOwnerApp(reactApplicationContext.packageName)
                    android.util.Log.d("KioskModule", "Device Owner removed successfully")
                    promise.resolve(true)
                } catch (e: Exception) {
                    android.util.Log.e("KioskModule", "Failed to remove Device Owner: ${e.message}")
                    promise.reject("ERROR", "Failed to remove Device Owner: ${e.message}")
                }
            } else {
                promise.reject("NOT_DEVICE_OWNER", "App is not a Device Owner")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to check Device Owner status: ${e.message}")
        }
    }

    @ReactMethod
    fun reboot(promise: Promise) {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            
            if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                dpm.reboot(adminComponent)
                promise.resolve(true)
            } else {
                promise.reject("NOT_DEVICE_OWNER", "Reboot requires Device Owner mode")
            }
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to reboot: ${e.message}")
            promise.reject("ERROR", "Failed to reboot: ${e.message}")
        }
    }

    @ReactMethod
    fun sendRemoteKey(key: String, promise: Promise) {
        try {
            val keyCode = when (key) {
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
                else -> {
                    promise.reject("INVALID_KEY", "Unknown key: $key")
                    return
                }
            }
            
            // Try AccessibilityService first (works cross-app on all ROMs)
            if (FreeKioskAccessibilityService.isRunning()) {
                FreeKioskAccessibilityService.sendKey(keyCode)
                android.util.Log.d("KioskModule", "Sent remote key via AccessibilityService: $key (code: $keyCode)")
                promise.resolve(true)
                return
            }
            // Fallback to Activity dispatchKeyEvent (works only in FreeKiosk's own Activity)
            UiThreadUtil.runOnUiThread {
                try {
                    val activity = reactApplicationContext.currentActivity
                    if (activity != null) {
                        activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
                        activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
                        android.util.Log.d("KioskModule", "Sent remote key via activity: $key (code: $keyCode)")
                    } else {
                        android.util.Log.e("KioskModule", "Cannot send key: no activity and AccessibilityService not running")
                    }
                } catch (e: Exception) {
                    android.util.Log.e("KioskModule", "Failed to send key: ${e.message}")
                }
            }
            
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to send remote key: ${e.message}")
            promise.reject("ERROR", "Failed to send remote key: ${e.message}")
        }
    }

    /**
     * Turn screen ON using WakeLock
     * This will turn on the screen even if it was turned off with power button or lockNow()
     */
    @ReactMethod
    fun turnScreenOn(promise: Promise) {
        try {
            val powerManager = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            
            // IMPORTANT: Acquire WakeLock FIRST, before checking for activity
            // After lockNow(), activity may be null, but WakeLock still works
            
            // Release old wakeLock if exists
            wakeLock?.release()
            
            // Create WakeLock to turn on screen
            @Suppress("DEPRECATION")
            wakeLock = powerManager.newWakeLock(
                PowerManager.FULL_WAKE_LOCK or 
                PowerManager.ACQUIRE_CAUSES_WAKEUP or 
                PowerManager.ON_AFTER_RELEASE,
                "FreeKiosk:ScreenOn"
            )
            wakeLock?.acquire(10*60*1000L) // 10 minutes timeout
            android.util.Log.d("KioskModule", "WakeLock acquired to turn screen ON")
            
            val activity = reactApplicationContext.currentActivity
            if (activity != null) {
                activity.runOnUiThread {
                    try {
                        // Show over lock screen and dismiss keyguard (in case PIN is set)
                        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O_MR1) {
                            activity.setShowWhenLocked(true)
                            activity.setTurnScreenOn(true)
                            val keyguardManager = reactApplicationContext.getSystemService(Context.KEYGUARD_SERVICE) as android.app.KeyguardManager
                            keyguardManager.requestDismissKeyguard(activity, null)
                        } else {
                            @Suppress("DEPRECATION")
                            activity.window.addFlags(
                                android.view.WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD or
                                android.view.WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                                android.view.WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                            )
                        }
                        
                        // Re-enable FLAG_KEEP_SCREEN_ON only if not in system-managed mode
                        // Check SharedPreferences for the keep_screen_on setting
                        val prefs = reactApplicationContext.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
                        val keepScreenOn = prefs.getBoolean("keep_screen_on", true)
                        if (keepScreenOn) {
                            activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        }
                        
                        // #242: restore the requested brightness rather than the system
                        // default, which FreeKiosk never wrote.
                        BrightnessPrefs.applyToWindow(reactApplicationContext, activity.window)
                        
                        android.util.Log.d("KioskModule", "Screen turned ON via WakeLock + activity flags")
                    } catch (e: Exception) {
                        android.util.Log.e("KioskModule", "Failed to set activity flags: ${e.message}")
                    }
                }
            } else {
                android.util.Log.w("KioskModule", "Activity is null after lockNow() — launching MainActivity")
                try {
                    val launchIntent = Intent(reactApplicationContext, MainActivity::class.java).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or
                                 Intent.FLAG_ACTIVITY_SINGLE_TOP or
                                 Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                        putExtra("from_screen_scheduler_wake", true)
                    }
                    reactApplicationContext.startActivity(launchIntent)
                } catch (e: Exception) {
                    android.util.Log.e("KioskModule", "Failed to launch MainActivity on turnScreenOn: ${e.message}")
                }
            }
            
            // Resolve immediately - WakeLock handles the wake even if activity is null
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to turn screen on: ${e.message}")
            promise.reject("ERROR", "Failed to turn screen on: ${e.message}")
        }
    }

    /**
     * Turn screen OFF
     * With Device Owner: uses lockNow() to truly turn off the screen
     * Without Device Owner: dims brightness to 0 but KEEPS the screen alive
     *   so that JavaScript timers continue to run for reliable wake-up.
     */
    @ReactMethod
    fun turnScreenOff(promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity != null) {
                activity.runOnUiThread {
                    try {
                        // Tell the screen-off receiver this was asked for, so auto-wake does
                        // not undo it the moment ACTION_SCREEN_OFF lands. Set before the
                        // branches: the accessibility path locks the screen too.
                        ScreenStateReceiver.markDeliberateScreenOff(reactApplicationContext)

                        // Hybrid mode: Always dim window brightness to near-zero first so screen is black
                        val layoutParams = activity.window.attributes
                        layoutParams.screenBrightness = 0.001f
                        activity.window.attributes = layoutParams

                        val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as android.app.admin.DevicePolicyManager
                        val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
                        if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName) || dpm.isAdminActive(adminComponent)) {
                            // Device Owner OR Device Admin: lockNow() is available to both
                            wakeLock?.release()
                            wakeLock = null
                            dpm.lockNow()
                            val method = if (dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) "Device Owner" else "Device Admin"
                            android.util.Log.d("KioskModule", "Screen turned OFF via $method lockNow() (with dim)")
                            promise.resolve(true)
                        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && FreeKioskAccessibilityService.isRunning()) {
                            // AccessibilityService fallback (API 28+): truly lock screen without Device Owner
                            wakeLock?.release()
                            wakeLock = null
                            val ok = FreeKioskAccessibilityService.performAction(AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN)
                            if (ok) {
                                android.util.Log.d("KioskModule", "Screen locked via AccessibilityService GLOBAL_ACTION_LOCK_SCREEN (with dim)")
                                promise.resolve(true)
                            } else {
                                android.util.Log.d("KioskModule", "GLOBAL_ACTION_LOCK_SCREEN failed, dimmed brightness as fallback")
                                promise.resolve(true)
                            }
                        } else {
                            // Last resort: dim brightness to 0 (screen appears black)
                            // IMPORTANT: Do NOT clear FLAG_KEEP_SCREEN_ON!
                            android.util.Log.d("KioskModule", "Screen dimmed to near-0 brightness (no Device Owner, no AccessibilityService)")
                            promise.resolve(true)
                        }
                    } catch (e: Exception) {
                        android.util.Log.e("KioskModule", "Failed to turn screen off: ${e.message}")
                        promise.reject("ERROR", "Failed to turn screen off: ${e.message}")
                    }
                }
            } else {
                promise.reject("ERROR", "Activity not available")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to turn screen off: ${e.message}")
        }
    }

    /**
     * Dim screen for scheduled sleep — NEVER uses lockNow().
     * Always dims brightness to near-zero while keeping the screen technically alive
     * so the app stays in RAM, JS timers keep running, and wake is instant.
     *
     * No wake lock is taken. FLAG_KEEP_SCREEN_ON already keeps the display, and with it
     * the CPU, awake; the PARTIAL_WAKE_LOCK this used to hold with no timeout added
     * nothing while the window was up and pinned the CPU awake for good if the window
     * ever went away (a 56-hour weekend sleep held it the whole time). The wake itself
     * comes from AlarmManager.setAlarmClock, which fires in Doze.
     */
    @ReactMethod
    fun dimScreenForScheduledSleep(promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity != null) {
                activity.runOnUiThread {
                    try {
                        // Dim brightness to near-zero — screen appears black but app stays foreground
                        val layoutParams = activity.window.attributes
                        layoutParams.screenBrightness = 0.001f
                        activity.window.attributes = layoutParams

                        // Ensure FLAG_KEEP_SCREEN_ON is set so the screen doesn't actually turn off
                        activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

                        // Drop a lock left over from an earlier turnScreenOn(); none is needed here.
                        wakeLock?.let { if (it.isHeld) it.release() }
                        wakeLock = null

                        android.util.Log.d("KioskModule", "Screen dimmed for scheduled sleep (brightness=0.001, keepScreenOn=true, no wake lock)")
                        promise.resolve(true)
                    } catch (e: Exception) {
                        android.util.Log.e("KioskModule", "Failed to dim screen for scheduled sleep: ${e.message}")
                        promise.reject("ERROR", "Failed to dim screen: ${e.message}")
                    }
                }
            } else {
                promise.reject("ERROR", "Activity not available")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to dim screen: ${e.message}")
        }
    }

    /**
     * Restore screen brightness after scheduled sleep: the level the user stored, or
     * BrightnessPrefs.DEFAULT_WAKE_LEVEL when none was set, and never above the thermal
     * cap. This used to force 100%, the hottest setting an IPS backlight has.
     */
    @ReactMethod
    fun restoreScreenFromScheduledSleep(promise: Promise) {
        try {
            val activity = reactApplicationContext.currentActivity
            if (activity != null) {
                activity.runOnUiThread {
                    try {
                        BrightnessPrefs.applyWakeLevel(reactApplicationContext, activity.window)

                        // Ensure FLAG_KEEP_SCREEN_ON based on user preference
                        val prefs = reactApplicationContext.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
                        val keepScreenOn = prefs.getBoolean("keep_screen_on", true)
                        if (keepScreenOn) {
                            activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        }

                        // Release the sleep wake lock
                        wakeLock?.let { if (it.isHeld) it.release() }
                        wakeLock = null

                        android.util.Log.d("KioskModule", "Screen restored from scheduled sleep (stored brightness)")
                        promise.resolve(true)
                    } catch (e: Exception) {
                        android.util.Log.e("KioskModule", "Failed to restore screen: ${e.message}")
                        promise.reject("ERROR", "Failed to restore screen: ${e.message}")
                    }
                }
            } else {
                promise.reject("ERROR", "Activity not available")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to restore screen: ${e.message}")
        }
    }

    /**
     * Check if screen is currently ON or OFF
     * Returns true if screen is interactive (on), false if off
     */
    @ReactMethod
    fun isScreenOn(promise: Promise) {
        try {
            val powerManager = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            val isScreenOn = powerManager.isInteractive
            
            android.util.Log.d("KioskModule", "Screen state: ${if (isScreenOn) "ON" else "OFF"}")
            promise.resolve(isScreenOn)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to check screen state: ${e.message}")
            promise.reject("ERROR", "Failed to check screen state: ${e.message}")
        }
    }

    /**
     * Set or clear the FLAG_KEEP_SCREEN_ON window flag.
     * When enabled (default): screen stays on permanently — standard kiosk behavior.
     * When disabled: Android system manages screen timeout normally.
     */
    @ReactMethod
    fun setKeepScreenOn(enabled: Boolean, promise: Promise) {
        try {
            // Persist to SharedPreferences so turnScreenOn() can check later
            val prefs = reactApplicationContext.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
            prefs.edit().putBoolean("keep_screen_on", enabled).apply()

            // When Device Owner is active, also keep awake while plugged in so >12h standby
            // never drops if a system dialog briefly covers MainActivity.
            try {
                val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
                if (dpm?.isDeviceOwnerApp(reactApplicationContext.packageName) == true) {
                    val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
                    val stayOnVal = if (enabled) {
                        (BatteryManager.BATTERY_PLUGGED_AC or
                            BatteryManager.BATTERY_PLUGGED_USB or
                            BatteryManager.BATTERY_PLUGGED_WIRELESS).toString()
                    } else "0"
                    dpm.setGlobalSetting(adminComponent, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, stayOnVal)
                }
            } catch (_: Exception) {}

            val activity = reactApplicationContext.currentActivity
            if (activity != null) {
                activity.runOnUiThread {
                    try {
                        if (enabled) {
                            activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                            android.util.Log.d("KioskModule", "FLAG_KEEP_SCREEN_ON added — screen stays on")
                        } else {
                            activity.window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                            android.util.Log.d("KioskModule", "FLAG_KEEP_SCREEN_ON cleared — system manages screen timeout")
                        }
                        promise.resolve(true)
                    } catch (e: Exception) {
                        android.util.Log.e("KioskModule", "Failed to set keep screen on: ${e.message}")
                        promise.reject("ERROR", "Failed to set keep screen on: ${e.message}")
                    }
                }
            } else {
                promise.reject("ERROR", "Activity not available")
            }
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to set keep screen on: ${e.message}")
        }
    }

    /**
     * Enable or disable auto-wake on screen off.
     * When enabled, ScreenStateReceiver will immediately re-wake the screen
     * after detecting ACTION_SCREEN_OFF (e.g. from a power button short-press).
     */
    @ReactMethod
    fun setAutoWakeOnScreenOff(enabled: Boolean, promise: Promise) {
        try {
            val prefs = reactApplicationContext.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
            prefs.edit().putBoolean("auto_wake_on_screen_off", enabled).apply()
            android.util.Log.d("KioskModule", "Auto-wake on screen off: $enabled")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to set auto-wake: ${e.message}")
        }
    }

    /**
     * Set the screen scheduler sleep mode:
     * "dim" (default): dim brightness to 0.001, keep app in foreground, zero risk of lock screen.
     * "turn_off": physical screen off via Device Owner/Admin lockNow(), saves maximum power.
     */
    @ReactMethod
    fun setScreenSchedulerSleepMode(mode: String, promise: Promise) {
        try {
            val prefs = reactApplicationContext.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
            prefs.edit().putString("screen_scheduler_sleep_mode", mode).apply()
            android.util.Log.d("KioskModule", "Screen scheduler sleep mode set: $mode")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to set sleep mode: ${e.message}")
        }
    }

    /**
     * Check all permissions critical for waking the tablet when screen is turned off.
     * Returns a map with booleans for each permission:
     * - canDrawOverlays: SYSTEM_ALERT_WINDOW (display over other apps)
     * - canScheduleExactAlarms: SCHEDULE_EXACT_ALARM on Android 12+
     * - areNotificationsEnabled: POST_NOTIFICATIONS (needed for fullScreenIntent wake on Android 13+)
     * - isIgnoringBatteryOptimizations: Battery unrestricted
     * - isDeviceOwner: Device Owner mode active
     * - canUseFullScreenIntent: USE_FULL_SCREEN_INTENT special access (Android 14+). The
     *   wake is a full-screen-intent notification; without the access the system demotes
     *   it to a heads-up banner and the panel may stay off.
     * - canTurnScreenOff: something can physically switch the screen off (Device Owner,
     *   an active device admin, or the accessibility service on Android 9+)
     */
    @ReactMethod
    fun checkWakePermissions(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val map = Arguments.createMap()

            // 1. canDrawOverlays (Display over other apps)
            val canDraw = try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Settings.canDrawOverlays(ctx)
                } else true
            } catch (_: Exception) { true }
            map.putBoolean("canDrawOverlays", canDraw)

            // 2. canScheduleExactAlarms (Android 12+)
            val canExact = try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val am = ctx.getSystemService(Context.ALARM_SERVICE) as? android.app.AlarmManager
                    am?.canScheduleExactAlarms() ?: true
                } else true
            } catch (_: Exception) { true }
            map.putBoolean("canScheduleExactAlarms", canExact)

            // 3. areNotificationsEnabled
            val notifs = try {
                NotificationManagerCompat.from(ctx).areNotificationsEnabled()
            } catch (_: Exception) { true }
            map.putBoolean("areNotificationsEnabled", notifs)

            // 4. isIgnoringBatteryOptimizations
            val batteryIgnored = try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
                    pm?.isIgnoringBatteryOptimizations(ctx.packageName) ?: true
                } else true
            } catch (_: Exception) { true }
            map.putBoolean("isIgnoringBatteryOptimizations", batteryIgnored)

            // 5. isDeviceOwner
            val isOwner = try {
                val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
                dpm?.isDeviceOwnerApp(ctx.packageName) == true
            } catch (_: Exception) { false }
            map.putBoolean("isDeviceOwner", isOwner)

            // 6. canUseFullScreenIntent (Android 14+)
            map.putBoolean("canUseFullScreenIntent", canUseFullScreenIntent(ctx))

            // 7. canTurnScreenOff
            val canTurnOff = try {
                val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
                val admin = ComponentName(ctx, DeviceAdminReceiver::class.java)
                isOwner || dpm?.isAdminActive(admin) == true ||
                    (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && FreeKioskAccessibilityService.isRunning())
            } catch (_: Exception) { false }
            map.putBoolean("canTurnScreenOff", canTurnOff)

            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to check wake permissions: ${e.message}")
        }
    }

    private fun canUseFullScreenIntent(ctx: Context): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
                nm?.canUseFullScreenIntent() ?: true
            } else true
        } catch (_: Exception) { true }
    }

    /**
     * Open the "full-screen notifications" special-access screen for FreeKiosk
     * (Android 14+). Nothing to grant on older versions, where the manifest permission
     * is enough. Like every other settings screen it is blocked while lock task is
     * active, so it has to be granted before Lock Mode is turned on.
     */
    @ReactMethod
    fun requestFullScreenIntentPermission(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE ||
                canUseFullScreenIntent(reactApplicationContext)) {
                promise.resolve(true)
                return
            }
            val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                data = Uri.parse("package:${reactApplicationContext.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            reactApplicationContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "requestFullScreenIntentPermission failed: ${e.message}")
            promise.resolve(false)
        }
    }

    /** Runtime permissions behind each optional hardware feature. */
    private fun hardwarePermissions(kind: String): List<String> = when (kind) {
        "camera" -> listOf(android.Manifest.permission.CAMERA)
        "microphone" -> listOf(android.Manifest.permission.RECORD_AUDIO)
        "location" -> listOf(
            android.Manifest.permission.ACCESS_FINE_LOCATION,
            android.Manifest.permission.ACCESS_COARSE_LOCATION
        )
        "bluetooth" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) listOf(
            android.Manifest.permission.BLUETOOTH_CONNECT,
            android.Manifest.permission.BLUETOOTH_SCAN
        ) else emptyList()
        "nearbyWifi" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) listOf(
            android.Manifest.permission.NEARBY_WIFI_DEVICES
        ) else emptyList()
        else -> emptyList()
    }

    private fun missingHardwarePermissions(kind: String): List<String> =
        hardwarePermissions(kind).filter {
            androidx.core.content.ContextCompat.checkSelfPermission(reactApplicationContext, it) !=
                PackageManager.PERMISSION_GRANTED
        }

    /**
     * Status of the optional hardware permissions, for the settings UI. MainActivity no
     * longer asks for these at start-up on a device that is not Device Owner; the UI
     * shows the ones a turned-on feature needs and the user grants them from there.
     */
    @ReactMethod
    fun checkHardwarePermissions(promise: Promise) {
        try {
            val map = Arguments.createMap()
            for (kind in listOf("camera", "microphone", "location", "bluetooth", "nearbyWifi")) {
                map.putBoolean(kind, missingHardwarePermissions(kind).isEmpty())
            }
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to check hardware permissions: ${e.message}")
        }
    }

    /**
     * Ask for one optional hardware permission, on an explicit tap in the settings UI.
     * Device Owner grants it silently. Otherwise the runtime dialog is shown; once the
     * user has refused it for good Android no longer shows it, so the app details screen
     * is opened instead. Resolves true when nothing is missing any more.
     */
    @ReactMethod
    fun requestHardwarePermission(kind: String, promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val missing = missingHardwarePermissions(kind)
            if (missing.isEmpty()) {
                promise.resolve(true)
                return
            }

            val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            if (dpm.isDeviceOwnerApp(ctx.packageName)) {
                val admin = ComponentName(ctx, DeviceAdminReceiver::class.java)
                missing.forEach { perm ->
                    try {
                        dpm.setPermissionGrantState(
                            admin, ctx.packageName, perm,
                            DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED
                        )
                    } catch (_: Exception) {}
                }
                promise.resolve(missingHardwarePermissions(kind).isEmpty())
                return
            }

            val activity = ctx.currentActivity
            if (activity == null) {
                promise.resolve(false)
                return
            }
            val prefs = ctx.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
            val askedKey = "hw_perm_asked_$kind"
            val permanentlyDenied = prefs.getBoolean(askedKey, false) &&
                missing.none { ActivityCompat.shouldShowRequestPermissionRationale(activity, it) }
            if (permanentlyDenied) {
                ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:${ctx.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })
            } else {
                prefs.edit().putBoolean(askedKey, true).apply()
                ActivityCompat.requestPermissions(activity, missing.toTypedArray(), 1010)
            }
            promise.resolve(false)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "requestHardwarePermission($kind) failed: ${e.message}")
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun canScheduleExactAlarms(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val am = reactApplicationContext.getSystemService(Context.ALARM_SERVICE) as? android.app.AlarmManager
                promise.resolve(am?.canScheduleExactAlarms() ?: true)
            } else {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.resolve(true)
        }
    }

    @ReactMethod
    fun requestScheduleExactAlarms(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                    data = Uri.parse("package:${reactApplicationContext.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactApplicationContext.startActivity(intent)
                promise.resolve(true)
            } else {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "requestScheduleExactAlarms failed: ${e.message}")
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun canDrawOverlays(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                promise.resolve(Settings.canDrawOverlays(reactApplicationContext))
            } else {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.resolve(true)
        }
    }

    @ReactMethod
    fun requestOverlayPermission(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val intent = Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${reactApplicationContext.packageName}")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactApplicationContext.startActivity(intent)
                promise.resolve(true)
            } else {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun areNotificationsEnabled(promise: Promise) {
        try {
            promise.resolve(NotificationManagerCompat.from(reactApplicationContext).areNotificationsEnabled())
        } catch (e: Exception) {
            promise.resolve(true)
        }
    }

    @ReactMethod
    fun requestNotificationPermission(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val activity = reactApplicationContext.currentActivity
                if (activity != null) {
                    ActivityCompat.requestPermissions(
                        activity,
                        arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),
                        1005
                    )
                    promise.resolve(true)
                    return
                }
            }
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, reactApplicationContext.packageName)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            reactApplicationContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun openOemBackgroundSettings(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val pkg = ctx.packageName
            val intent = Intent()
            val manufacturer = Build.MANUFACTURER.lowercase()
            when {
                manufacturer.contains("xiaomi") || manufacturer.contains("redmi") -> {
                    intent.component = ComponentName(
                        "com.miui.securitycenter",
                        "com.miui.permcenter.autostart.AutoStartManagementActivity"
                    )
                }
                manufacturer.contains("oppo") || manufacturer.contains("realme") -> {
                    intent.component = ComponentName(
                        "com.coloros.safecenter",
                        "com.coloros.safecenter.permission.startup.StartupAppListActivity"
                    )
                }
                manufacturer.contains("vivo") -> {
                    intent.component = ComponentName(
                        "com.vivo.permissionmanager",
                        "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"
                    )
                }
                manufacturer.contains("huawei") || manufacturer.contains("honor") -> {
                    intent.component = ComponentName(
                        "com.huawei.systemmanager",
                        "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"
                    )
                }
                else -> {
                    intent.action = Settings.ACTION_APPLICATION_DETAILS_SETTINGS
                    intent.data = Uri.parse("package:$pkg")
                }
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            try {
                val fallbackIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:${reactApplicationContext.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactApplicationContext.startActivity(fallbackIntent)
                promise.resolve(true)
            } catch (e2: Exception) {
                promise.resolve(false)
            }
        }
    }

    /**
     * Save PIN hash for ADB verification
     * Called when PIN is set via React Native UI to keep ADB config in sync
     */
    @ReactMethod
    fun saveAdbPinHash(pin: String, promise: Promise) {
        try {
            val salt = java.util.UUID.randomUUID().toString()
            val hash = hashPinWithSalt(pin, salt)
            
            val prefs = reactApplicationContext.getSharedPreferences("FreeKioskAdbConfig", Context.MODE_PRIVATE)
            prefs.edit()
                .putString("pin_hash", hash)
                .putString("pin_salt", salt)
                .apply()
            
            android.util.Log.d("KioskModule", "ADB PIN hash saved from React Native")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to save ADB PIN hash: ${e.message}")
            promise.reject("ERROR", "Failed to save ADB PIN hash: ${e.message}")
        }
    }

    /**
     * Clear ADB PIN hash (when PIN is cleared in app)
     */
    @ReactMethod
    fun clearAdbPinHash(promise: Promise) {
        try {
            val prefs = reactApplicationContext.getSharedPreferences("FreeKioskAdbConfig", Context.MODE_PRIVATE)
            prefs.edit()
                .remove("pin_hash")
                .remove("pin_salt")
                .apply()
            
            android.util.Log.d("KioskModule", "ADB PIN hash cleared")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to clear ADB PIN hash: ${e.message}")
            promise.reject("ERROR", "Failed to clear ADB PIN hash: ${e.message}")
        }
    }

    /**
     * Get pending ADB config from SharedPreferences
     * Returns a map of key-value pairs that should be saved to AsyncStorage
     * Called by KioskScreen on startup to apply ADB-configured settings
     */
    @ReactMethod
    fun getPendingAdbConfig(promise: Promise) {
        try {
            val prefs = reactApplicationContext.getSharedPreferences("FreeKioskPendingConfig", Context.MODE_PRIVATE)
            val hasPending = prefs.getBoolean("has_pending_config", false)
            
            if (!hasPending) {
                promise.resolve(null)
                return
            }
            
            val result = com.facebook.react.bridge.Arguments.createMap()
            val allEntries = prefs.all
            for ((key, value) in allEntries) {
                if (key != "has_pending_config" && value is String) {
                    result.putString(key, value)
                }
            }
            
            android.util.Log.i("KioskModule", "Returning pending ADB config with ${allEntries.size - 1} entries")
            promise.resolve(result)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to get pending config: ${e.message}")
            promise.reject("ERROR", "Failed to get pending config: ${e.message}")
        }
    }
    
    /**
     * Clear pending ADB config after it has been applied to AsyncStorage
     */
    @ReactMethod
    fun clearPendingAdbConfig(promise: Promise) {
        try {
            val prefs = reactApplicationContext.getSharedPreferences("FreeKioskPendingConfig", Context.MODE_PRIVATE)
            prefs.edit().clear().commit()
            android.util.Log.i("KioskModule", "Pending ADB config cleared")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to clear pending config: ${e.message}")
            promise.reject("ERROR", "Failed to clear pending config: ${e.message}")
        }
    }

    /**
     * Get a pending cloud enrollment left by Device Owner provisioning (the
     * setup-wizard QR). Returns { enroll_token, cloud_url, org_id } or null.
     * Consumed by KioskScreen on startup to auto-enroll.
     */
    @ReactMethod
    fun getPendingCloudEnrollment(promise: Promise) {
        try {
            val prefs = reactApplicationContext.getSharedPreferences(
                DeviceAdminReceiver.PREFS, Context.MODE_PRIVATE
            )
            if (!prefs.getBoolean(DeviceAdminReceiver.KEY_HAS_PENDING, false)) {
                promise.resolve(null)
                return
            }
            val token = prefs.getString(DeviceAdminReceiver.KEY_TOKEN, null)
            if (token.isNullOrBlank()) {
                promise.resolve(null)
                return
            }
            val result = com.facebook.react.bridge.Arguments.createMap()
            result.putString("enroll_token", token)
            result.putString("cloud_url", prefs.getString(DeviceAdminReceiver.KEY_CLOUD_URL, "") ?: "")
            result.putString("org_id", prefs.getString(DeviceAdminReceiver.KEY_ORG_ID, "") ?: "")
            // Stored before this key existed means the QR path, the only one there was then.
            result.putString("source", prefs.getString(DeviceAdminReceiver.KEY_SOURCE, "qr") ?: "qr")
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to get pending cloud enrollment: ${e.message}")
        }
    }

    /**
     * Clear the pending cloud enrollment after it has been consumed.
     */
    @ReactMethod
    fun clearPendingCloudEnrollment(promise: Promise) {
        try {
            val prefs = reactApplicationContext.getSharedPreferences(
                DeviceAdminReceiver.PREFS, Context.MODE_PRIVATE
            )
            prefs.edit().clear().commit()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to clear pending cloud enrollment: ${e.message}")
        }
    }

    /**
     * Broadcast that settings are loaded (called after ADB config restart)
     */
    @ReactMethod
    fun broadcastSettingsLoaded(promise: Promise) {
        try {
            // #238: proof that React Native actually finished starting. MainActivity pins the
            // device from onCreate, long before JS is up, so without this signal a JS startup
            // that never completes leaves a frozen app pinned on screen.
            jsReachedSettingsLoaded = true
            val intent = Intent("com.freekiosk.SETTINGS_LOADED")
            reactApplicationContext.sendBroadcast(intent)
            android.util.Log.i("KioskModule", "Broadcasted SETTINGS_LOADED")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to broadcast: ${e.message}")
            promise.reject("ERROR", "Failed to broadcast: ${e.message}")
        }
    }

    /**
     * Hash PIN with salt using SHA-256 (same as MainActivity)
     */
    private fun hashPinWithSalt(pin: String, salt: String): String {
        val combined = "$pin:$salt:freekiosk_adb"
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        val hashBytes = digest.digest(combined.toByteArray(Charsets.UTF_8))
        return hashBytes.joinToString("") { "%02x".format(it) }
    }
    
    /**
     * Save PIN to AsyncStorage for UI display
     * This is called from native ADB config to make PIN visible in Settings
     */
    fun savePinToStorage(pin: String): Boolean {
        return try {
            val dbPath = reactApplicationContext.getDatabasePath("RKStorage").absolutePath
            val db = android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(dbPath, null)
            
            db.execSQL("""
                CREATE TABLE IF NOT EXISTS catalystLocalStorage (
                  `key` TEXT NOT NULL,
                  `value` TEXT,
                  PRIMARY KEY(`key`)
                )
            """.trimIndent())
            
            val contentValues = android.content.ContentValues().apply {
                put("key", "@kiosk_pin")
                put("value", pin)
            }
            db.insertWithOnConflict("catalystLocalStorage", null, contentValues, android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)
            db.close()
            
            android.util.Log.i("KioskModule", "PIN saved to AsyncStorage for UI")
            true
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to save PIN to storage: ${e.message}")
            false
        }
    }

    // ==================== Screen Scheduler Alarms ====================

    /**
     * Mirror the effective schedule for the native side (ScreenScheduleAlarms), so the
     * receivers and BootReceiver can chain the next alarm with no JS thread around.
     * [dailyJson] is the DaySchedule[] array, or "[]" when the legacy rule list is in
     * use, in which case only JS schedules.
     */
    @ReactMethod
    fun syncScreenSchedule(enabled: Boolean, dailyJson: String?, promise: Promise) {
        try {
            ScreenScheduleAlarms.sync(reactApplicationContext, enabled, dailyJson)
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to sync screen schedule: ${e.message}")
            promise.resolve(false)
        }
    }

    /**
     * Schedule a native alarm to wake the screen at a specific time
     * (AlarmManager.setAlarmClock, see ScreenScheduleAlarms). Needed because JS timers are
     * suspended once the screen is off via lockNow().
     *
     * @param wakeTimeMs Unix timestamp in milliseconds for the wake time
     */
    @ReactMethod
    fun scheduleScreenWake(wakeTimeMs: Double, promise: Promise) {
        try {
            val context = reactApplicationContext
            ScreenScheduleAlarms.setWake(context, wakeTimeMs.toLong())

            // Ensure keep-alive service is active to protect process from low memory killer
            try {
                KioskWatchdogService.startKeepAliveIfNeeded(context)
            } catch (e: Exception) {
                android.util.Log.w("KioskModule", "Could not start keep-alive watchdog: ${e.message}")
            }
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to schedule wake alarm: ${e.message}")
            promise.reject("ERROR", "Failed to schedule wake alarm: ${e.message}")
        }
    }

    /**
     * Schedule a native alarm to trigger sleep at a specific time.
     *
     * @param sleepTimeMs Unix timestamp in milliseconds for the sleep time
     */
    @ReactMethod
    fun scheduleScreenSleep(sleepTimeMs: Double, promise: Promise) {
        try {
            val context = reactApplicationContext
            ScreenScheduleAlarms.setSleep(context, sleepTimeMs.toLong())

            try {
                KioskWatchdogService.startKeepAliveIfNeeded(context)
            } catch (e: Exception) {
                android.util.Log.w("KioskModule", "Could not start keep-alive watchdog: ${e.message}")
            }
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to schedule sleep alarm: ${e.message}")
            promise.reject("ERROR", "Failed to schedule sleep alarm: ${e.message}")
        }
    }

    /**
     * Cancel all scheduled screen wake/sleep alarms.
     */
    @ReactMethod
    fun cancelScheduledScreenAlarms(promise: Promise) {
        try {
            ScreenScheduleAlarms.cancelAll(reactApplicationContext)
            android.util.Log.d("KioskModule", "All screen scheduler alarms cancelled")
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to cancel alarms: ${e.message}")
            promise.reject("ERROR", "Failed to cancel alarms: ${e.message}")
        }
    }

    /**
     * Open Android system settings.
     * Handles Lock Task Mode: temporarily stops lock task to allow navigation
     * to Settings. When the user returns to FreeKiosk, MainActivity.onResume()
     * automatically re-engages Lock Task Mode.
     *
     * @param settingsPage Optional specific settings page:
     *   "wifi", "sound", "display", "bluetooth", "location", "apps", "date"
     *   or null/empty to open the main settings screen.
     */
    @ReactMethod
    fun openAndroidSettings(settingsPage: String?, promise: Promise) {
        try {
            val action = when (settingsPage?.lowercase()) {
                "wifi", "wireless" -> android.provider.Settings.ACTION_WIFI_SETTINGS
                "sound", "volume", "audio" -> android.provider.Settings.ACTION_SOUND_SETTINGS
                "display", "screen", "brightness" -> android.provider.Settings.ACTION_DISPLAY_SETTINGS
                "bluetooth" -> android.provider.Settings.ACTION_BLUETOOTH_SETTINGS
                "location" -> android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS
                "apps", "applications" -> android.provider.Settings.ACTION_APPLICATION_SETTINGS
                "date", "time" -> android.provider.Settings.ACTION_DATE_SETTINGS
                "security" -> android.provider.Settings.ACTION_SECURITY_SETTINGS
                "accessibility" -> android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS
                "home", "launcher" -> android.provider.Settings.ACTION_HOME_SETTINGS
                else -> android.provider.Settings.ACTION_SETTINGS
            }

            val activity = reactApplicationContext.currentActivity

            // Check if we're in Lock Task Mode — must stop it before launching external activity
            val activityManager = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val wasInLockTask = activityManager.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE

            if (wasInLockTask && activity != null) {
                android.util.Log.d("KioskModule", "Temporarily stopping Lock Task to open Android settings")
                activity.runOnUiThread {
                    try {
                        activity.stopLockTask()
                        // Small delay to let the system process the lock task stop
                        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                            try {
                                val intent = Intent(action).apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                reactApplicationContext.startActivity(intent)
                                android.util.Log.d("KioskModule", "Opened Android settings (lock task paused): ${settingsPage ?: "main"}")
                            } catch (e: Exception) {
                                android.util.Log.e("KioskModule", "Failed to launch settings after unlock: ${e.message}")
                                // Re-lock if we failed to open settings
                                try { activity.startLockTask() } catch (_: Exception) {}
                            }
                        }, 300)
                        promise.resolve(true)
                    } catch (e: Exception) {
                        android.util.Log.e("KioskModule", "Failed to stop lock task: ${e.message}")
                        promise.reject("ERROR", "Failed to temporarily exit kiosk mode: ${e.message}")
                    }
                }
            } else {
                // Not in Lock Task Mode — just launch directly
                val intent = Intent(action).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactApplicationContext.startActivity(intent)
                android.util.Log.d("KioskModule", "Opened Android settings: ${settingsPage ?: "main"}")
                promise.resolve(true)
            }
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to open Android settings: ${e.message}")
            promise.reject("ERROR", "Failed to open Android settings: ${e.message}")
        }
    }

    /**
     * Read all managed app package names from AsyncStorage.
     * Used to add them to the lock task whitelist.
     */
    /**
     * Check if window.print() (Allow Printing) is enabled in settings (read from AsyncStorage)
     */
    /**
     * #268: whether the admin allowed the system "Allow USB debugging?" dialog in lock mode.
     * That dialog is an activity of SystemUI, which lock task keeps from coming to the front
     * unless the package is whitelisted. Off by default: with it on, anyone who can plug a
     * computer into the tablet can see the dialog and tap Allow.
     */
    private fun isUsbDebugDialogAllowed(): Boolean {
        return try {
            val dbPath = reactApplicationContext.getDatabasePath("RKStorage").absolutePath
            val db = android.database.sqlite.SQLiteDatabase.openDatabase(dbPath, null, android.database.sqlite.SQLiteDatabase.OPEN_READONLY)
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf("@kiosk_allow_usb_debug_dialog")
            )
            val result = cursor.moveToFirst() && cursor.getString(0) == "true"
            cursor.close()
            db.close()
            result
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not read the USB debugging dialog setting: ${e.message}")
            false
        }
    }

    private fun isWindowPrintEnabled(): Boolean {
        return try {
            val dbPath = reactApplicationContext.getDatabasePath("RKStorage").absolutePath
            val db = android.database.sqlite.SQLiteDatabase.openDatabase(dbPath, null, android.database.sqlite.SQLiteDatabase.OPEN_READONLY)
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf("@kiosk_print_enabled")
            )
            val result = if (cursor.moveToFirst()) {
                cursor.getString(0) == "true"
            } else {
                false
            }
            cursor.close()
            db.close()
            result
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not read print enabled setting: ${e.message}")
            false
        }
    }

    /**
     * Dynamically discover all print spooler/service packages installed on the device.
     * Covers com.android.printspooler, Samsung Print Service, HP Print, etc.
     */
    private fun getPrintSpoolerPackages(): List<String> {
        val packages = mutableSetOf<String>()
        packages.add("com.android.printspooler")
        try {
            val printServices = reactApplicationContext.packageManager.queryIntentServices(
                Intent("android.printservice.PrintService"),
                PackageManager.GET_META_DATA
            )
            for (service in printServices) {
                service.serviceInfo?.packageName?.let { pkg ->
                    packages.add(pkg)
                }
            }
            android.util.Log.d("KioskModule", "Print spooler packages for whitelist: $packages")
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not discover print services: ${e.message}")
        }
        return packages.toList()
    }

    private fun getEmergencyDialerPackages(): List<String> {
        val packages = mutableSetOf<String>()
        val emergencyIntents = listOf(
            Intent(emergencyDialerAction).addCategory(Intent.CATEGORY_DEFAULT),
            Intent(emergencyDialAction).addCategory(Intent.CATEGORY_DEFAULT),
        )
        try {
            emergencyIntents.forEach { emergencyIntent ->
                reactApplicationContext.packageManager.resolveActivity(
                    emergencyIntent, PackageManager.MATCH_DEFAULT_ONLY
                )?.activityInfo?.packageName?.let { packages.add(it) }

                reactApplicationContext.packageManager.queryIntentActivities(
                    emergencyIntent, PackageManager.MATCH_DEFAULT_ONLY
                ).forEach { info ->
                    info.activityInfo?.packageName?.let { packages.add(it) }
                }
            }
            packages.add("com.android.phone")
            android.util.Log.d("KioskModule", "Emergency dialer packages for whitelist: $packages")
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not resolve emergency dialer packages: ${e.message}")
        }
        return packages.toList()
    }

    private fun createEmergencyDialIntent(): Intent {
        val intent = Intent(emergencyDialerAction).apply {
            addCategory(Intent.CATEGORY_DEFAULT)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        try {
            val activityInfo = listOf(
                Intent(emergencyDialerAction).addCategory(Intent.CATEGORY_DEFAULT),
                Intent(emergencyDialAction).addCategory(Intent.CATEGORY_DEFAULT),
            ).asSequence()
                .flatMap { emergencyIntent ->
                    reactApplicationContext.packageManager.queryIntentActivities(
                        emergencyIntent,
                        PackageManager.MATCH_DEFAULT_ONLY
                    ).asSequence()
                }
                .mapNotNull { it.activityInfo }
                .firstOrNull()

            if (activityInfo?.packageName != null && activityInfo.name != null) {
                intent.component = ComponentName(activityInfo.packageName, activityInfo.name)
                android.util.Log.d(
                    "KioskModule",
                    "Launching emergency dialer component: ${activityInfo.packageName}/${activityInfo.name}"
                )
            } else {
                intent.component = ComponentName("com.android.phone", "com.android.phone.EmergencyDialer")
                android.util.Log.d("KioskModule", "Launching fallback emergency dialer component: com.android.phone/.EmergencyDialer")
            }
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not choose emergency dialer component: ${e.message}")
            intent.component = ComponentName("com.android.phone", "com.android.phone.EmergencyDialer")
        }
        return intent
    }

    private fun ensureEmergencyDialerWhitelisted() {
        try {
            val dpm = reactApplicationContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) return

            val adminComponent = ComponentName(reactApplicationContext, DeviceAdminReceiver::class.java)
            // Android 7 cannot read the whitelist back: leave it as the lock task start built it.
            val currentPackages = (LockTaskCompat.readPackages(dpm, adminComponent) ?: return).toMutableSet()
            val updatedPackages = currentPackages.toMutableSet()
            updatedPackages.addAll(getEmergencyDialerPackages())

            if (updatedPackages != currentPackages) {
                dpm.setLockTaskPackages(adminComponent, updatedPackages.toTypedArray())
                android.util.Log.d("KioskModule", "Updated lock task whitelist for emergency dialer: $updatedPackages")
            }
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not update emergency dialer whitelist: ${e.message}")
        }
    }

    private fun getManagedAppPackages(): List<String> {
        return try {
            val dbPath = reactApplicationContext.getDatabasePath("RKStorage").absolutePath
            val db = android.database.sqlite.SQLiteDatabase.openDatabase(dbPath, null, android.database.sqlite.SQLiteDatabase.OPEN_READONLY)
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf("@kiosk_managed_apps")
            )
            val result = if (cursor.moveToFirst()) {
                val json = cursor.getString(0) ?: "[]"
                val apps = org.json.JSONArray(json)
                val packages = mutableListOf<String>()
                for (i in 0 until apps.length()) {
                    val app = apps.getJSONObject(i)
                    val pkg = app.getString("packageName")
                    // Verify app is still installed
                    try {
                        reactApplicationContext.packageManager.getPackageInfo(pkg, 0)
                        packages.add(pkg)
                    } catch (e: Exception) {
                        android.util.Log.w("KioskModule", "Managed app not installed, skipping: $pkg")
                    }
                }
                packages
            } else {
                emptyList()
            }
            cursor.close()
            db.close()
            result
        } catch (e: Exception) {
            android.util.Log.w("KioskModule", "Could not read managed apps: ${e.message}")
            emptyList()
        }
    }

    // ==================== DEVICE STATUS (for Cloud Sync) ====================

    @ReactMethod
    fun getBatteryStatus(promise: Promise) {
        try {
            val intentFilter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
            val batteryIntent = reactApplicationContext.registerReceiver(null, intentFilter)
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
            val temperature = (batteryIntent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0
            val map = Arguments.createMap()
            map.putInt("level", percentage)
            map.putBoolean("charging", isCharging)
            map.putString("plugged", pluggedType)
            map.putDouble("temperature", temperature)
            map.putBoolean("present", batteryIntent?.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true) ?: true)
            promise.resolve(map)
        } catch (e: Exception) {
            val map = Arguments.createMap()
            map.putInt("level", 0)
            map.putBoolean("charging", false)
            map.putString("plugged", "none")
            map.putDouble("temperature", 0.0)
            promise.resolve(map)
        }
    }

    @ReactMethod
    fun getWifiInfo(promise: Promise) {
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
            val wifiInfoObj: WifiInfo? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && capabilities != null) {
                capabilities.transportInfo as? WifiInfo
            } else {
                val wifiManager = reactApplicationContext.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                @Suppress("DEPRECATION")
                wifiManager.connectionInfo
            }
            val rawSsid = wifiInfoObj?.ssid?.replace("\"", "")?.trim() ?: ""
            val ssid = if (rawSsid.isNotEmpty() && rawSsid != "<unknown ssid>" && rawSsid != "0x") rawSsid else ""
            val rssi = wifiInfoObj?.rssi ?: -100
            val map = Arguments.createMap()
            map.putString("ssid", ssid)
            map.putInt("rssi", rssi)
            map.putBoolean("connected", isConnected)
            // A TV box is often on Ethernet only: Wi-Fi then reads as disconnected while the device is online
            map.putBoolean("ethernet", capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true)
            map.putString("ipAddress", getIpAddress())
            promise.resolve(map)
        } catch (e: Exception) {
            val map = Arguments.createMap()
            map.putString("ssid", "")
            map.putInt("rssi", 0)
            map.putBoolean("connected", false)
            map.putString("ipAddress", "0.0.0.0")
            promise.resolve(map)
        }
    }

    @ReactMethod
    fun getLocalIpAddress(promise: Promise) {
        promise.resolve(getIpAddress())
    }

    @ReactMethod
    fun getStorageInfo(promise: Promise) {
        try {
            val stat = StatFs(Environment.getDataDirectory().path)
            val blockSize = stat.blockSizeLong
            val totalMB = (stat.blockCountLong * blockSize / (1024 * 1024)).toInt()
            val availableMB = (stat.availableBlocksLong * blockSize / (1024 * 1024)).toInt()
            val map = Arguments.createMap()
            map.putInt("totalMB", totalMB)
            map.putInt("availableMB", availableMB)
            map.putInt("usedMB", totalMB - availableMB)
            promise.resolve(map)
        } catch (e: Exception) {
            val map = Arguments.createMap()
            map.putInt("totalMB", 0)
            map.putInt("availableMB", 0)
            map.putInt("usedMB", 0)
            promise.resolve(map)
        }
    }

    @ReactMethod
    fun getMemoryInfo(promise: Promise) {
        try {
            val am = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val memInfo = ActivityManager.MemoryInfo()
            am.getMemoryInfo(memInfo)
            val totalMB = (memInfo.totalMem / (1024 * 1024)).toInt()
            val availableMB = (memInfo.availMem / (1024 * 1024)).toInt()
            val map = Arguments.createMap()
            map.putInt("totalMB", totalMB)
            map.putInt("availableMB", availableMB)
            map.putInt("usedMB", totalMB - availableMB)
            promise.resolve(map)
        } catch (e: Exception) {
            val map = Arguments.createMap()
            map.putInt("totalMB", 0)
            map.putInt("availableMB", 0)
            map.putInt("usedMB", 0)
            promise.resolve(map)
        }
    }

    @ReactMethod
    fun getSystemInfo(promise: Promise) {
        val map = Arguments.createMap()
        map.putString("model", android.os.Build.MODEL ?: "")
        map.putString("manufacturer", android.os.Build.MANUFACTURER ?: "")
        map.putString("androidVersion", android.os.Build.VERSION.RELEASE ?: "")
        map.putString("serial", if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) "unknown" else
            @Suppress("DEPRECATION") (android.os.Build.SERIAL ?: ""))
        map.putLong("uptimeSeconds", android.os.SystemClock.elapsedRealtime() / 1000)
        promise.resolve(map)
    }

    private fun getIpAddress(): String {
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                val addresses = iface.inetAddresses
                while (addresses.hasMoreElements()) {
                    val addr = addresses.nextElement()
                    if (!addr.isLoopbackAddress && addr is Inet4Address) {
                        return addr.hostAddress ?: "0.0.0.0"
                    }
                }
            }
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "Failed to get IP: ${e.message}")
        }
        return "0.0.0.0"
    }

    @ReactMethod
    fun bringToFront(promise: Promise) {
        try {
            val am = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val tasks = am.appTasks
            for (task in tasks) {
                if (task.taskInfo?.baseActivity?.packageName == reactApplicationContext.packageName) {
                    MainActivity.screensaverReturn = true
                    task.moveToFront()
                    promise.resolve(true)
                    return
                }
            }
            // Fallback: reorder existing MainActivity to front without creating new instance
            MainActivity.screensaverReturn = true
            val intent = Intent(reactApplicationContext, MainActivity::class.java)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            reactApplicationContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ERROR", "bringToFront failed: ${e.message}")
        }
    }

    /**
     * Enable or disable "Keep OTG Always On" (Nyalakan OTG Selalu).
     * Persists to FreeKioskSettings, applies known OEM OTG settings where permitted,
     * and ensures KioskWatchdogService stays alive to periodically keep USB host active.
     */
    @ReactMethod
    fun setOtgAlwaysOn(enabled: Boolean, promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val prefs = ctx.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
            prefs.edit().putBoolean("otg_always_on", enabled).apply()
            if (enabled) {
                applyOtgAlwaysOnSetting(ctx)
                KioskWatchdogService.startKeepAliveIfNeeded(ctx)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("KioskModule", "setOtgAlwaysOn failed: ${e.message}")
            promise.resolve(false)
        }
    }

    /**
     * Return the number of currently attached USB/OTG devices via UsbManager.
     */
    @ReactMethod
    fun getConnectedUsbDevicesCount(promise: Promise) {
        try {
            val usbManager = reactApplicationContext.getSystemService(Context.USB_SERVICE) as? UsbManager
            val count = usbManager?.deviceList?.size ?: 0
            promise.resolve(count)
        } catch (e: Exception) {
            promise.resolve(0)
        }
    }

    /**
     * Open OEM / Android USB OTG settings page so the user can toggle hardware OTG if
     * their tablet's firmware requires an initial manual toggle in System Settings.
     */
    @ReactMethod
    fun openOemOtgSettings(promise: Promise) {
        val ctx = reactApplicationContext
        val candidates = listOf(
            // Oppo / Realme ColorOS OTG setting
            Intent().apply {
                component = ComponentName("com.android.settings", "com.android.settings.Settings\$OtgSettingsActivity")
            },
            Intent("android.settings.OTG_SETTINGS"),
            // Vivo / iQOO
            Intent().apply {
                component = ComponentName("com.android.settings", "com.vivo.settings.OtgSettingsActivity")
            },
            // Generic Connected Devices / USB
            Intent("android.settings.CONNECTED_DEVICES_SETTINGS"),
            Intent(Settings.ACTION_SETTINGS)
        )
        for (intent in candidates) {
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(intent)
                promise.resolve(true)
                return
            } catch (_: Exception) {
                // try next candidate
            }
        }
        promise.resolve(false)
    }

    /**
     * Enable or disable Thermal Protection (auto-dismiss overheat popups + cool-down brightness cap).
     */
    @ReactMethod
    fun setThermalProtectionEnabled(enabled: Boolean, promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val prefs = ctx.getSharedPreferences("FreeKioskSettings", Context.MODE_PRIVATE)
            prefs.edit().putBoolean("thermal_protection_enabled", enabled).apply()
            if (enabled) {
                checkAndHandleThermalState(ctx)
                KioskWatchdogService.startKeepAliveIfNeeded(ctx)
            } else {
                // Lifts any active cap and restores the brightness it had lowered.
                checkAndHandleThermalState(ctx)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    /**
     * Return current battery temperature, overheat/charging status, cooling-down state,
     * and whether FreeKioskAccessibilityService is active for auto-dismissing overheat popups.
     */
    @ReactMethod
    fun getThermalStatus(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val batteryIntent = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val tempTenths = batteryIntent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0
            val tempC = tempTenths / 10.0
            val health = batteryIntent?.getIntExtra(BatteryManager.EXTRA_HEALTH, BatteryManager.BATTERY_HEALTH_UNKNOWN)
                ?: BatteryManager.BATTERY_HEALTH_UNKNOWN
            val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN)
                ?: BatteryManager.BATTERY_STATUS_UNKNOWN
            val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                status == BatteryManager.BATTERY_STATUS_FULL
            val isOverheating = (tempC >= THERMAL_HOT_C) || (health == BatteryManager.BATTERY_HEALTH_OVERHEAT)

            val map = Arguments.createMap().apply {
                putDouble("temperatureC", tempC)
                putBoolean("isOverheating", isOverheating)
                putBoolean("isCharging", isCharging)
                putBoolean("isCoolingDown", isThermalCoolingDown)
                putInt("level", thermalLevel)
                putDouble("brightnessCap", BrightnessPrefs.thermalCap.toDouble())
                putBoolean("isAccessibilityEnabled", FreeKioskAccessibilityService.isRunning())
            }
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("ERROR", "Failed to get thermal status: ${e.message}")
        }
    }

    /**
     * Open Android Accessibility Settings so the user can enable FreeKiosk Accessibility Service
     * (required for auto-clicking system overheat pop-ups).
     */
    @ReactMethod
    fun openAccessibilitySettings(promise: Promise) {
        try {
            val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            reactApplicationContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }
}
