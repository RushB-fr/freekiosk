package com.freekiosk.camera

import android.content.Context
import android.util.Log
import java.io.IOException
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Single frames for motion detection. The session stays open, but a frame is captured only when
 * asked for: a streaming camera costs CPU for every frame, looked at or not (measured on an Amazon
 * Fire KFTRWI: 38 % of a core at 10 fps, 17 % with one frame per second).
 *
 * Blocks while the camera opens and the frame arrives: not for the main thread.
 */
class MotionCamera(private val context: Context) {

    private companion object {
        const val TAG = "MotionCamera"
        const val FRAME_TIMEOUT_SECONDS = 2L
        const val WIDTH = 640
        const val JPEG_QUALITY = 80
    }

    private val frames = ArrayBlockingQueue<ByteArray>(1)
    private var source: Camera2MjpegSource? = null
    private var openFacing: String? = null

    /** Another client took the camera. */
    @Volatile private var lost = false

    /** An upright JPEG. Throws when the camera cannot be opened or gives no frame; call again later. */
    @Synchronized
    fun capture(facing: String): ByteArray {
        if (lost || facing != openFacing) release()
        try {
            val camera = source ?: open(facing)
            frames.clear()
            camera.requestFrame()
            return frames.poll(FRAME_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                ?: throw IOException("No frame from the $facing camera")
        } catch (e: Exception) {
            release()
            throw e
        }
    }

    @Synchronized
    fun release() {
        source?.let {
            it.onStreamLost = null
            it.stop()
            Log.i(TAG, "Released")
        }
        source = null
        openFacing = null
        lost = false
    }

    private fun open(facing: String): Camera2MjpegSource {
        val camera = Camera2MjpegSource(context, facing, 30, JPEG_QUALITY, WIDTH, rotationOverride = null, onDemand = true)
        camera.onStreamLost = { lost = true }
        if (!camera.start { frames.offer(it) }) throw IOException("Could not open the $facing camera")
        source = camera
        openFacing = facing
        return camera
    }
}
