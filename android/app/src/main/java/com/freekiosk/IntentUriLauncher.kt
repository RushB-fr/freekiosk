package com.freekiosk

import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import org.json.JSONObject

/**
 * #149: opens an Android `intent:` URI, as Chrome and Fully Kiosk do, e.g.
 * `intent://cam:554/stream#Intent;scheme=rtsp;component=org.videolan.vlc/.StartActivity;end`.
 *
 * Two callers, two levels of trust:
 * - [Source.REMOTE]: POST /api/url (authenticated by the API key), MQTT and the cloud. The
 *   URI may name the exact activity (`component=`), which is the point of the feature.
 * - [Source.WEB_PAGE]: a link in the kiosk page, only when "Open app links (intent://)" is
 *   on. A page is not trusted, so it gets Chrome's full treatment: no explicit component.
 *
 * Sanitized the way Chrome does it (ExternalNavigationHandler) in both cases: the selector is
 * dropped (it would let a URI swap the intent that is checked for another one),
 * CATEGORY_BROWSABLE is added, and no FLAG_GRANT_* flag survives, so the URI can never hand
 * another app a grant on one of FreeKiosk's own content URIs. FreeKiosk's own activities are
 * refused (they read ADB configuration extras). `S.browser_fallback_url` is honoured when no
 * app can open the intent, and only for http(s), again like Chrome: the caller loads it.
 *
 * In Lock Mode Android starts no app outside the lock task whitelist, and says nothing about it
 * (the start is dropped); that case is caught beforehand and reported as an error.
 */
object IntentUriLauncher {
    private const val TAG = "IntentUriLauncher"
    const val COMMAND = "openIntentUri"

    enum class Source { REMOTE, WEB_PAGE }

    private const val GRANT_FLAGS = Intent.FLAG_GRANT_READ_URI_PERMISSION or
        Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
        Intent.FLAG_GRANT_PREFIX_URI_PERMISSION

    // ---------------------------------------------------------------- pure (unit tested)

    /** True for an `intent:` URI (`intent://...#Intent;...;end` or `intent:#Intent;...;end`). */
    fun isIntentUri(value: String?): Boolean =
        value?.trimStart()?.startsWith("intent:", ignoreCase = true) == true

    /** The fallback address when it is http(s), else null (Chrome ignores any other scheme). */
    fun safeFallbackUrl(value: String?): String? {
        val v = value?.trim() ?: return null
        return v.takeIf { it.startsWith("http://", ignoreCase = true) || it.startsWith("https://", ignoreCase = true) }
    }

    /** [flags] without any FLAG_GRANT_* URI permission flag, plus FLAG_ACTIVITY_NEW_TASK. */
    fun sanitizeFlags(flags: Int): Int = (flags and GRANT_FLAGS.inv()) or Intent.FLAG_ACTIVITY_NEW_TASK

    // ---------------------------------------------------------------- Android side

    /** Result codes, also the `errorCode` of the answer. */
    const val ERROR_INVALID_URI = "invalid_uri"
    const val ERROR_NO_APP = "no_app"
    const val ERROR_OWN_APP = "own_app"
    const val ERROR_LOCK_TASK = "lock_task"
    const val ERROR_LAUNCH_FAILED = "launch_failed"

    private fun failure(code: String, message: String) = JSONObject().apply {
        put("executed", false)
        put("command", COMMAND)
        put("errorCode", code)
        put("error", message)
    }

    /**
     * Opens [uri]. The answer is one of:
     * - `{executed: true, package}`: the app was started;
     * - `{executed: false, fallbackUrl}`: no app can open it, the caller should load fallbackUrl;
     * - `{executed: false, errorCode, error}`: nothing was started, see the ERROR_* codes.
     * Never throws.
     */
    fun open(context: Context, uri: String, source: Source): JSONObject {
        val intent = try {
            Intent.parseUri(uri.trim(), Intent.URI_INTENT_SCHEME)
        } catch (e: Exception) {
            return failure(ERROR_INVALID_URI, "Invalid intent URI: ${e.message}")
        }
        val fallbackUrl = safeFallbackUrl(intent.getStringExtra("browser_fallback_url"))

        intent.selector = null
        intent.addCategory(Intent.CATEGORY_BROWSABLE)
        if (source == Source.WEB_PAGE) intent.component = null
        intent.flags = sanitizeFlags(intent.flags)
        intent.clipData = null

        val noApp = {
            if (fallbackUrl != null) JSONObject().apply {
                put("executed", false)
                put("command", COMMAND)
                put("fallbackUrl", fallbackUrl)
            } else failure(ERROR_NO_APP, "No app can open this intent, and it has no http(s) S.browser_fallback_url")
        }

        val pm = context.packageManager
        val resolved = try {
            pm.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
        } catch (e: Exception) {
            null
        }
        // The app that would open it: named in the URI, or the one Android picks. "android"
        // is the system's app chooser, shown when several apps match.
        val target = intent.component?.packageName ?: intent.`package` ?: resolved?.activityInfo?.packageName
        if (intent.component == null && resolved == null) return noApp()
        if (target == context.packageName) {
            return failure(ERROR_OWN_APP, "An intent URI cannot open FreeKiosk itself")
        }

        lockTaskRefusal(context, target)?.let { return it }

        return try {
            context.startActivity(intent)
            Log.i(TAG, "Opened intent URI in ${target ?: "?"} (${source.name})")
            JSONObject().apply {
                put("executed", true)
                put("command", COMMAND)
                target?.let { put("package", it) }
            }
        } catch (e: ActivityNotFoundException) {
            noApp()
        } catch (e: Exception) {
            // SecurityException: an activity that is not exported, or needs a permission
            Log.w(TAG, "Intent URI refused: ${e.message}")
            failure(ERROR_LAUNCH_FAILED, "Android refused to start it: ${e.message}")
        }
    }

    /** The error to answer when Lock Mode would silently drop the start, else null. */
    private fun lockTaskRefusal(context: Context, target: String?): JSONObject? {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return when (am.lockTaskModeState) {
            ActivityManager.LOCK_TASK_MODE_NONE -> null
            ActivityManager.LOCK_TASK_MODE_PINNED -> failure(
                ERROR_LOCK_TASK,
                "The kiosk is pinned (screen pinning, no Device Owner): Android starts no other app while it is"
            )
            else -> {
                val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                when {
                    target == null || target == "android" -> failure(
                        ERROR_LOCK_TASK,
                        "Lock Mode is on and the intent does not say which app opens it: name the app with component= or package="
                    )
                    !dpm.isLockTaskPermitted(target) -> failure(
                        ERROR_LOCK_TASK,
                        "Lock Mode is on and $target is not allowed in it: add it to the managed apps first"
                    )
                    else -> null
                }
            }
        }
    }
}
