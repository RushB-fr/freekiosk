package com.freekiosk.nfc

import android.graphics.Bitmap
import android.webkit.WebView
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.freekiosk.MainActivity
import com.reactnativecommunity.webview.RNCWebViewClient
import com.reactnativecommunity.webview.RNCWebViewManager
import com.reactnativecommunity.webview.RNCWebViewPackage
import com.reactnativecommunity.webview.RNCWebViewWrapper

/** Extend the existing client, including FreeKiosk's SSL, PDF and document-start patches. */
class KioskWebViewPackage : RNCWebViewPackage() {
    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
        listOf(KioskWebViewManager())
}

private class KioskWebViewManager : RNCWebViewManager() {
    private val reader = TagReader()

    override fun addEventEmitters(context: ThemedReactContext, view: RNCWebViewWrapper) {
        view.webView.webViewClient = KioskClient()
    }

    override fun onAfterUpdateTransaction(view: RNCWebViewWrapper) {
        // Fabric sets the wrapper's nativeID before this call. The library loads the source
        // in super, so even a feature test in the first inline script sees NDEFReader.
        val webView = view.webView
        val client = webView.getRNCWebViewClient() as KioskClient
        val id = view.getTag(com.facebook.react.R.id.view_tag_native_id) as? String
        val activity = webView.themedReactContext.currentActivity as? MainActivity
        if (id != null && id.startsWith("web-nfc:") && activity != null) {
            if (client.nfc == null) {
                val origin = id.substringAfter(':').substringAfter(':')
                client.nfc = WebNfcBridge(activity, webView, origin, reader)
            }
            client.nfc?.setActive(id.startsWith("web-nfc:active:"))
        } else {
            client.nfc?.setActive(false)
        }
        super.onAfterUpdateTransaction(view)
    }

    override fun onDropViewInstance(view: RNCWebViewWrapper) {
        (view.webView.getRNCWebViewClient() as? KioskClient)?.nfc?.close()
        super.onDropViewInstance(view)
    }
}

private class KioskClient : RNCWebViewClient() {
    var nfc: WebNfcBridge? = null

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        nfc?.reset()
        super.onPageStarted(view, url, favicon)
    }
}
