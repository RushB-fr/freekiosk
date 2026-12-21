package com.freekiosk.nfc

import android.content.Context
import android.net.Uri
import android.view.View
import android.view.ViewTreeObserver
import android.webkit.WebView
import androidx.appcompat.app.AlertDialog
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.freekiosk.MainActivity
import com.freekiosk.R
import org.json.JSONObject

/** Only "Always allow" persists. A scan and all its replies belong to one document. */
internal class WebNfcBridge(
    private val activity: MainActivity,
    private val view: WebView,
    origin: String,
    private val reader: TagReader
) : DefaultLifecycleObserver, View.OnAttachStateChangeListener, ViewTreeObserver.OnWindowFocusChangeListener {
    private class Scan(val id: Int, val reply: JavaScriptReplyProxy) {
        var started = false
        fun send(event: JSONObject) = reply.postMessage(event.put("id", id).toString())
    }

    private val grants = activity.getSharedPreferences("web_nfc_grants", Context.MODE_PRIVATE)
    private var approvedDocument: JavaScriptReplyProxy? = null
    private var scan: Scan? = null
    private var prompt: AlertDialog? = null
    private var active = false
    private var generation = 0

    init {
        if (origin.startsWith("https://") && !origin.contains('*') &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            // Fail closed on a malformed origin. WebView validates its own exact origin rules.
            try {
                val rules = setOf(origin)
                WebViewCompat.addWebMessageListener(view, "FreeKioskNfc", rules) { _, message, source, main, reply ->
                    if (main && source.scheme == "https" && message.type == WebMessageCompat.TYPE_STRING) {
                        receive(message.data.orEmpty(), source, reply)
                    }
                }
                val script = activity.assets.open("web-nfc.js").bufferedReader().use { it.readText() }
                WebViewCompat.addDocumentStartJavaScript(view, script, rules)
                view.addOnAttachStateChangeListener(this)
                if (view.isAttachedToWindow) onViewAttachedToWindow(view)
                activity.lifecycle.addObserver(this)
            } catch (_: IllegalArgumentException) {
                // No compatibility API on this origin.
            }
        }
    }

    private fun sendPermission(reply: JavaScriptReplyProxy, granted: Boolean) {
        reply.postMessage(JSONObject().put("type", "permission").put("granted", granted).toString())
    }

    private fun isApproved(site: String, reply: JavaScriptReplyProxy) =
        approvedDocument === reply || grants.getBoolean(site, false)

    private fun receive(command: String, source: Uri, reply: JavaScriptReplyProxy) {
        // Only use the origin reported by WebView, never a URL supplied in a JS message.
        val site = source.toString()
        if (command == "permission") {
            sendPermission(reply, isApproved(site, reply))
            return
        }
        val id = command.substringAfter(':').toIntOrNull() ?: return
        if (command == "stop:$id") {
            if (scan?.reply === reply && scan?.id == id) stop()
            return
        }
        if (command != "scan:$id" && command != "resume:$id") return
        val request = Scan(id, reply)
        if (!foreground() || !view.hasWindowFocus() || scan != null) {
            request.send(JSONObject().put("error", "InvalidStateError"))
            return
        }
        scan = request
        if (isApproved(site, reply)) {
            approve(request)
            return
        }
        // Automatic scans may reuse an approval but cannot open a new prompt.
        if (command == "resume:$id") {
            stop("NotAllowedError")
            return
        }
        fun allow(remember: Boolean) {
            if (scan !== request) return
            if (!foreground()) return stop("NotAllowedError")
            if (remember) grants.edit().putBoolean(site, true).apply()
            prompt = null
            approve(request)
        }
        fun deny() {
            if (scan === request) stop("NotAllowedError")
        }

        prompt = AlertDialog.Builder(activity)
            .setTitle("Web NFC")
            .setMessage(activity.getString(R.string.web_nfc_prompt, site))
            .setPositiveButton(R.string.web_nfc_always) { _, _ -> allow(remember = true) }
            .setNegativeButton(R.string.web_nfc_once) { _, _ -> allow(remember = false) }
            .setNeutralButton(android.R.string.cancel) { _, _ -> deny() }
            .setOnCancelListener { deny() }
            .show()
    }

    private fun approve(request: Scan) {
        approvedDocument = request.reply
        // Approval persists even if the NFC adapter is currently disabled or unavailable.
        sendPermission(request.reply, true)
        updateReader()
    }

    private fun foreground() = active && view.isShown && view.windowVisibility == View.VISIBLE &&
        activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    private fun updateReader() {
        val request = scan ?: return
        if (approvedDocument !== request.reply || !foreground() || !view.hasWindowFocus()) {
            pauseReader()
            return
        }
        val token = generation
        val error = try {
            reader.start(activity, this) { event ->
                // Also discard callbacks already queued when the tile or document changed.
                if (token == generation && scan === request && foreground() && view.hasWindowFocus()) {
                    request.send(event)
                }
            }
        } catch (_: RuntimeException) {
            "NotReadableError"
        }
        if (error != null) {
            stop(error)
        } else if (!request.started) {
            request.started = true
            request.send(JSONObject().put("type", "started"))
        }
    }

    private fun pauseReader() {
        generation++
        reader.stop(activity, this)
    }

    private fun stop(error: String? = null) {
        val old = scan
        scan = null
        prompt?.dismiss()
        prompt = null
        pauseReader()
        if (error != null) old?.send(JSONObject().put("error", error))
    }

    fun setActive(visible: Boolean) {
        if (active == visible) return
        active = visible
        if (visible) updateReader() else suspendScan()
    }

    private fun suspendScan() {
        if (prompt != null) stop("NotAllowedError") else pauseReader()
    }

    fun reset() {
        approvedDocument = null
        stop()
    }

    override fun onPause(owner: LifecycleOwner) = suspendScan()
    override fun onResume(owner: LifecycleOwner) = updateReader()
    override fun onWindowFocusChanged(focus: Boolean) = updateReader()

    override fun onViewAttachedToWindow(v: View) {
        v.viewTreeObserver.addOnWindowFocusChangeListener(this)
        updateReader()
    }

    override fun onViewDetachedFromWindow(v: View) {
        v.viewTreeObserver.removeOnWindowFocusChangeListener(this)
        suspendScan()
    }

    override fun onDestroy(owner: LifecycleOwner) = close()

    fun close() {
        active = false
        reset()
        view.removeOnAttachStateChangeListener(this)
        if (view.isAttachedToWindow) view.viewTreeObserver.removeOnWindowFocusChangeListener(this)
        activity.lifecycle.removeObserver(this)
    }
}
