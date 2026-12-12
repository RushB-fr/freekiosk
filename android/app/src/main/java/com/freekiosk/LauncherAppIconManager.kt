package com.freekiosk

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.BitmapFactory
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.util.Base64
import android.view.View
import android.widget.ImageView
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.common.LifecycleState
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class LauncherAppIconManager : SimpleViewManager<LauncherAppIconView>() {
    override fun getName() = "LauncherAppIcon"

    override fun createViewInstance(reactContext: ThemedReactContext) =
        LauncherAppIconView(reactContext)

    @ReactProp(name = "packageName")
    fun setPackageName(view: LauncherAppIconView, value: String?) {
        view.packageName = value
    }

    @ReactProp(name = "iconUri")
    fun setIconUri(view: LauncherAppIconView, value: String?) {
        view.iconUri = value
    }

    override fun onAfterUpdateTransaction(view: LauncherAppIconView) {
        super.onAfterUpdateTransaction(view)
        view.loadIcon()
    }

    override fun onDropViewInstance(view: LauncherAppIconView) {
        view.dispose()
        super.onDropViewInstance(view)
    }
}

class LauncherAppIconView(private val reactContext: ThemedReactContext) :
    ImageView(reactContext), LifecycleEventListener, Runnable {

    var packageName: String? = null
    var iconUri: String? = null
    private var loadedPackage: String? = null
    private var loadedUri: String? = null
    private var dynamicIcon: DynamicAppIcon? = null
    private var fallback: Lazy<Drawable?> = lazyOf(null)
    private var hostResumed = false
    private var aggregatedVisible = true
    private var timeChangesRegistered = false
    private val timeChangeReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            restart()
        }
    }

    init {
        scaleType = ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun loadIcon() {
        if (loadedPackage == packageName && loadedUri == iconUri) return
        loadedPackage = packageName
        loadedUri = iconUri
        removeCallbacks(this)
        dynamicIcon = packageName?.let { DynamicAppIcon.load(context, it) }
        val uri = iconUri
        // A calendar may need its PNG later if another day's artwork is missing.
        fallback = lazy { decodeFallback(uri) }
        showIcon()
        restart()
    }

    private fun decodeFallback(uri: String?): Drawable? = try {
        val prefix = "data:image/png;base64,"
        if (uri?.startsWith(prefix) == true) {
            val bytes = Base64.decode(uri.substring(prefix.length), Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let {
                BitmapDrawable(resources, it)
            }
        } else null
    } catch (exception: Exception) {
        null
    }

    private fun showIcon() {
        setImageDrawable(dynamicIcon?.drawable ?: fallback.value)
        invalidate()
    }

    private fun restart() {
        removeCallbacks(this)
        // A mounted grid can be hidden or backgrounded; stop both ticks and broadcasts then.
        val active = isAttachedToWindow && hostResumed && aggregatedVisible &&
            isShown && windowVisibility == View.VISIBLE && dynamicIcon != null
        setTimeChangeListening(active)
        if (active) run()
    }

    private fun setTimeChangeListening(enabled: Boolean) {
        if (enabled == timeChangesRegistered) return
        if (enabled) {
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_DATE_CHANGED)
                addAction(Intent.ACTION_TIME_CHANGED)
                addAction(Intent.ACTION_TIMEZONE_CHANGED)
            }
            ContextCompat.registerReceiver(context, timeChangeReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        } else {
            context.unregisterReceiver(timeChangeReceiver)
        }
        timeChangesRegistered = enabled
    }

    override fun run() {
        if (!isAttachedToWindow || !hostResumed || !aggregatedVisible ||
            !isShown || windowVisibility != View.VISIBLE
        ) return
        val currentIcon = dynamicIcon ?: return
        if (currentIcon.update()) showIcon()
        currentIcon.nextUpdateDelayMillis()?.let { postDelayed(this, it) }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        reactContext.addLifecycleEventListener(this)
        hostResumed = reactContext.lifecycleState == LifecycleState.RESUMED
        restart()
    }

    override fun onDetachedFromWindow() {
        dispose()
        super.onDetachedFromWindow()
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        aggregatedVisible = isVisible
        restart()
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        restart()
    }

    override fun onHostResume() {
        hostResumed = true
        restart()
    }

    override fun onHostPause() {
        hostResumed = false
        restart()
    }

    override fun onHostDestroy() = onHostPause()

    fun dispose() {
        hostResumed = false
        removeCallbacks(this)
        setTimeChangeListening(false)
        reactContext.removeLifecycleEventListener(this)
    }
}
