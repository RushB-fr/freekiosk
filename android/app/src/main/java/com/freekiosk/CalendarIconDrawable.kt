package com.freekiosk

import android.content.Context
import android.content.ComponentName
import android.content.pm.PackageManager
import android.content.res.Resources
import android.graphics.drawable.Drawable
import java.util.Calendar

internal object CalendarIconDay {
    fun resourceId(iconIds: IntArray, day: Int): Int = iconIds.getOrNull(day - 1) ?: 0
}

internal class CalendarIconDrawable private constructor(
    private val resources: Resources,
    private val iconIds: IntArray,
    private val density: Int,
) : DynamicAppIcon {
    override var drawable: Drawable? = null
        private set
    private var loadedDay = 0

    override fun update(): Boolean {
        val day = Calendar.getInstance()[Calendar.DAY_OF_MONTH]
        if (day == loadedDay) return false
        loadedDay = day
        val resourceId = CalendarIconDay.resourceId(iconIds, day)
        drawable = try {
            if (resourceId == 0) null
            else resources.getDrawableForDensity(resourceId, density, null)?.mutate()
        } catch (exception: Exception) {
            null
        }
        return true
    }

    companion object {
        fun load(context: Context, packageName: String): CalendarIconDrawable? {
            return try {
                val configuredComponent = DynamicIconComponents.forPackage(
                    packageName, context.resources.getStringArray(R.array.dynamic_calendar_components),
                ) ?: return null
                val component = ComponentName.unflattenFromString(configuredComponent) ?: return null
                val pm = context.packageManager
                // Calendar metadata is on the configured activity, not the application.
                val activity = pm.getActivityInfo(component, PackageManager.GET_META_DATA)
                val arrayId = activity.metaData?.getInt("$packageName.dynamic_icons", 0) ?: 0
                if (arrayId == 0) return null
                val resources = pm.getResourcesForApplication(packageName)
                val array = resources.obtainTypedArray(arrayId)
                val iconIds = try {
                    IntArray(minOf(array.length(), 31)) { array.getResourceId(it, 0) }
                } finally {
                    array.recycle()
                }
                CalendarIconDrawable(resources, iconIds, context.resources.displayMetrics.densityDpi)
                    .also { it.update() }
            } catch (exception: Exception) {
                null
            }
        }
    }
}
