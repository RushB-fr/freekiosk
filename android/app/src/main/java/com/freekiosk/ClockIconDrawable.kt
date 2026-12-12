package com.freekiosk

import android.content.Context
import android.content.pm.PackageManager
import android.graphics.drawable.AdaptiveIconDrawable
import android.graphics.drawable.LayerDrawable
import android.os.Build
import android.os.SystemClock
import java.util.Calendar

// Launcher3 encodes hand positions as drawable levels relative to the artwork's default time.
internal object ClockHandLevels {
    fun hour(hour: Int, minute: Int, defaultHour: Int): Int =
        Math.floorMod(hour - defaultHour, 12) * 60 + minute

    fun minute(hour: Int, minute: Int, defaultMinute: Int): Int =
        hour * 60 + Math.floorMod(minute - defaultMinute, 60)

    fun second(second: Int, defaultSecond: Int): Int =
        Math.floorMod(second - defaultSecond, 60) * 10
}

internal class ClockIconDrawable private constructor(
    override val drawable: AdaptiveIconDrawable,
    private val foreground: LayerDrawable,
    private val hourIndex: Int,
    private val minuteIndex: Int,
    private val secondIndex: Int,
    private val defaultHour: Int,
    private val defaultMinute: Int,
    private val defaultSecond: Int,
) : DynamicAppIcon {
    override fun update(): Boolean {
        val time = Calendar.getInstance()
        val hour = time[Calendar.HOUR]
        val minute = time[Calendar.MINUTE]
        val hourChanged = applyLevel(hourIndex, ClockHandLevels.hour(hour, minute, defaultHour))
        val minuteChanged = applyLevel(minuteIndex, ClockHandLevels.minute(hour, minute, defaultMinute))
        val secondChanged = applyLevel(secondIndex, ClockHandLevels.second(time[Calendar.SECOND], defaultSecond))
        return hourChanged || minuteChanged || secondChanged
    }

    // Match Launcher3's polling cadence; update() only reports a change when a hand moves.
    override fun nextUpdateDelayMillis(): Long = 200L - SystemClock.uptimeMillis() % 200L

    private fun applyLevel(index: Int, level: Int): Boolean =
        index >= 0 && foreground.getDrawable(index).setLevel(level)

    companion object {
        private const val PREFIX = "com.android.launcher3."

        fun load(context: Context, packageName: String): ClockIconDrawable? {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
            return try {
                DynamicIconComponents.forPackage(
                    packageName, context.resources.getStringArray(R.array.dynamic_clock_components),
                ) ?: return null
                val pm = context.packageManager
                val info = pm.getApplicationInfo(packageName, PackageManager.GET_META_DATA)
                val metadata = info.metaData ?: return null
                val resourceId = metadata.getInt("${PREFIX}LEVEL_PER_TICK_ICON_ROUND", 0)
                if (resourceId == 0) return null
                val resources = pm.getResourcesForApplication(info)
                val drawable = resources.getDrawableForDensity(
                    resourceId, context.resources.displayMetrics.densityDpi, null,
                )?.mutate() as? AdaptiveIconDrawable ?: return null
                val foreground = drawable.foreground as? LayerDrawable ?: return null
                fun index(key: String): Int = metadata.getInt(PREFIX + key, -1)
                    .takeIf { it in 0 until foreground.numberOfLayers } ?: -1
                val hourIndex = index("HOUR_LAYER_INDEX")
                val minuteIndex = index("MINUTE_LAYER_INDEX")
                val secondIndex = index("SECOND_LAYER_INDEX")
                if (hourIndex < 0 && minuteIndex < 0 && secondIndex < 0) return null
                ClockIconDrawable(
                    drawable, foreground, hourIndex, minuteIndex, secondIndex,
                    metadata.getInt("${PREFIX}DEFAULT_HOUR", 0),
                    metadata.getInt("${PREFIX}DEFAULT_MINUTE", 0),
                    metadata.getInt("${PREFIX}DEFAULT_SECOND", 0),
                ).also { it.update() }
            } catch (exception: Exception) {
                null
            }
        }
    }
}
