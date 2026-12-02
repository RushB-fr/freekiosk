package com.freekiosk

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.mediarouter.app.SystemOutputSwitcherDialogController
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule

class AudioControlModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "AudioControlModule"

    private var preferredOutput: String = "auto"
    private var lastBluetoothDeviceAddress: String? = null

    private fun audioManager(): AudioManager =
        reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    // Read volume policy settings from React Native AsyncStorage.
    private fun getVolumePolicyValue(key: String): String? {
        val dbPath = reactContext.getDatabasePath("RKStorage").absolutePath

        return android.database.sqlite.SQLiteDatabase.openDatabase(
            dbPath,
            null,
            android.database.sqlite.SQLiteDatabase.OPEN_READONLY
        ).use { db ->
            db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf(key)
            ).use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        }
    }

    private fun getVolumeControlMode(): String =
        getVolumePolicyValue("@kiosk_volume_control_mode") ?: "normal"

    private fun getMinimumVolumePercent(): Int =
        getVolumePolicyValue("@kiosk_volume_minimum_percent")
            ?.toIntOrNull()
            ?.coerceIn(0, 100) ?: 20
    // ─── #205 — 2-way audio / intercom mode ────────────────────────────────────
    // Opt-in. WebRTC 2-way audio (e.g. a Home Assistant / go2rtc doorbell card) needs the
    // device in AudioManager.MODE_IN_COMMUNICATION for the microphone back-channel to
    // actually transmit. Rather than forcing that mode for the whole session (which would
    // alter the listen-only playback that already works), we watch for ACTIVE microphone
    // capture via AudioRecordingCallback and switch to communication mode ONLY while the mic
    // is recording, restoring the previous mode as soon as it stops. Everything below is a
    // no-op unless the opt-in setting turns it on.
    private val intercomHandler = Handler(Looper.getMainLooper())
    private var intercomModeEnabled = false
    private var intercomActive = false
    private var savedAudioMode: Int = AudioManager.MODE_NORMAL
    private var recordingCallback: AudioManager.AudioRecordingCallback? = null

    private fun bluetoothAdapter(): BluetoothAdapter? {
        val manager = reactContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return manager?.adapter
    }

    @ReactMethod
    fun setIntercomMode(enabled: Boolean, promise: Promise) {
        try {
            intercomHandler.post { applyIntercomMode(enabled) }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("INTERCOM_ERROR", e.message, e)
        }
    }

    private fun applyIntercomMode(enabled: Boolean) {
        if (enabled == intercomModeEnabled) return
        intercomModeEnabled = enabled
        val am = audioManager()
        if (enabled) {
            if (recordingCallback == null) {
                val cb = object : AudioManager.AudioRecordingCallback() {
                    override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>?) {
                        if (!configs.isNullOrEmpty()) enterCommunicationMode() else exitCommunicationMode()
                    }
                }
                recordingCallback = cb
                am.registerAudioRecordingCallback(cb, intercomHandler)
                // Handle the case where capture is already running when the setting is turned on.
                if (am.activeRecordingConfigurations.isNotEmpty()) enterCommunicationMode()
            }
            DebugLog.d("AudioControl", "Intercom mode enabled — watching for mic capture")
        } else {
            recordingCallback?.let {
                try { am.unregisterAudioRecordingCallback(it) } catch (e: Exception) {}
            }
            recordingCallback = null
            exitCommunicationMode()
            DebugLog.d("AudioControl", "Intercom mode disabled")
        }
    }

    private fun enterCommunicationMode() {
        if (intercomActive) return
        val am = audioManager()
        savedAudioMode = am.mode
        try {
            am.mode = AudioManager.MODE_IN_COMMUNICATION
            intercomActive = true
            DebugLog.d("AudioControl", "Intercom: mic capture started → MODE_IN_COMMUNICATION (was $savedAudioMode)")
        } catch (e: Exception) {
            DebugLog.errorProduction("AudioControl", "Intercom: failed to set communication mode: ${e.message}")
        }
    }

    private fun exitCommunicationMode() {
        if (!intercomActive) return
        val am = audioManager()
        try { am.mode = savedAudioMode } catch (e: Exception) {}
        intercomActive = false
        DebugLog.d("AudioControl", "Intercom: mic capture stopped → restored mode $savedAudioMode")
    }

    // ─── State snapshot ───────────────────────────────────────────────────────

    @ReactMethod
    fun getAudioInfo(promise: Promise) {
        try {
            val am = audioManager()
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val cur = am.getStreamVolume(AudioManager.STREAM_MUSIC)

            val isMuted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.isStreamMute(AudioManager.STREAM_MUSIC)
            } else {
                cur == 0
            }

            val result = Arguments.createMap()
            result.putInt("volume", if (max > 0) (cur * 100 / max) else 0)
            result.putInt("volumeRaw", cur)
            result.putInt("volumeMax", max)
            result.putBoolean("isMuted", isMuted)
            result.putString("currentOutput", describeCurrentOutput(am))
            result.putArray("availableOutputs", buildOutputList(am))
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("AUDIO_ERROR", e.message, e)
        }
    }

    // ─── Volume ───────────────────────────────────────────────────────────────

    @ReactMethod
    fun setVolume(percent: Int, promise: Promise) {
        try {
            val am = audioManager()
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val mode = getVolumeControlMode()

            // Locked mode: prevent all volume changes.
            if (mode == "locked") {
                DebugLog.d("AudioControl", "Volume change blocked: locked mode")
                promise.resolve(false)
                return
            }

            var target = percent.coerceIn(0, 100) * max / 100

            // Minimum mode: prevent volume from going below the configured minimum.
            if (mode == "minimum") {
                val minimumPercent = getMinimumVolumePercent()
                val minimumRaw = VolumePolicy.minimumRawVolume(max, minimumPercent)
                target = maxOf(target, minimumRaw)
            }

            am.setStreamVolume(
                AudioManager.STREAM_MUSIC,
                target.coerceIn(0, max),
                0
            )

            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("VOLUME_ERROR", e.message, e)
        }
    }

    // ─── Mute ─────────────────────────────────────────────────────────────────

    @ReactMethod
    fun setMuted(muted: Boolean, promise: Promise) {
        try {
            val am = audioManager()
            val mode = getVolumeControlMode()

            // Prevent muting when volume restrictions are enabled.
            if (muted && (mode == "locked" || mode == "minimum")) {
                DebugLog.d("AudioControl", "Mute blocked: volume restriction enabled")
                promise.resolve(false)
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.adjustStreamVolume(
                    AudioManager.STREAM_MUSIC,
                    if (muted) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE,
                    0
                )
            } else {
                // Pre-M: set volume to 0 or restore
                @Suppress("DEPRECATION")
                am.setStreamMute(AudioManager.STREAM_MUSIC, muted)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("MUTE_ERROR", e.message, e)
        }
    }

    // ─── Output routing ───────────────────────────────────────────────────────

    /**
     * Route media audio to the selected output.
     *
     * Android does not expose a simple "route media to device X" API for
     * third-party apps; the proper routing is done by the system based on
     * connected peripherals.  What we CAN reliably do:
     *
     *  • "speaker"  → Force built-in speaker even when headphones/BT are
     *                 connected.  Uses MODE_IN_COMMUNICATION + setSpeakerphoneOn.
     *                 Works on the vast majority of devices.
     *  • "auto"     → Let the system choose (BT A2DP > wired > speaker).
     *  • "bluetooth"→ Trigger Bluetooth SCO (mono headset audio).
     *                 A2DP (stereo) is already active when the BT device is
     *                 connected and cannot be further routed by us.
     *
     * On API 31+, setCommunicationDevice is used instead where applicable.
     */
    @ReactMethod
    fun setAudioOutput(outputType: String, promise: Promise) {
        try {
            val am = audioManager()
            val outputKind = outputType.substringBefore("::")
            val outputAddress = outputType.substringAfter("::", "").ifBlank { null }

            when (outputKind) {
                "speaker" -> {
                    disconnectBluetoothAudioDevices(outputAddress) {
                        forceSpeakerRoute(am)
                        preferredOutput = "speaker"
                        promise.resolve(true)
                    }
                }
                "auto" -> {
                    clearExplicitRoute(am)
                    reconnectRememberedBluetoothDeviceIfNeeded(null) {
                        preferredOutput = "auto"
                        promise.resolve(true)
                    }
                }
                "bluetooth_sco",
                "bluetooth_a2dp" -> {
                    clearExplicitRoute(am)
                    reconnectRememberedBluetoothDeviceIfNeeded(outputAddress) { connected ->
                        preferredOutput = outputKind
                        promise.resolve(connected || outputAddress == null)
                    }
                }
                "wired_headphones",
                "wired_headset",
                "usb_headset",
                "hdmi" -> {
                    clearExplicitRoute(am)
                    preferredOutput = outputKind
                    promise.resolve(true)
                }
                else -> {
                    clearExplicitRoute(am)
                    reconnectRememberedBluetoothDeviceIfNeeded(null) {
                        preferredOutput = "auto"
                        promise.resolve(true)
                    }
                }
            }
        } catch (e: Exception) {
            promise.reject("ROUTING_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun showSystemOutputSwitcher(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                promise.resolve(false)
                return
            }

            val context = reactContext.currentActivity ?: reactContext
            promise.resolve(SystemOutputSwitcherDialogController.showDialog(context))
        } catch (e: Exception) {
            promise.reject("OUTPUT_SWITCHER_ERROR", e.message, e)
        }
    }

    private fun forceSpeakerRoute(am: AudioManager) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val speaker = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            if (speaker != null) {
                am.setCommunicationDevice(speaker)
            }
        }
        am.stopBluetoothSco()
        am.isBluetoothScoOn = false
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        am.isSpeakerphoneOn = true
    }

    private fun clearExplicitRoute(am: AudioManager) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.clearCommunicationDevice()
        }
        am.stopBluetoothSco()
        am.isBluetoothScoOn = false
        am.isSpeakerphoneOn = false
        am.mode = AudioManager.MODE_NORMAL
    }

    private fun hasBluetoothConnectPermission(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            ContextCompat.checkSelfPermission(
                reactContext,
                Manifest.permission.BLUETOOTH_CONNECT
            ) == PackageManager.PERMISSION_GRANTED
    }

    private fun getConnectedBluetoothAudioDevices(): List<BluetoothDevice> {
        val adapter = bluetoothAdapter() ?: return emptyList()
        if (!hasBluetoothConnectPermission()) return emptyList()

        return try {
            adapter.bondedDevices
                ?.filter { isBluetoothDeviceConnected(it) }
                ?.toList()
                .orEmpty()
        } catch (_: SecurityException) {
            // BLUETOOTH_CONNECT revoked after the check above
            emptyList()
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun isBluetoothDeviceConnected(device: BluetoothDevice): Boolean {
        return try {
            val method = device.javaClass.getMethod("isConnected")
            method.invoke(device) as? Boolean ?: false
        } catch (_: Exception) {
            false
        }
    }

    private fun disconnectBluetoothAudioDevices(
        preferredAddress: String?,
        onComplete: (Boolean) -> Unit
    ) {
        val connectedDevices = getConnectedBluetoothAudioDevices()
        if (connectedDevices.isEmpty()) {
            onComplete(false)
            return
        }

        val targetDevices = buildList {
            preferredAddress?.let { address ->
                connectedDevices.firstOrNull { it.address.equals(address, ignoreCase = true) }?.let { add(it) }
            }
            connectedDevices.forEach { device ->
                if (none { it.address.equals(device.address, ignoreCase = true) }) add(device)
            }
        }

        lastBluetoothDeviceAddress = targetDevices.firstOrNull()?.address ?: lastBluetoothDeviceAddress
        changeBluetoothDevicesConnection(targetDevices, "disconnect", onComplete)
    }

    private fun reconnectRememberedBluetoothDeviceIfNeeded(
        preferredAddress: String?,
        onComplete: (Boolean) -> Unit
    ) {
        val adapter = bluetoothAdapter()
        if (adapter == null || !adapter.isEnabled || !hasBluetoothConnectPermission()) {
            onComplete(false)
            return
        }

        val connectedDevices = getConnectedBluetoothAudioDevices()
        if (connectedDevices.isNotEmpty()) {
            preferredAddress?.let { lastBluetoothDeviceAddress = it }
            onComplete(true)
            return
        }

        val targetAddress = preferredAddress ?: lastBluetoothDeviceAddress
        if (targetAddress.isNullOrBlank()) {
            onComplete(false)
            return
        }

        val device = try {
            adapter.getRemoteDevice(targetAddress)
        } catch (_: Exception) {
            null
        }

        if (device == null) {
            onComplete(false)
            return
        }

        lastBluetoothDeviceAddress = device.address
        changeBluetoothDevicesConnection(listOf(device), "connect", onComplete)
    }

    private fun changeBluetoothDevicesConnection(
        devices: List<BluetoothDevice>,
        methodName: String,
        onComplete: (Boolean) -> Unit
    ) {
        val adapter = bluetoothAdapter()
        if (adapter == null || devices.isEmpty() || !hasBluetoothConnectPermission()) {
            onComplete(false)
            return
        }

        val profiles = mutableListOf(
            BluetoothProfile.HEADSET,
            BluetoothProfile.A2DP
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            profiles.add(BluetoothProfile.HEARING_AID)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            profiles.add(BluetoothProfile.LE_AUDIO)
        }

        val totalRequests = devices.size * profiles.size
        if (totalRequests == 0) {
            onComplete(false)
            return
        }

        val handler = Handler(Looper.getMainLooper())
        var pending = totalRequests
        var invoked = false
        var succeeded = false
        var finished = false

        fun finish() {
            if (finished) return
            finished = true
            handler.removeCallbacksAndMessages(null)
            onComplete(succeeded || invoked)
        }

        val timeout = Runnable { finish() }
        handler.postDelayed(timeout, 3000)

        devices.forEach { device ->
            profiles.forEach { profile ->
                val listener = object : BluetoothProfile.ServiceListener {
                    override fun onServiceConnected(profileId: Int, proxy: BluetoothProfile) {
                        try {
                            val method = proxy.javaClass.getMethod(methodName, BluetoothDevice::class.java)
                            val result = method.invoke(proxy, device) as? Boolean ?: false
                            invoked = true
                            if (result) succeeded = true
                        } catch (_: Exception) {
                        } finally {
                            try {
                                adapter.closeProfileProxy(profileId, proxy)
                            } catch (_: Exception) {
                            }
                            pending -= 1
                            if (pending <= 0) finish()
                        }
                    }

                    override fun onServiceDisconnected(profileId: Int) {
                        pending -= 1
                        if (pending <= 0) finish()
                    }
                }

                val requested = try {
                    adapter.getProfileProxy(reactContext, listener, profile)
                } catch (_: Exception) {
                    false
                }

                if (!requested) {
                    pending -= 1
                    if (pending <= 0) finish()
                }
            }
        }
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    private fun describeCurrentOutput(am: AudioManager): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            if (preferredOutput == "speaker" && isUsingSpeaker(am)) return "speaker"
            if (preferredOutput == "bluetooth_sco" && am.isBluetoothScoOn) return "bluetooth_sco"
            if (preferredOutput != "auto" && outputs.any { outputTypeForDevice(it) == preferredOutput }) {
                return preferredOutput
            }

            // Priority: BT A2DP > wired headset/headphones > USB > speaker
            return when {
                outputs.any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP } -> "bluetooth_a2dp"
                outputs.any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO } && am.isBluetoothScoOn -> "bluetooth_sco"
                outputs.any { it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES } -> "wired_headphones"
                outputs.any { it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET } -> "wired_headset"
                outputs.any { it.type == AudioDeviceInfo.TYPE_USB_HEADSET } -> "usb_headset"
                outputs.any { it.type == AudioDeviceInfo.TYPE_HDMI } -> "hdmi"
                am.isSpeakerphoneOn -> "speaker"
                else -> "speaker"
            }
        }
        // Pre-M fallback
        @Suppress("DEPRECATION")
        return when {
            am.isBluetoothA2dpOn -> "bluetooth_a2dp"
            am.isBluetoothScoOn -> "bluetooth_sco"
            am.isWiredHeadsetOn -> "wired_headset"
            am.isSpeakerphoneOn -> "speaker_forced"
            else -> "speaker"
        }
    }

    private fun isUsingSpeaker(am: AudioManager): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER || am.isSpeakerphoneOn
        } else {
            am.isSpeakerphoneOn
        }
    }

    private fun outputTypeForDevice(device: AudioDeviceInfo): String? {
        return when (device.type) {
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "bluetooth_a2dp"
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "bluetooth_sco"
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "wired_headphones"
            AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired_headset"
            AudioDeviceInfo.TYPE_USB_HEADSET -> "usb_headset"
            AudioDeviceInfo.TYPE_HDMI -> "hdmi"
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
            else -> null
        }
    }

    /** AudioDeviceInfo.getAddress exists from Android 9 (API 28); null below. */
    private fun deviceAddress(dev: AudioDeviceInfo): String? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) dev.address.ifBlank { null } else null

    private fun bluetoothOutputId(kind: String, address: String?): String =
        if (address == null) kind else "$kind::$address"

    private fun buildOutputList(am: AudioManager): WritableArray {
        val arr = Arguments.createArray()

        // Always include "auto" (let system decide) and built-in speaker
        arr.pushMap(makeOutput("auto", "System Default", "auto"))
        arr.pushMap(makeOutput("speaker", "Speaker", "speaker"))

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            if (outputs.any { it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES }) {
                arr.pushMap(makeOutput("wired_headphones", "Wired Headphones", "wired_headphones"))
            }
            if (outputs.any { it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET }) {
                arr.pushMap(makeOutput("wired_headset", "Wired Headset", "wired_headset"))
            }
            if (outputs.any { it.type == AudioDeviceInfo.TYPE_USB_HEADSET }) {
                arr.pushMap(makeOutput("usb_headset", "USB Headset", "usb_headset"))
            }
            if (outputs.any { it.type == AudioDeviceInfo.TYPE_HDMI }) {
                arr.pushMap(makeOutput("hdmi", "HDMI / Display", "hdmi"))
            }
            // BT A2DP entries — one per connected device. AudioDeviceInfo.getAddress needs
            // Android 9 (API 28): below it every device has the same id, "bluetooth_a2dp", which
            // the selection already reads as "any Bluetooth A2DP output", so list it once.
            outputs
                .filter { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP }
                .distinctBy { deviceAddress(it) }
                .forEach { dev ->
                    val name = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) dev.productName?.toString() else null
                    arr.pushMap(makeOutput(
                        bluetoothOutputId("bluetooth_a2dp", deviceAddress(dev)),
                        name ?: "Bluetooth (A2DP)",
                        "bluetooth_a2dp"
                    ))
                }
            outputs
                .filter { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                .distinctBy { deviceAddress(it) }
                .forEach { dev ->
                    val name = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) dev.productName?.toString() else null
                    arr.pushMap(makeOutput(
                        bluetoothOutputId("bluetooth_sco", deviceAddress(dev)),
                        name ?: "Bluetooth Headset",
                        "bluetooth_sco"
                    ))
                }
        } else {
            // Pre-M: detect via legacy APIs
            @Suppress("DEPRECATION")
            if (am.isBluetoothA2dpOn) {
                arr.pushMap(makeOutput("bluetooth_a2dp", "Bluetooth (A2DP)", "bluetooth_a2dp"))
            }
            @Suppress("DEPRECATION")
            if (am.isWiredHeadsetOn) {
                arr.pushMap(makeOutput("wired_headset", "Wired Headset", "wired_headset"))
            }
        }

        return arr
    }

    private fun makeOutput(id: String, label: String, type: String): WritableMap {
        val m = Arguments.createMap()
        m.putString("id", id)
        m.putString("label", label)
        m.putString("type", type)
        return m
    }

    private fun sendEvent(name: String, params: Any?) {
        try {
            reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(name, params)
        } catch (_: Exception) {}
    }

    @ReactMethod fun addListener(eventName: String) {}
    @ReactMethod fun removeListeners(count: Int) {}
}
