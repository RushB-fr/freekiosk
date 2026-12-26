package com.freekiosk

import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.os.Handler
import android.os.Looper
import android.provider.Settings

class BootReceiver : BroadcastReceiver() {

    companion object {
        /** Wait before the legacy path launches MainActivity, to ensure the system is ready
         *  (important for Android 9, v1.2.1). BootSplashActivity covers this wait. */
        private const val BOOT_LAUNCH_DELAY_MS = 3000L

        /**
         * DE (Device Encrypted) SharedPreferences that can be read even before the user
         * unlocks the device (i.e. at ACTION_LOCKED_BOOT_COMPLETED time).
         * We persist the kiosk "should fast-boot-lock" flag here so we can honour it
         * early in the boot sequence without touching CE (user-encrypted) SQLite.
         *
         * Written at every BOOT_COMPLETED (after CE is available) and also called from
         * KioskModule when kiosk/auto-launch settings change at runtime.
         */
        const val DE_PREFS_NAME = "kiosk_de_boot_prefs"
        const val DE_KEY_FAST_BOOT_LOCK = "fast_boot_lock_enabled"

        /**
         * #199 — Opt-in "system screen-lock compatibility". Cached in DE storage (like the
         * fast-boot flag) so it is readable at ACTION_LOCKED_BOOT_COMPLETED, before the user
         * unlocks and CE storage (AsyncStorage) becomes available. Default false → no behavior
         * change for anyone who hasn't enabled it.
         */
        const val DE_KEY_SCREEN_LOCK_COMPAT = "screen_lock_compat_enabled"

        /**
         * Whether the next boot shows BootSplashActivity already at LOCKED_BOOT_COMPLETED: auto-launch
         * on and no Device Owner boot lock. BOOT_COMPLETED only comes once the system launcher has
         * settled (5-6 s later on an Amazon Fire), and the launcher shows in the meantime.
         */
        const val DE_KEY_BOOT_SPLASH = "boot_splash_enabled"

        fun updateBootSplashFlag(context: Context, enabled: Boolean) {
            try {
                context.createDeviceProtectedStorageContext()
                    .getSharedPreferences(DE_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit().putBoolean(DE_KEY_BOOT_SPLASH, enabled).apply()
            } catch (e: Exception) {
                DebugLog.errorProduction("BootReceiver", "Failed to update DE boot splash flag: ${e.message}")
            }
        }

        fun readBootSplashFlag(context: Context): Boolean {
            return try {
                context.createDeviceProtectedStorageContext()
                    .getSharedPreferences(DE_PREFS_NAME, Context.MODE_PRIVATE)
                    .getBoolean(DE_KEY_BOOT_SPLASH, false)
            } catch (e: Exception) {
                false
            }
        }

        fun updateDeBootFlag(context: Context, enabled: Boolean) {
            try {
                val deCtx = context.createDeviceProtectedStorageContext()
                deCtx.getSharedPreferences(DE_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit().putBoolean(DE_KEY_FAST_BOOT_LOCK, enabled).apply()
                DebugLog.d("BootReceiver", "DE boot flag updated: $enabled")
            } catch (e: Exception) {
                DebugLog.errorProduction("BootReceiver", "Failed to update DE boot flag: ${e.message}")
            }
        }

        fun readDeBootFlag(context: Context): Boolean {
            return try {
                val deCtx = context.createDeviceProtectedStorageContext()
                deCtx.getSharedPreferences(DE_PREFS_NAME, Context.MODE_PRIVATE)
                    .getBoolean(DE_KEY_FAST_BOOT_LOCK, false)
            } catch (e: Exception) {
                false
            }
        }

        /** #199 — Persist the opt-in screen-lock compatibility flag to DE storage. Called from
         *  KioskModule the instant the user toggles the setting (so the very next boot honours it)
         *  and again on every BOOT_COMPLETED to self-heal. */
        fun updateScreenLockCompatFlag(context: Context, enabled: Boolean) {
            try {
                val deCtx = context.createDeviceProtectedStorageContext()
                deCtx.getSharedPreferences(DE_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit().putBoolean(DE_KEY_SCREEN_LOCK_COMPAT, enabled).apply()
                DebugLog.d("BootReceiver", "DE screen-lock-compat flag updated: $enabled")
            } catch (e: Exception) {
                DebugLog.errorProduction("BootReceiver", "Failed to update DE compat flag: ${e.message}")
            }
        }

        fun readScreenLockCompatFlag(context: Context): Boolean {
            return try {
                val deCtx = context.createDeviceProtectedStorageContext()
                deCtx.getSharedPreferences(DE_PREFS_NAME, Context.MODE_PRIVATE)
                    .getBoolean(DE_KEY_SCREEN_LOCK_COMPAT, false)
            } catch (e: Exception) {
                false
            }
        }

        /** True when a secure lock screen (PIN / pattern / password) is configured on the device.
         *  Queryable early at boot — it does not depend on CE storage being unlocked. */
        fun isDeviceSecure(context: Context): Boolean {
            return try {
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as android.app.KeyguardManager
                km.isDeviceSecure
            } catch (e: Exception) {
                false
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            handlePackageReplaced(context)
            return
        }

        if (intent.action == Intent.ACTION_BOOT_COMPLETED ||
            intent.action == "android.intent.action.QUICKBOOT_POWERON" ||
            intent.action == "android.intent.action.REBOOT" ||
            intent.action == Intent.ACTION_LOCKED_BOOT_COMPLETED) {

            DebugLog.d("BootReceiver", "Boot detected: ${intent.action}")

            // ── LOCKED_BOOT_COMPLETED: CE (user-encrypted) storage is NOT yet available ──
            // Any read from RKStorage (SQLite) will fail and return its safe default (false).
            // We instead read the DE SharedPreferences flag that was saved on the previous
            // BOOT_COMPLETED and is still readable because DE storage is always unlocked.
            if (intent.action == Intent.ACTION_LOCKED_BOOT_COMPLETED) {
                // #199 — When screen-lock compatibility is opt-in ON *and* a secure lock screen is
                // actually set, do NOT fast-boot-lock: let the secure keyguard own the boot so the
                // user can enter their password (CE then unlocks) and FreeKiosk starts cleanly at
                // BOOT_COMPLETED. Without this, the kiosk lock-task fights the secure keyguard here
                // and the device can dead-loop. Gated on both conditions → zero change when the
                // setting is off or no screen-lock is configured.
                val compatActive = readScreenLockCompatFlag(context) && isDeviceSecure(context)
                if (readDeBootFlag(context) && !compatActive) {
                    DebugLog.d("BootReceiver", "LOCKED_BOOT: DE flag=true — launching BootLockActivity immediately")
                    try {
                        val lockIntent = Intent(context, BootLockActivity::class.java)
                        lockIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        context.startActivity(lockIntent)
                    } catch (e: Exception) {
                        DebugLog.errorProduction("BootReceiver", "BootLockActivity failed at LOCKED_BOOT: ${e.message}")
                    }
                } else if (compatActive) {
                    DebugLog.d("BootReceiver", "LOCKED_BOOT: screen-lock compatibility active + device secure — deferring to the keyguard; FreeKiosk will start at BOOT_COMPLETED")
                } else {
                    DebugLog.d("BootReceiver", "LOCKED_BOOT: DE flag=false — skipping BootLockActivity")
                    // Not over a secure lock screen: the splash would hide it, and the user could not
                    // enter the credential (see #222).
                    if (readBootSplashFlag(context) && !isDeviceSecure(context)) {
                        showBootSplash(context)
                    }
                }
                // Do NOT start services yet — their SQLite reads also need CE storage.
                return
            }

            // ── From here: BOOT_COMPLETED / QUICKBOOT / REBOOT — CE storage is available ──

            // Re-enable accessibility service if Device Owner (includes managed apps whitelist)
            reEnableAccessibilityIfDeviceOwner(context)

            // #312: alarms do not survive a reboot. Before the auto-launch check below, so the
            // schedule runs even on a device that does not start FreeKiosk at boot.
            ScheduledReboot.arm(context)

            // Check if auto-launch is enabled before doing anything else
            if (!isAutoLaunchEnabled(context)) {
                DebugLog.d("BootReceiver", "Auto-launch is disabled, not starting app")
                // Update DE flag so next LOCKED_BOOT_COMPLETED also respects the setting
                updateDeBootFlag(context, false)
                updateBootSplashFlag(context, false)
                return
            }

            // #199 — Persist the opt-in screen-lock compatibility setting to DE storage so the
            // next LOCKED_BOOT_COMPLETED can read it before CE unlocks. CE is available now.
            val compatSetting = isScreenLockCompatSetting(context)
            updateScreenLockCompatFlag(context, compatSetting)

            // Persist current "fast boot lock" eligibility to DE storage for next boot.
            // When compatibility mode is on AND a secure screen-lock is set, suppress fast-boot-lock
            // so we don't fight the secure keyguard at boot; FreeKiosk still starts via the normal
            // path below (this BOOT_COMPLETED fires after the user unlocks). Off → unchanged.
            val screenLockCompatActive = compatSetting && isDeviceSecure(context)
            val fastLock = shouldUseFastBootLock(context) && !screenLockCompatActive
            updateDeBootFlag(context, fastLock)
            updateBootSplashFlag(context, !fastLock)

            // ── #98 fix: launch BootLockActivity IMMEDIATELY if Device Owner + kiosk ──
            // This locks the device in < 1 second, before React Native loads.
            // BootLockActivity will then launch MainActivity itself.
            // If BootLockActivity was already started by LOCKED_BOOT_COMPLETED, it keeps
            // running its poll loop on its own.
            // #501: so it is not started again while it is alive. Starting a singleTask
            // activity again clears what sits above it in its task, here MainActivity, and on
            // Android 7 the boot screen stays alive under MainActivity after the hand-off.
            if (fastLock && BootLockActivity.isAlive) {
                DebugLog.d("BootReceiver", "Fast boot-lock: BootLockActivity already running, not restarted")
            } else if (fastLock) {
                DebugLog.d("BootReceiver", "Fast boot-lock: launching BootLockActivity")
                try {
                    val lockIntent = Intent(context, BootLockActivity::class.java)
                    lockIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(lockIntent)
                } catch (e: Exception) {
                    DebugLog.errorProduction("BootReceiver", "BootLockActivity failed, falling back: ${e.message}")
                    // Fall through to legacy path below
                    launchMainActivityLegacy(context)
                }
            } else {
                // Non-Device-Owner path: use the original delayed launch, with a native loading
                // screen in front at once so the system launcher does not show while it waits.
                showBootSplash(context)
                launchMainActivityLegacy(context)
            }

            // ── #96 fix: start KioskWatchdogService (START_STICKY) ──
            startKioskWatchdogIfNeeded(context)

            // Start BackgroundAppMonitorService for keep-alive apps
            startBackgroundMonitorIfNeeded(context)
        }
    }

    /**
     * Determine whether we can use the fast BootLockActivity path.
     * Requires: Device Owner + kiosk mode enabled.
     */
    private fun shouldUseFastBootLock(context: Context): Boolean {
        return try {
            val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val isDeviceOwner = dpm.isDeviceOwnerApp(context.packageName)
            val kioskEnabled = isKioskEnabled(context)
            DebugLog.d("BootReceiver", "Fast boot-lock check: DO=$isDeviceOwner, kiosk=$kioskEnabled")
            isDeviceOwner && kioskEnabled
        } catch (e: Exception) {
            false
        }
    }

    /**
     * Read kiosk_enabled from AsyncStorage.
     */
    /**
     * The app was just updated (sideload, Play Store, or a cloud `install_apk` that
     * replaces FreeKiosk itself).
     *
     * Android restarts the process only for what it still binds, in practice the
     * accessibility service, and never recreates MainActivity. In External App mode the
     * launched app keeps the foreground, so nothing brings FreeKiosk back: the device is
     * left with no watchdog, no overlay and no cloud heartbeat until somebody returns to
     * it by hand, which on an unattended kiosk means never. Observed on a release build:
     * after `install -r` the log reads "Start proc for service FreeKioskAccessibilityService"
     * and MainActivity is simply never created.
     *
     * Restart the services, and bring the activity back when the device is configured to
     * run unattended. A plain user who just updated from the Play Store is left alone:
     * yanking the app to the foreground unprompted would be worse than the problem.
     */
    private fun handlePackageReplaced(context: Context) {
        DebugLog.d("BootReceiver", "Package replaced - restoring kiosk services")
        startKioskWatchdogIfNeeded(context)
        // #312: re-arm the scheduled reboot, whatever the update did to the app's alarms
        ScheduledReboot.arm(context)

        if (!shouldRunUnattended(context)) {
            DebugLog.d("BootReceiver", "Package replaced - not an unattended device, leaving it alone")
            return
        }

        try {
            val launchIntent = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            context.startActivity(launchIntent)
            DebugLog.d("BootReceiver", "Package replaced - MainActivity relaunched")
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Failed to relaunch after update: ${e.message}")
        }
    }

    /** True when FreeKiosk is expected to keep running without anyone touching the device. */
    private fun shouldRunUnattended(context: Context): Boolean =
        isKioskEnabled(context) ||
            readFlag(context, "@cloud_enrolled") ||
            readFlag(context, "@kiosk_mqtt_enabled") ||
            readString(context, "@kiosk_display_mode") == "external_app"

    /** Read a boolean AsyncStorage flag without going through the JS bridge. */
    private fun readFlag(context: Context, key: String): Boolean =
        readString(context, key) == "true"

    private fun readString(context: Context, key: String): String? {
        return try {
            val dbPath = context.getDatabasePath("RKStorage").absolutePath
            val db = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY)
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?", arrayOf(key))
            val value = if (cursor.moveToFirst()) cursor.getString(0) else null
            cursor.close()
            db.close()
            value
        } catch (e: Exception) {
            DebugLog.d("BootReceiver", "Cannot read $key: ${e.message}")
            null
        }
    }

    private fun isKioskEnabled(context: Context): Boolean {
        return try {
            val dbPath = context.getDatabasePath("RKStorage").absolutePath
            val db = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY)
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf("@kiosk_enabled"))
            val enabled = if (cursor.moveToFirst()) cursor.getString(0) == "true" else false
            cursor.close()
            db.close()
            enabled
        } catch (e: Exception) {
            false
        }
    }

    /**
     * #199 — Read the opt-in "system screen-lock compatibility" setting from AsyncStorage (CE).
     * Only callable once CE storage is available (BOOT_COMPLETED), not at LOCKED_BOOT.
     */
    private fun isScreenLockCompatSetting(context: Context): Boolean {
        return try {
            val dbPath = context.getDatabasePath("RKStorage").absolutePath
            val db = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY)
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf("@kiosk_screen_lock_compat"))
            val enabled = if (cursor.moveToFirst()) cursor.getString(0) == "true" else false
            cursor.close()
            db.close()
            enabled
        } catch (e: Exception) {
            false
        }
    }

    /**
     * Shows BootSplashActivity until MainActivity starts (non-Device-Owner installs). Skipped when
     * MainActivity already runs, as it does when FreeKiosk is the HOME app.
     */
    private fun showBootSplash(context: Context) {
        if (MainActivity.hasStarted) {
            DebugLog.d("BootReceiver", "Boot splash: MainActivity already running, not shown")
            return
        }
        try {
            val splashIntent = Intent(context, BootSplashActivity::class.java)
            splashIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(splashIntent)
            DebugLog.d("BootReceiver", "Boot splash shown")
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Boot splash failed: ${e.message}")
        }
    }

    /**
     * Called by BootSplashActivity once the user storage is unlocked, seconds before
     * BOOT_COMPLETED. Reads the settings themselves, not the DE flag: that one is from the last
     * boot. With apps to launch on boot nothing happens here: the legacy path starts those first,
     * so that FreeKiosk ends up in front of them.
     */
    internal fun launchMainActivityAtUnlock(context: Context) {
        if (MainActivity.hasStarted) return
        if (!isAutoLaunchEnabled(context) || getManagedAppsForBoot(context).isNotEmpty()) {
            DebugLog.d("BootReceiver", "User unlocked: leaving the launch to BOOT_COMPLETED")
            return
        }
        startMainActivity(context)
    }

    private fun startMainActivity(context: Context) {
        val launchIntent = Intent(context, MainActivity::class.java)
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)

        try {
            context.startActivity(launchIntent)
            DebugLog.d("BootReceiver", "Successfully launched MainActivity")
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Failed to launch app: ${e.message}")
        }
    }

    /**
     * Legacy path: delayed launch of MainActivity (for non-Device-Owner installs).
     */
    private fun launchMainActivityLegacy(context: Context) {
        Handler(Looper.getMainLooper()).postDelayed({
            DebugLog.d("BootReceiver", "Legacy path: launching MainActivity")

            // Launch background apps on a worker thread — launchBackgroundApps() uses
            // Thread.sleep() between apps, which must not run on the main looper.
            // MainActivity is launched 1 s later via a nested postDelayed so the main
            // thread stays unblocked throughout (no ANR risk on Android 14+ devices).
            val mainHandler = Handler(Looper.getMainLooper())
            Thread {
                launchBackgroundApps(context)
                mainHandler.postDelayed({
                    // FreeKiosk is usually the HOME app, so Android has already started it
                    // by now, and in External App mode it has already launched the app.
                    // Launching MainActivity again pulled FreeKiosk back over that app ~4 s
                    // after boot, and the resume it caused read as a return from the app.
                    if (MainActivity.hasStarted) {
                        DebugLog.d("BootReceiver", "Legacy path: MainActivity already running, not relaunching")
                        return@postDelayed
                    }
                    startMainActivity(context)
                }, 1000)
            }.start()
        }, BOOT_LAUNCH_DELAY_MS)
    }

    /**
     * Start KioskWatchdogService if kiosk mode is enabled (#96).
     * The service uses START_STICKY so Android restarts it after OOM kills.
     */
    private fun startKioskWatchdogIfNeeded(context: Context) {
        try {
            if (isKioskEnabled(context)) {
                KioskWatchdogService.startForKiosk(context)
            } else {
                // #234: without Lock Mode there is no foreground service at all, so the
                // process (and the MQTT connection with it) is fair game for the OEM
                // battery manager. Keep it alive when MQTT is on; no-op otherwise.
                KioskWatchdogService.startKeepAliveIfNeeded(context)
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Failed to start KioskWatchdogService: ${e.message}")
        }
    }
    
    /**
     * Re-enable the accessibility service after boot if the app is Device Owner.
     * Android 13+ can disable accessibility services of sideloaded apps after reboot.
     * Also re-applies the managed apps accessibility whitelist.
     */
    private fun reEnableAccessibilityIfDeviceOwner(context: Context) {
        try {
            val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            if (!dpm.isDeviceOwnerApp(context.packageName)) {
                DebugLog.d("BootReceiver", "Not Device Owner, skipping accessibility re-enable")
                return
            }

            val adminComponent = ComponentName(context, DeviceAdminReceiver::class.java)
            val serviceComponent = ComponentName(context, FreeKioskAccessibilityService::class.java)
            val serviceName = "${context.packageName}/${serviceComponent.className}"

            // Build permitted list: FreeKiosk + managed apps with allowAccessibility=true
            val permitted = mutableListOf(context.packageName)
            permitted.addAll(getManagedAppsWithAccessibility(context))
            
            dpm.setPermittedAccessibilityServices(adminComponent, permitted.distinct())
            DebugLog.d("BootReceiver", "Permitted accessibility services: $permitted")

            // Check if FreeKiosk's own service is already enabled
            val currentServices = Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
            ) ?: ""

            if (!currentServices.contains(serviceName)) {
                val newServices = if (currentServices.isEmpty()) serviceName
                    else "$currentServices:$serviceName"
                try {
                    Settings.Secure.putString(
                        context.contentResolver,
                        Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
                        newServices
                    )
                    Settings.Secure.putString(
                        context.contentResolver,
                        Settings.Secure.ACCESSIBILITY_ENABLED,
                        "1"
                    )
                    DebugLog.d("BootReceiver", "Accessibility service re-enabled after boot")
                } catch (se: SecurityException) {
                    DebugLog.errorProduction("BootReceiver", 
                        "WRITE_SECURE_SETTINGS not granted — cannot auto-enable accessibility service. " +
                        "Grant via ADB: adb shell pm grant ${context.packageName} android.permission.WRITE_SECURE_SETTINGS")
                }
            } else {
                DebugLog.d("BootReceiver", "Accessibility service already enabled")
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Failed to re-enable accessibility: ${e.message}")
        }
    }

    /**
     * Launch managed apps that have launchOnBoot=true.
     * They are launched in the background (not brought to foreground).
     */
    private fun launchBackgroundApps(context: Context) {
        try {
            val apps = getManagedAppsForBoot(context)
            if (apps.isEmpty()) {
                DebugLog.d("BootReceiver", "No background apps to launch on boot")
                return
            }
            
            val pm = context.packageManager
            for (packageName in apps) {
                try {
                    // Verify app is installed first
                    try {
                        pm.getPackageInfo(packageName, 0)
                    } catch (e: android.content.pm.PackageManager.NameNotFoundException) {
                        DebugLog.d("BootReceiver", "Boot app not installed, skipping: $packageName")
                        continue
                    }
                    
                    val launchIntent = pm.launchIntentFor(packageName)
                    if (launchIntent != null) {
                        launchIntent.addFlags(
                            Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_NO_ANIMATION
                        )
                        context.startActivity(launchIntent)
                        DebugLog.d("BootReceiver", "Boot app launched: $packageName")
                        // Small delay between launches to avoid overwhelming the system
                        Thread.sleep(500)
                    } else {
                        DebugLog.d("BootReceiver", "No launch intent for boot app: $packageName")
                    }
                } catch (e: Exception) {
                    DebugLog.errorProduction("BootReceiver", "Failed to launch boot app $packageName: ${e.message}")
                }
            }
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Error launching boot apps: ${e.message}")
        }
    }

    /**
     * Start the BackgroundAppMonitorService if any managed app has keepAlive=true.
     */
    private fun startBackgroundMonitorIfNeeded(context: Context) {
        try {
            val keepAliveApps = getManagedAppsForKeepAlive(context)
            if (keepAliveApps.isEmpty()) {
                DebugLog.d("BootReceiver", "No keep-alive apps configured, skipping BackgroundAppMonitorService")
                return
            }
            
            val serviceIntent = Intent(context, BackgroundAppMonitorService::class.java)
            try {
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                    context.startForegroundService(serviceIntent)
                } else {
                    context.startService(serviceIntent)
                }
            } catch (e: Exception) {
                DebugLog.errorProduction("BootReceiver", "Failed to start foreground service: ${e.message}")
                return
            }
            DebugLog.d("BootReceiver", "BackgroundAppMonitorService started for ${keepAliveApps.size} apps")
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Failed to start BackgroundAppMonitorService: ${e.message}")
        }
    }

    /**
     * Read managed apps from AsyncStorage and return those with allowAccessibility=true.
     */
    private fun getManagedAppsWithAccessibility(context: Context): List<String> {
        return getManagedAppsFiltered(context) { it.optBoolean("allowAccessibility", false) }
    }

    /**
     * Read managed apps from AsyncStorage and return those with launchOnBoot=true.
     */
    private fun getManagedAppsForBoot(context: Context): List<String> {
        return getManagedAppsFiltered(context) { it.optBoolean("launchOnBoot", false) }
    }

    /**
     * Read managed apps from AsyncStorage and return those with keepAlive=true.
     */
    private fun getManagedAppsForKeepAlive(context: Context): List<String> {
        return getManagedAppsFiltered(context) { it.optBoolean("keepAlive", false) }
    }

    /**
     * Generic helper to read managed apps from AsyncStorage with a filter predicate.
     */
    private fun getManagedAppsFiltered(context: Context, predicate: (org.json.JSONObject) -> Boolean): List<String> {
        return try {
            val dbPath = context.getDatabasePath("RKStorage").absolutePath
            val db = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY)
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
                    if (predicate(app)) {
                        packages.add(app.getString("packageName"))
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
            DebugLog.d("BootReceiver", "Could not read managed apps: ${e.message}")
            emptyList()
        }
    }

    /**
     * Check if auto-launch is enabled by reading from AsyncStorage (React Native storage)
     * Modern AsyncStorage (@react-native-async-storage/async-storage v2.x) uses SQLite database
     */
    private fun isAutoLaunchEnabled(context: Context): Boolean {
        return try {
            // AsyncStorage uses SQLite database "RKStorage" with table "catalystLocalStorage"
            val dbPath = context.getDatabasePath("RKStorage").absolutePath
            val db = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY)
            
            val cursor = db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf("@kiosk_auto_launch")
            )
            
            val isEnabled = if (cursor.moveToFirst()) {
                val value = cursor.getString(0)
                cursor.close()
                db.close()
                
                // AsyncStorage stores values as JSON strings, so "true" or "false"
                val enabled = value == "true"
                DebugLog.d("BootReceiver", "Auto-launch setting: $enabled (value=$value)")
                enabled
            } else {
                cursor.close()
                db.close()
                
                // If not set, default to false (don't auto-launch unless explicitly enabled)
                DebugLog.d("BootReceiver", "Auto-launch setting not found, defaulting to false")
                false
            }
            
            isEnabled
        } catch (e: Exception) {
            DebugLog.errorProduction("BootReceiver", "Error reading auto-launch setting: ${e.message}")
            // In case of error, don't launch (safer default)
            false
        }
    }
}
