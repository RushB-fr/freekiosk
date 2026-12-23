package com.freekiosk.api

import fi.iki.elonen.NanoHTTPD
import org.json.JSONObject
import org.json.JSONArray
import android.util.Base64
import android.util.Log
import com.freekiosk.CameraPhotoModule
import com.freekiosk.camera.CameraStreamManager

/**
 * FreeKiosk REST API Server
 * Lightweight HTTP server for Home Assistant integration
 */
class KioskHttpServer(
    port: Int,
    private val apiKey: String?,
    private val allowControl: Boolean,
    private val statusProvider: () -> JSONObject,
    private val commandHandler: (String, JSONObject?) -> JSONObject,
    private val screenshotProvider: (() -> java.io.InputStream?)? = null,
    private val screenshotErrorProvider: (() -> String?)? = null,
    private val cameraPhotoProvider: ((camera: String, quality: Int, rotation: Int) -> java.io.InputStream?)? = null,
    private val cameraPhotoErrorProvider: (() -> String?)? = null,
    private val cameraStreamProvider: ((params: CameraStreamManager.StreamParams) -> CameraStreamManager.StreamResult)? = null,
    private val cameraStreamDefaults: (() -> CameraStreamManager.StreamParams)? = null
) : NanoHTTPD(port) {

    companion object {
        private const val TAG = "KioskHttpServer"
        private const val MIME_JSON = "application/json"
    }

    override fun serve(session: IHTTPSession): Response {
        val uri = session.uri
        val method = session.method
        
        Log.d(TAG, "Request: $method $uri")

        // CORS headers for browser access
        val corsHeaders = mutableMapOf(
            "Access-Control-Allow-Origin" to "*",
            "Access-Control-Allow-Methods" to "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers" to "Content-Type, X-Api-Key"
        )

        // Handle OPTIONS preflight
        if (method == Method.OPTIONS) {
            return newFixedLengthResponse(Response.Status.OK, MIME_JSON, "").apply {
                corsHeaders.forEach { (key, value) -> addHeader(key, value) }
            }
        }

        // Check authentication if API key is set.
        // The key can be sent either as the X-Api-Key header or as the password of an HTTP
        // Basic credential (any username): clients such as Home Assistant's MJPEG IP Camera
        // integration can only send Basic auth.
        if (!apiKey.isNullOrEmpty()) {
            val providedKey = session.headers["x-api-key"]
                ?: basicAuthPassword(session.headers["authorization"])
            if (providedKey != apiKey) {
                return jsonError(Response.Status.UNAUTHORIZED, "Invalid or missing API key").apply {
                    addHeader("WWW-Authenticate", "Basic realm=\"FreeKiosk\"")
                    corsHeaders.forEach { (key, value) -> addHeader(key, value) }
                    // #315: the body of a refused request is not read, so the connection
                    // cannot be reused for the next request
                    closeConnection(true)
                }
            }
        }

        // #315: read the request body once, here, whatever the endpoint does with it.
        // NanoHTTPD 2.3.1 keeps a connection alive but never skips a body the handler left
        // unread, so the next request on that connection used to be parsed from the middle of
        // it (HTTP 400, or a dropped connection). Home Assistant's rest_command reuses the
        // connection, and e.g. POST /api/screen/on with a "{}" body ignores it.
        val bodyReadCleanly = consumeBody(session)

        // Route requests
        val isGetOrPost = method == Method.GET || method == Method.POST

        // POST-only endpoints that require a JSON body (GET on these → 405, not 404)
        val postOnlyUris = setOf(
            "/api/url", "/api/navigate", "/api/tts", "/api/toast",
            "/api/app/launch", "/api/js", "/api/audio/play", "/api/remote/text",
            "/api/mode"
        )

        val response = try {
            when {
                // Read-only endpoints — accept GET or POST (no body needed)
                isGetOrPost && uri == "/api/status" -> handleGetStatus()
                isGetOrPost && uri == "/api/battery" -> handleGetBattery()
                isGetOrPost && uri == "/api/screen" -> handleGetScreen()
                isGetOrPost && uri == "/api/wifi" -> handleGetWifi()
                isGetOrPost && uri == "/api/info" -> handleGetInfo()
                isGetOrPost && uri == "/api/health" -> handleHealth()
                isGetOrPost && uri == "/api/rotation" -> handleGetRotation()
                isGetOrPost && uri == "/api/sensors" -> handleGetSensors()
                isGetOrPost && uri == "/api/storage" -> handleGetStorage()
                isGetOrPost && uri == "/api/memory" -> handleGetMemory()
                isGetOrPost && uri == "/api/screenshot" -> handleScreenshot()
                isGetOrPost && uri == "/api/camera/list" -> handleCameraList()
                isGetOrPost && uri == "/api/location" -> handleGetLocation()
                isGetOrPost && uri == "/" -> handleRoot()

                // Read endpoints that also have a POST variant — POST with body sets, GET/POST without body reads
                isGetOrPost && uri == "/api/brightness" -> {
                    if (method == Method.POST) handleSetBrightness(session) else handleGetBrightness()
                }
                isGetOrPost && uri == "/api/volume" -> {
                    if (method == Method.POST) handleSetVolume(session) else handleGetVolume()
                }

                // Camera photo: GET or POST (query params drive behavior)
                isGetOrPost && uri == "/api/camera/photo" -> handleCameraPhoto(session)

                // Live MJPEG stream (GET only: the response never ends)
                method == Method.GET && uri == "/api/camera/stream" -> handleCameraStream(session)

                // POST-only control endpoints requiring a JSON body
                method == Method.POST && uri == "/api/url" -> handleSetUrl(session)
                method == Method.POST && uri == "/api/navigate" -> handleSetUrl(session)
                method == Method.POST && uri == "/api/tts" -> handleTts(session)
                method == Method.POST && uri == "/api/toast" -> handleToast(session)
                method == Method.POST && uri == "/api/app/launch" -> handleLaunchApp(session)
                method == Method.POST && uri == "/api/mode" -> handleSetMode(session)
                method == Method.POST && uri == "/api/js" -> handleExecuteJs(session)
                method == Method.POST && uri == "/api/audio/play" -> handleAudioPlay(session)
                method == Method.POST && uri == "/api/remote/text" -> handleKeyboardText(session)

                // Control endpoints (accept both GET and POST for convenience)
                isGetOrPost && uri == "/api/screen/on" -> handleScreenOn()
                isGetOrPost && uri == "/api/screen/off" -> handleScreenOff()
                isGetOrPost && uri == "/api/screensaver/on" -> handleScreensaverOn()
                isGetOrPost && uri == "/api/screensaver/off" -> handleScreensaverOff()
                isGetOrPost && uri == "/api/reload" -> handleReload()
                isGetOrPost && uri == "/api/wake" -> handleWake()
                isGetOrPost && uri == "/api/reboot" -> handleReboot()
                isGetOrPost && uri == "/api/clearCache" -> handleClearCache()
                isGetOrPost && uri == "/api/lock" -> handleLockDevice()
                isGetOrPost && uri == "/api/restart-ui" -> handleRestartUi()
                isGetOrPost && uri == "/api/open-settings" -> handleOpenSettings()
                isGetOrPost && uri == "/api/audio/stop" -> handleAudioStop()
                isGetOrPost && uri == "/api/audio/beep" -> handleAudioBeep()

                // Auto-brightness (documented in docs/rest-api.md, #346)
                isGetOrPost && uri == "/api/autoBrightness" -> handleGetAutoBrightness()
                isGetOrPost && uri == "/api/autoBrightness/enable" -> handleAutoBrightnessEnable(session)
                isGetOrPost && uri == "/api/autoBrightness/disable" -> handleAutoBrightnessDisable()

                // Rotation control (accept both GET and POST)
                isGetOrPost && uri == "/api/rotation/start" -> handleRotationStart()
                isGetOrPost && uri == "/api/rotation/stop" -> handleRotationStop()

                // Remote control - Android TV (accept both GET and POST)
                isGetOrPost && uri == "/api/remote/up" -> handleRemoteKey("up")
                isGetOrPost && uri == "/api/remote/down" -> handleRemoteKey("down")
                isGetOrPost && uri == "/api/remote/left" -> handleRemoteKey("left")
                isGetOrPost && uri == "/api/remote/right" -> handleRemoteKey("right")
                isGetOrPost && uri == "/api/remote/select" -> handleRemoteKey("select")
                isGetOrPost && uri == "/api/remote/back" -> handleRemoteKey("back")
                isGetOrPost && uri == "/api/remote/home" -> handleRemoteKey("home")
                isGetOrPost && uri == "/api/remote/menu" -> handleRemoteKey("menu")
                isGetOrPost && uri == "/api/remote/playpause" -> handleRemoteKey("playpause")

                // Keyboard emulation (accept both GET and POST)
                isGetOrPost && uri == "/api/remote/keyboard" -> handleKeyboardCombo(session)
                isGetOrPost && uri.startsWith("/api/remote/keyboard/") -> handleKeyboardKey(uri)

                // Method Not Allowed: POST-only endpoints called with GET
                method == Method.GET && uri in postOnlyUris ->
                    jsonError(Response.Status.METHOD_NOT_ALLOWED, "This endpoint requires POST with a JSON body")

                // 404 only for truly unknown paths
                else -> jsonError(Response.Status.NOT_FOUND, "Endpoint not found")
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error handling request", e)
            jsonError(Response.Status.INTERNAL_ERROR, e.message ?: "Internal server error")
        }

        // Add CORS headers to response
        corsHeaders.forEach { (key, value) -> response.addHeader(key, value) }
        // The stream may be out of step if the body could not be read: do not reuse it
        if (!bodyReadCleanly) response.closeConnection(true)
        return response
    }

    // ==================== GET Handlers ====================

    private fun handleRoot(): Response {
        val info = JSONObject().apply {
            put("name", "FreeKiosk REST API")
            put("version", "1.0")
            put("endpoints", JSONObject().apply {
                put("GET", JSONArray().apply {
                    put("/api/status - Full device status")
                    put("/api/battery - Battery info")
                    put("/api/brightness - Current brightness")
                    put("/api/screen - Screen state")
                    put("/api/wifi - WiFi info")
                    put("/api/info - Device info")
                    put("/api/rotation - URL rotation status")
                    put("/api/sensors - Device sensors (light, proximity)")
                    put("/api/storage - Storage info")
                    put("/api/memory - Memory info")
                    put("/api/health - Health check")
                    put("/api/camera/photo - Take photo (params: camera=front|back, quality=0-100)")
                    put("/api/camera/list - List available cameras")
                    put("/api/camera/stream - Live MJPEG stream (params: camera, fps, quality, width, rotate)")
                    put("/api/volume - Get current volume {level, maxLevel}")
                    put("/api/location - GPS coordinates (latitude, longitude, accuracy)")
                })
                put("POST", JSONArray().apply {
                    put("/api/brightness - Set brightness {value: 0-100}")
                    put("/api/url - Navigate to URL {url: string}")
                    put("/api/navigate - Navigate to URL (alias)")
                    put("/api/tts - Text to speech {text: string}")
                    put("/api/toast - Show toast {text: string}")
                    put("/api/volume - Set volume {value: 0-100}")
                    put("/api/app/launch - Launch app {package: string}")
                    put("/api/mode - Switch display mode {mode: webview|external_app|media_player, url?|package?}")
                    put("/api/js - Execute JavaScript {code: string}")
                    put("/api/audio/play - Play audio {url: string, loop: bool, volume: 0-100}")
                    put("/api/remote/text - Type text {text: string}")
                })
                put("GET or POST", JSONArray().apply {
                    put("/api/screen/on - Turn screen on")
                    put("/api/screen/off - Turn screen off")
                    put("/api/screensaver/on - Activate screensaver")
                    put("/api/screensaver/off - Deactivate screensaver")
                    put("/api/reload - Reload WebView")
                    put("/api/wake - Wake from screensaver")
                    put("/api/reboot - Reboot device (Device Owner)")
                    put("/api/clearCache - Clear WebView cache, cookies and storage")
                    put("/api/lock - Lock device (Device Owner)")
                    put("/api/restart-ui - Restart the app UI")
                    put("/api/open-settings - Open the settings PIN screen")
                    put("/api/audio/stop - Stop audio playback")
                    put("/api/audio/beep - Play beep sound")
                    put("/api/rotation/start - Start URL rotation")
                    put("/api/rotation/stop - Stop URL rotation")
                    put("/api/remote/* - Remote control (up/down/left/right/select/back/home/menu/playpause)")
                    put("/api/remote/keyboard/{key} - Keyboard key emulation (a-z, 0-9, f1-f12, space, enter, etc.)")
                    put("/api/remote/keyboard?map=ctrl+c - Keyboard shortcut with modifiers (ctrl, alt, shift, meta)")
                })
            })
        }
        return jsonSuccess(info)
    }

    private fun handleHealth(): Response {
        return jsonSuccess(JSONObject().apply {
            put("status", "ok")
            put("timestamp", System.currentTimeMillis() / 1000)
        })
    }

    private fun handleGetStatus(): Response {
        val status = statusProvider()
        return jsonSuccess(status)
    }

    private fun handleGetBattery(): Response {
        val status = statusProvider()
        val battery = status.optJSONObject("battery") ?: JSONObject()
        return jsonSuccess(battery)
    }

    private fun handleGetBrightness(): Response {
        val status = statusProvider()
        val screen = status.optJSONObject("screen") ?: JSONObject()
        return jsonSuccess(JSONObject().apply {
            put("brightness", screen.optInt("brightness", 50))
        })
    }

    private fun handleGetScreen(): Response {
        val status = statusProvider()
        val screen = status.optJSONObject("screen") ?: JSONObject()
        return jsonSuccess(screen)
    }

    private fun handleGetInfo(): Response {
        val status = statusProvider()
        val device = status.optJSONObject("device") ?: JSONObject()
        return jsonSuccess(device)
    }

    private fun handleGetWifi(): Response {
        val status = statusProvider()
        val wifi = status.optJSONObject("wifi") ?: JSONObject()
        return jsonSuccess(wifi)
    }

    private fun handleGetVolume(): Response {
        val status = statusProvider()
        val audio = status.optJSONObject("audio") ?: JSONObject()
        return jsonSuccess(JSONObject().apply {
            put("level", audio.optInt("volume", 50))
            put("maxLevel", 100)
        })
    }

    // ==================== POST Handlers ====================

    private fun checkControlAllowed(): Response? {
        if (!allowControl) {
            return jsonError(Response.Status.FORBIDDEN, "Remote control is disabled")
        }
        return null
    }

    private fun handleSetBrightness(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        
        val body = parseBody(session)
        val value = body?.optInt("value", -1) ?: -1
        
        if (value < 0 || value > 100) {
            return jsonError(Response.Status.BAD_REQUEST, "Invalid brightness value (0-100)")
        }

        val result = commandHandler("setBrightness", JSONObject().put("value", value))
        return jsonSuccess(result)
    }

    private fun handleScreenOn(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("screenOn", null)
        return jsonSuccess(result)
    }

    private fun handleScreenOff(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("screenOff", null)
        return jsonSuccess(result)
    }

    private fun handleScreensaverOn(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("screensaverOn", null)
        return jsonSuccess(result)
    }

    private fun handleScreensaverOff(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("screensaverOff", null)
        return jsonSuccess(result)
    }

    private fun handleReload(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("reload", null)
        return jsonSuccess(result)
    }

    private fun handleSetUrl(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        
        val body = parseBody(session)
        val url = body?.optString("url", "") ?: ""
        
        if (url.isEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "URL is required")
        }

        // #149: an intent: URI starts an app instead of loading a page
        if (com.freekiosk.IntentUriLauncher.isIntentUri(url)) return openIntentUri(url)

        val result = commandHandler("setUrl", JSONObject().put("url", url))
        return jsonSuccess(result)
    }

    /**
     * #149: opens an intent: URI natively and says what happened: 200 when the app started or
     * its S.browser_fallback_url was loaded instead, an error with the reason otherwise.
     */
    private fun openIntentUri(uri: String): Response {
        val result = commandHandler(com.freekiosk.IntentUriLauncher.COMMAND, JSONObject().put("uri", uri))
        if (result.optBoolean("executed", false)) return jsonSuccess(result)

        val fallbackUrl = result.optString("fallbackUrl", "")
        if (fallbackUrl.isNotEmpty()) {
            commandHandler("setUrl", JSONObject().put("url", fallbackUrl))
            return jsonSuccess(JSONObject().apply {
                put("executed", true)
                put("command", "setUrl")
                put("url", fallbackUrl)
                put("fallback", true)
            })
        }

        val message = result.optString("error", "Could not open the intent URI")
        val status = when (result.optString("errorCode")) {
            com.freekiosk.IntentUriLauncher.ERROR_INVALID_URI -> Response.Status.BAD_REQUEST
            com.freekiosk.IntentUriLauncher.ERROR_NO_APP -> Response.Status.NOT_FOUND
            com.freekiosk.IntentUriLauncher.ERROR_OWN_APP,
            com.freekiosk.IntentUriLauncher.ERROR_LOCK_TASK -> Response.Status.FORBIDDEN
            else -> Response.Status.INTERNAL_ERROR
        }
        return jsonError(status, message)
    }

    private fun handleSetMode(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }

        val body = parseBody(session)
        val mode = body?.optString("mode", "") ?: ""

        if (mode != "webview" && mode != "external_app" && mode != "media_player") {
            return jsonError(Response.Status.BAD_REQUEST, "mode must be 'webview', 'external_app' or 'media_player'")
        }

        val params = JSONObject().put("mode", mode)
        when (mode) {
            "external_app" -> {
                // package optional: given → single-app mode with that app; omitted →
                // restore the stored external-app config (e.g. the multi-app grid).
                val packageName = body?.optString("package", "") ?: ""
                if (packageName.isNotEmpty()) {
                    params.put("package", packageName)
                }
            }
            "webview" -> {
                // url optional: omit to keep the stored/current URL.
                val url = body?.optString("url", "") ?: ""
                if (url.isNotEmpty()) {
                    params.put("url", url)
                }
            }
            // media_player: no target, uses the stored playlist and settings.
        }

        val result = commandHandler("setMode", params)
        return jsonSuccess(result)
    }

    private fun handleTts(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        
        val body = parseBody(session)
        val text = body?.optString("text", "") ?: ""
        
        if (text.isEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "Text is required")
        }

        val params = JSONObject().put("text", text)
        val language = body?.optString("language", "") ?: ""
        if (language.isNotEmpty()) {
            params.put("language", language)
        }
        val result = commandHandler("tts", params)
        return jsonSuccess(result)
    }

    private fun handleWake(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("wake", null)
        return jsonSuccess(result)
    }

    private fun handleSetVolume(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        
        val body = parseBody(session)
        val value = body?.optInt("value", -1) ?: -1
        
        if (value < 0 || value > 100) {
            return jsonError(Response.Status.BAD_REQUEST, "Invalid volume value (0-100)")
        }

        val result = commandHandler("setVolume", JSONObject().put("value", value))
        return jsonSuccess(result)
    }

    private fun handleGetRotation(): Response {
        val status = statusProvider()
        val rotation = status.optJSONObject("rotation") ?: JSONObject().apply {
            put("enabled", false)
            put("urls", JSONArray())
            put("interval", 30)
            put("currentIndex", 0)
        }
        return jsonSuccess(rotation)
    }

    private fun handleGetAutoBrightness(): Response {
        val autoBrightness = statusProvider().optJSONObject("autoBrightness") ?: JSONObject()
        return jsonSuccess(autoBrightness)
    }

    /** Only the levels that were sent are passed on: the command applies its own defaults. */
    private fun handleAutoBrightnessEnable(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }

        val body = parseBody(session)
        val params = JSONObject()
        for (key in listOf("min", "max", "offset")) {
            if (body != null && body.has(key)) {
                val value = body.optInt(key, -1)
                if (value < 0 || value > 100) {
                    return jsonError(Response.Status.BAD_REQUEST, "Invalid $key (0-100)")
                }
                params.put(key, value)
            }
        }
        return jsonSuccess(commandHandler("autoBrightnessEnable", params))
    }

    private fun handleAutoBrightnessDisable(): Response {
        checkControlAllowed()?.let { return it }
        return jsonSuccess(commandHandler("autoBrightnessDisable", null))
    }

    private fun handleRotationStart(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("rotationStart", null)
        return jsonSuccess(result)
    }

    private fun handleRotationStop(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("rotationStop", null)
        return jsonSuccess(result)
    }

    // ==================== New Handlers ====================

    private fun handleGetSensors(): Response {
        val sensors = statusProvider().optJSONObject("sensors") ?: JSONObject().apply {
            put("light", -1)
            put("proximity", -1)
            put("accelerometer", JSONObject().apply {
                put("x", 0)
                put("y", 0)
                put("z", 0)
            })
        }
        return jsonSuccess(sensors)
    }

    private fun handleGetStorage(): Response {
        val storage = statusProvider().optJSONObject("storage") ?: JSONObject()
        return jsonSuccess(storage)
    }

    private fun handleGetMemory(): Response {
        val memory = statusProvider().optJSONObject("memory") ?: JSONObject()
        return jsonSuccess(memory)
    }

    private fun handleToast(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        
        val body = parseBody(session)
        val text = body?.optString("text", "") ?: ""
        
        if (text.isEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "Text is required")
        }

        val result = commandHandler("toast", JSONObject().put("text", text))
        return jsonSuccess(result)
    }

    private fun handleLaunchApp(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        
        val body = parseBody(session)
        val packageName = body?.optString("package", "") ?: ""
        
        if (packageName.isEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "Package name is required")
        }

        val result = commandHandler("launchApp", JSONObject().put("package", packageName))
        return jsonSuccess(result)
    }

    private fun handleExecuteJs(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        
        val body = parseBody(session)
        val code = body?.optString("code", "") ?: ""
        
        if (code.isEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "JavaScript code is required")
        }

        val result = commandHandler("executeJs", JSONObject().put("code", code))
        return jsonSuccess(result)
    }

    private fun handleReboot(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("reboot", null)
        return jsonSuccess(result)
    }

    private fun handleClearCache(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("clearCache", null)
        return jsonSuccess(result)
    }

    private fun handleOpenSettings(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("openSettings", null)
        return jsonSuccess(result)
    }

    private fun handleLockDevice(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("lockDevice", null)
        return jsonSuccess(result)
    }

    private fun handleRestartUi(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("restartUi", null)
        return jsonSuccess(result)
    }

    private fun handleRemoteKey(key: String): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("remoteKey", JSONObject().put("key", key))
        if (!result.optBoolean("executed", true)) {
            return jsonError(Response.Status.BAD_REQUEST, result.optString("error", "Key not sent"))
        }
        return jsonSuccess(result)
    }

    // ==================== Keyboard Emulation Handlers ====================

    private fun handleKeyboardKey(uri: String): Response {
        checkControlAllowed()?.let { return it }
        val key = uri.removePrefix("/api/remote/keyboard/")
        if (key.isEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "Key name is required in URL path, e.g. /api/remote/keyboard/a")
        }
        val result = commandHandler("keyboardKey", JSONObject().put("key", key))
        if (result.optBoolean("executed", false)) {
            return jsonSuccess(result)
        }
        return jsonError(Response.Status.BAD_REQUEST, result.optString("error", "Unknown error"))
    }

    private fun handleKeyboardCombo(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        val map = session.parms?.get("map")
        if (map.isNullOrEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "Query parameter 'map' is required, e.g. /api/remote/keyboard?map=ctrl+c")
        }
        val result = commandHandler("keyboardCombo", JSONObject().put("map", map))
        if (result.optBoolean("executed", false)) {
            return jsonSuccess(result)
        }
        return jsonError(Response.Status.BAD_REQUEST, result.optString("error", "Unknown error"))
    }

    private fun handleKeyboardText(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        val body = parseBody(session)
        val text = body?.optString("text", "")
        if (text.isNullOrEmpty()) {
            return jsonError(Response.Status.BAD_REQUEST, "JSON body with 'text' field is required, e.g. {\"text\": \"hello world\"}")
        }
        val result = commandHandler("keyboardText", JSONObject().put("text", text))
        return jsonSuccess(result)
    }

    // ==================== Location Handler ====================

    private fun handleGetLocation(): Response {
        val result = commandHandler("getLocation", null)
        return jsonSuccess(result)
    }

    private fun handleScreenshot(): Response {
        // Get screenshot from module
        val screenshotData = screenshotProvider?.invoke()
        return if (screenshotData != null) {
            // Return as image/png - need to get available bytes for content length
            val bytes = screenshotData.readBytes()
            newFixedLengthResponse(Response.Status.OK, "image/png", java.io.ByteArrayInputStream(bytes), bytes.size.toLong())
        } else {
            // #229: say why, so an admin hitting /api/screenshot from behind an external
            // app learns what to fix instead of getting a bare "not available".
            jsonError(
                Response.Status.SERVICE_UNAVAILABLE,
                screenshotErrorProvider?.invoke() ?: "Screenshot not available",
            )
        }
    }

    private fun handleAudioPlay(session: IHTTPSession): Response {
        checkControlAllowed()?.let { return it }
        val body = parseBody(session)
        val url = body?.optString("url", "")
        val loop = body?.optBoolean("loop", false) ?: false
        val volume = body?.optInt("volume", 50) ?: 50
        val result = commandHandler("audioPlay", JSONObject().apply {
            put("url", url)
            put("loop", loop)
            put("volume", volume)
        })
        return jsonSuccess(result)
    }

    private fun handleAudioStop(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("audioStop", null)
        return jsonSuccess(result)
    }

    private fun handleAudioBeep(): Response {
        checkControlAllowed()?.let { return it }
        val result = commandHandler("audioBeep", null)
        return jsonSuccess(result)
    }

    // ==================== Camera Handlers ====================

    private fun handleCameraPhoto(session: IHTTPSession): Response {
        val params = session.parms ?: emptyMap()
        val camera = params["camera"] ?: "back"
        val quality = (params["quality"]?.toIntOrNull() ?: 80).coerceIn(1, 100)
        // #253, #142: without rotate, the Camera Rotation setting applies (sensor formula
        // when unset); auto forces the formula, 0/90/180/270 a fixed angle
        val rotateParam = params["rotate"]
        val rotation = when (val r = parseRotate(rotateParam)) {
            RotateParam.Invalid -> return rotateError()
            RotateParam.Absent -> CameraPhotoModule.ROTATION_DEFAULT
            RotateParam.Auto -> CameraPhotoModule.ROTATION_AUTO
            is RotateParam.Fixed -> r.degrees
        }

        Log.d(TAG, "Camera photo request: camera=$camera, quality=$quality, rotate=${rotateParam ?: "auto"}")

        val photoData = cameraPhotoProvider?.invoke(camera, quality, rotation)
        return if (photoData != null) {
            val bytes = photoData.readBytes()
            newFixedLengthResponse(
                Response.Status.OK, "image/jpeg",
                java.io.ByteArrayInputStream(bytes), bytes.size.toLong()
            )
        } else {
            jsonError(
                Response.Status.SERVICE_UNAVAILABLE,
                cameraPhotoErrorProvider?.invoke() ?: "Camera not available. Check camera permission and hardware.",
            )
        }
    }

    /** The `rotate` query parameter, shared by the photo and the stream. */
    private sealed class RotateParam {
        object Absent : RotateParam()
        object Auto : RotateParam()
        object Invalid : RotateParam()
        class Fixed(val degrees: Int) : RotateParam()
    }

    private fun parseRotate(raw: String?): RotateParam = when {
        raw == null -> RotateParam.Absent
        raw == "auto" -> RotateParam.Auto
        raw.toIntOrNull() in listOf(0, 90, 180, 270) -> RotateParam.Fixed(raw.toInt())
        else -> RotateParam.Invalid
    }

    private fun rotateError(): Response =
        jsonError(Response.Status.BAD_REQUEST, "rotate must be auto, 0, 90, 180 or 270")

    private fun handleCameraList(): Response {
        val result = commandHandler("cameraList", null)
        return jsonSuccess(result)
    }

    /**
     * Live MJPEG stream: an endless `multipart/x-mixed-replace` response, one JPEG part per
     * frame. Consumed by Home Assistant's MJPEG IP Camera integration, ffplay, VLC or a plain
     * <img> tag. The response only ends when the client disconnects.
     */
    private fun handleCameraStream(session: IHTTPSession): Response {
        val provider = cameraStreamProvider
            ?: return jsonError(Response.Status.SERVICE_UNAVAILABLE, "Camera streaming not available")

        // Query parameters override the configured defaults, one request at a time
        val params = session.parms ?: emptyMap()
        val defaults = cameraStreamDefaults?.invoke()
        // Same rotate values as the photo; null lets the stream derive it from the sensor
        val rotate = when (val r = parseRotate(params["rotate"])) {
            RotateParam.Invalid -> return rotateError()
            RotateParam.Absent -> defaults?.rotate
            RotateParam.Auto -> null
            is RotateParam.Fixed -> r.degrees
        }
        val streamParams = CameraStreamManager.StreamParams(
            facing = params["camera"] ?: defaults?.facing ?: "front",
            fps = (params["fps"]?.toIntOrNull() ?: defaults?.fps ?: 10).coerceIn(1, 30),
            quality = (params["quality"]?.toIntOrNull() ?: defaults?.quality ?: 60).coerceIn(1, 100),
            maxWidth = (params["width"]?.toIntOrNull() ?: defaults?.maxWidth ?: 1280).coerceIn(160, 3840),
            rotate = rotate
        )

        Log.i(TAG, "Camera stream request: $streamParams")

        return when (val result = provider(streamParams)) {
            is CameraStreamManager.StreamResult.Ok -> {
                val boundary = "frame"
                newChunkedResponse(
                    Response.Status.OK,
                    "multipart/x-mixed-replace; boundary=$boundary",
                    CameraStreamManager.MjpegInputStream(result.client, boundary)
                ).apply {
                    addHeader("Cache-Control", "no-cache, no-store, must-revalidate, private")
                    addHeader("Pragma", "no-cache")
                    addHeader("Connection", "close")
                }
            }
            is CameraStreamManager.StreamResult.Error -> {
                Log.w(TAG, "Camera stream refused: ${result.message}")
                jsonError(Response.Status.SERVICE_UNAVAILABLE, result.message)
            }
        }
    }

    // ==================== Helpers ====================

    /**
     * Extract the password from an HTTP Basic `Authorization` header. The username is ignored:
     * the API key is carried in the password field so clients limited to Basic auth can
     * authenticate.
     */
    private fun basicAuthPassword(header: String?): String? {
        if (header == null || !header.startsWith("Basic ", ignoreCase = true)) return null
        return try {
            val decoded = String(Base64.decode(header.substring(6).trim(), Base64.DEFAULT))
            if (!decoded.contains(':')) null else decoded.substringAfter(':')
        } catch (e: Exception) {
            Log.w(TAG, "Malformed Basic authorization header")
            null
        }
    }

    /** What [consumeBody] read for the request being served on this connection's thread. */
    private class ReadBody(val json: JSONObject?)

    // NanoHTTPD serves each connection, and its keep-alive requests in turn, on one thread
    private val currentBody = ThreadLocal<ReadBody?>()

    /**
     * Reads the body of a request that has one (#315), once. Returns false when it could not be
     * read to the end, in which case the connection must be closed after the response.
     */
    private fun consumeBody(session: IHTTPSession): Boolean {
        currentBody.set(null)
        val method = session.method
        if (method != Method.POST && method != Method.PUT && method != Method.DELETE && method != Method.PATCH) {
            return true
        }
        val length = session.headers["content-length"]?.trim()?.toLongOrNull() ?: 0L
        if (length <= 0L) return true
        return try {
            currentBody.set(ReadBody(readJsonBody(session)))
            true
        } catch (e: Exception) {
            Log.w(TAG, "Could not read the request body", e)
            // Handlers get "no body", and none of them tries to read the connection again
            currentBody.set(ReadBody(null))
            false
        }
    }

    private fun parseBody(session: IHTTPSession): JSONObject? {
        // Already read by consumeBody() for this request
        currentBody.get()?.let { return it.json }
        return try {
            readJsonBody(session)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to parse body", e)
            null
        }
    }

    /**
     * Reads the body from the connection (the only time it can be) and returns it as JSON, or
     * null when it is empty or not JSON. A body that cannot be read at all is an exception.
     */
    private fun readJsonBody(session: IHTTPSession): JSONObject? {
        // #115: NanoHTTPD 2.3.1 decodes the POST body with the charset from the
        // Content-Type header, defaulting to US-ASCII when the client sends none.
        // That silently corrupts every multibyte UTF-8 character in the body (Chinese,
        // Korean, Japanese, Arabic, emoji), so e.g. /api/tts spoke English but stayed
        // silent on Chinese text. JSON is UTF-8 by spec (RFC 8259), so when the request
        // did not declare a charset we force UTF-8 before NanoHTTPD reads the body. We
        // only add a charset and never change the media type, so form-urlencoded /
        // multipart detection is untouched, and pure-ASCII bodies decode identically
        // (English is unaffected).
        val contentType = session.headers["content-type"]
        if (contentType != null && !contentType.contains("charset", ignoreCase = true)) {
            session.headers["content-type"] = "$contentType; charset=UTF-8"
        }
        val files = mutableMapOf<String, String>()
        session.parseBody(files)
        val postData = files["postData"] ?: return null
        return try {
            JSONObject(postData)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to parse body", e)
            null
        }
    }

    private fun jsonSuccess(data: JSONObject): Response {
        val response = JSONObject().apply {
            put("success", true)
            put("data", data)
            put("timestamp", System.currentTimeMillis() / 1000)
        }
        return newFixedLengthResponse(Response.Status.OK, MIME_JSON, response.toString())
    }

    private fun jsonError(status: Response.Status, message: String): Response {
        val response = JSONObject().apply {
            put("success", false)
            put("error", message)
            put("timestamp", System.currentTimeMillis() / 1000)
        }
        return newFixedLengthResponse(status, MIME_JSON, response.toString())
    }
}
