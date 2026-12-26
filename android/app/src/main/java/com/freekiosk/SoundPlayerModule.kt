package com.freekiosk

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

/**
 * Plays a one-off remote sound (cloud `play_sound` command) and stops it
 * (`audio_stop`). Backed by a single reusable MediaPlayer, managed on the UI
 * thread so its async prepare/completion callbacks have a Looper.
 */
class SoundPlayerModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "SoundPlayer"

    companion object {
        private const val TAG = "SoundPlayer"
    }

    private var player: MediaPlayer? = null

    // "Ring the tablet" (cloud `ring` command), to find one in a room or a bag.
    private var ringPlayer: MediaPlayer? = null
    private var ringTone: ToneGenerator? = null
    private var savedAlarmVolume = -1
    private val handler = Handler(Looper.getMainLooper())
    private val stopRingRunnable = Runnable { stopRinging() }

    /**
     * Ring for [seconds] at full volume, whatever the volume is set to: the device's alarm
     * sound on the alarm stream, looped, which still plays with media muted or in silent
     * mode. The alarm volume is put back when it stops, after [seconds] or on `audio_stop`.
     * Falls back to a generated tone when the device has no alarm sound to play.
     */
    @ReactMethod
    fun ring(seconds: Int, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                stopRinging()
                val ctx = reactApplicationContext
                val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                try {
                    savedAlarmVolume = am.getStreamVolume(AudioManager.STREAM_ALARM)
                    am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
                } catch (e: Exception) {
                    Log.w(TAG, "Could not raise the alarm volume: ${e.message}")
                }
                ringPlayer = alarmSounds(ctx).firstNotNullOfOrNull { uri -> loopingPlayer(ctx, uri) }
                if (ringPlayer == null) {
                    ringTone = ToneGenerator(AudioManager.STREAM_ALARM, ToneGenerator.MAX_VOLUME).also {
                        it.startTone(ToneGenerator.TONE_CDMA_EMERGENCY_RINGBACK)
                    }
                }
                handler.postDelayed(stopRingRunnable, seconds.coerceIn(5, 300) * 1000L)
                promise.resolve(true)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to ring: ${e.message}", e)
                stopRinging()
                promise.reject("RING_FAILED", e.message ?: "ring failed")
            }
        }
    }

    private fun alarmSounds(ctx: Context): List<Uri> = listOf(
        RingtoneManager.TYPE_ALARM, RingtoneManager.TYPE_RINGTONE, RingtoneManager.TYPE_NOTIFICATION,
    ).mapNotNull { type -> runCatching { RingtoneManager.getActualDefaultRingtoneUri(ctx, type) }.getOrNull() }

    private fun loopingPlayer(ctx: Context, uri: Uri): MediaPlayer? {
        val mp = MediaPlayer()
        return try {
            mp.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            mp.setDataSource(ctx, uri)
            mp.isLooping = true
            mp.prepare()
            mp.start()
            mp
        } catch (e: Exception) {
            Log.w(TAG, "Alarm sound $uri did not play: ${e.message}")
            runCatching { mp.release() }
            null
        }
    }

    private fun stopRinging() {
        handler.removeCallbacks(stopRingRunnable)
        ringPlayer?.let {
            runCatching { if (it.isPlaying) it.stop() }
            runCatching { it.release() }
        }
        ringPlayer = null
        ringTone?.let {
            runCatching { it.stopTone() }
            runCatching { it.release() }
        }
        ringTone = null
        if (savedAlarmVolume >= 0) {
            try {
                val am = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                am.setStreamVolume(AudioManager.STREAM_ALARM, savedAlarmVolume, 0)
            } catch (_: Exception) {}
            savedAlarmVolume = -1
        }
    }

    /** Start streaming and playing [url]. Any currently-playing sound is stopped first. */
    @ReactMethod
    fun playSound(url: String?, promise: Promise) {
        if (url.isNullOrEmpty()) {
            promise.reject("BAD_URL", "Sound URL is empty")
            return
        }
        UiThreadUtil.runOnUiThread {
            try {
                releasePlayer()
                player = MediaPlayer().apply {
                    setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    setDataSource(url)
                    setOnPreparedListener { it.start() }
                    setOnCompletionListener { releasePlayer() }
                    setOnErrorListener { _, what, extra ->
                        Log.e(TAG, "MediaPlayer error (what=$what, extra=$extra)")
                        releasePlayer()
                        true
                    }
                    prepareAsync()
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to play sound: ${e.message}", e)
                releasePlayer()
            }
        }
        // Fire-and-forget: playback is asynchronous, the command is "accepted" here.
        promise.resolve(true)
    }

    /** Stop and release any currently-playing sound, the ring included. */
    @ReactMethod
    fun stopSound(promise: Promise) {
        UiThreadUtil.runOnUiThread {
            releasePlayer()
            stopRinging()
        }
        promise.resolve(true)
    }

    private fun releasePlayer() {
        player?.let {
            try {
                if (it.isPlaying) it.stop()
            } catch (_: Exception) {
                // ignore illegal-state if not started
            }
            try {
                it.release()
            } catch (_: Exception) {
            }
        }
        player = null
    }

    override fun onCatalystInstanceDestroy() {
        super.onCatalystInstanceDestroy()
        UiThreadUtil.runOnUiThread {
            releasePlayer()
            stopRinging()
        }
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for RN built-in EventEmitter calls
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for RN built-in EventEmitter calls
    }
}
