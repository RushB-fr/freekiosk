package com.freekiosk

import android.content.Context
import android.graphics.drawable.Drawable

internal object DynamicIconComponents {
    fun forPackage(packageName: String, components: Array<String>): String? =
        components.firstOrNull {
            it.substringBefore('/') == packageName && it.substringAfter('/', "").isNotBlank()
        }
}

internal interface DynamicAppIcon {
    val drawable: Drawable?

    fun update(): Boolean

    // Null means event-driven updates only, as with calendars refreshed by date/time broadcasts.
    fun nextUpdateDelayMillis(): Long? = null

    companion object {
        fun load(context: Context, packageName: String): DynamicAppIcon? =
            ClockIconDrawable.load(context, packageName)
                ?: CalendarIconDrawable.load(context, packageName)
    }
}
