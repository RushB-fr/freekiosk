

# FreeKiosk REST API Documentation

**Control, monitor, and automate kiosks over HTTP with JSON responses**

<p>
  <a href="README.md">Docs Home</a> •
  <a href="INTEGRATIONS.md">Integrations</a> •
  <a href="MQTT.md">MQTT</a>
</p>

## Table of Contents

- [Overview](#overview)
- [Enabling the API](#enabling-the-api)
- [Endpoints Reference](#endpoints-reference)
- [Authentication](#authentication)
- [Home Assistant Integration](#home-assistant-integration)
- [Testing with cURL](#testing-with-curl)
- [Error Responses](#error-responses)
- [See Also](#see-also)
- [Changelog](#changelog)




FreeKiosk includes a built-in REST API server for integration with **Home Assistant** and other smart home platforms.

## Overview



| Feature | Details |
|---|---|
| **Default Port** | 8080 |
| **Protocol** | HTTP (HTTPS planned) |
| **Authentication** | Optional API Key (`X-Api-Key` header, or HTTP Basic password) |
| **Format** | JSON responses |
| **OpenAPI** | [openapi.json](openapi.json): every endpoint, its parameters and its answers, for Swagger UI, Postman or a client generator. A test checks it against the server's routes |



> [!NOTE]
> Some API features require **Device Owner mode** for full functionality (true screen off, reboot). The HTTP server remains accessible even when the screen is off (v1.2.4+). See [Installation Guide](installation.md#advanced-install-device-owner-mode) for Device Owner setup instructions.

## Enabling the API

### Via UI



| Step | Action |
|---|---|
| **1** | 5-tap on secret button → PIN |
| **2** | Go to **Advanced** tab |
| **3** | Toggle **Enable REST API** |
| **4** | Set port (default: 8080) and optional API key |
| **5** | Save settings |



### Via ADB (Headless)



```bash
adb shell am start -n com.freekiosk/.MainActivity \
    --es pin "1234" \
    --es rest_api_enabled "true" \
    --es rest_api_port "8080" \
    --es rest_api_key "your_secret_key"
```



> [!NOTE]
> See [ADB Configuration Guide](adb-configuration.md) for full headless provisioning.


## Endpoints Reference

### Status & Info (GET)

#### `GET /api/status`

Returns complete device status in one call.



```json
{
  "success": true,
  "data": {
    "battery": { "level": 85, "charging": true, "temperature": 25.5 },
    "screen": { "on": true, "brightness": 75, "screensaverActive": false },
    "webview": { "currentUrl": "http://...", "canGoBack": false, "loading": false },
    "displayMode": "webview",
    "foregroundApp": "com.freekiosk",
    "device": { "ip": "192.168.1.50", "hostname": "freekiosk", "version": "2.1.0", "isDeviceOwner": true, "kioskMode": true, "manufacturer": "samsung", "model": "SM-T510", "androidVersion": "11", "apiLevel": 30, "processor": "qcom", "deviceName": "gta3xl", "product": "gta3xlwifixx", "uptime": 86400, "androidId": "a1b2c3d4e5f60718", "serialNumber": "R52N1234567" },
    "wifi": { "connected": true, "ssid": "Home", "rssi": -45, "ip": "192.168.1.50" },
    "sensors": { "light": 150.5, "proximity": 5, "accelerometer": {...} },
    "autoBrightness": { "enabled": true, "min": 10, "max": 100, "currentLightLevel": 150.5 },
    "kiosk": { "enabled": true, "pinEnabled": true },
    "audio": { "volume": 50 },
    "storage": { "totalMB": 32000, "availableMB": 15000 },
    "memory": { "totalMB": 4096, "availableMB": 2048 }
  },
  "timestamp": 1704672000
}
```

`foregroundApp` is the package of the app in front, for example `com.android.chrome`, and `com.freekiosk`
while FreeKiosk itself is in front. It is the app that was opened last, so it stays the same while the
screen is off. It is `null` until FreeKiosk has Android's Usage Access: grant it in the Android settings
(Usage access > FreeKiosk) or with `adb shell appops set com.freekiosk GET_USAGE_STATS allow`.



#### `GET /api/battery`



```json
{
  "success": true,
  "data": {
    "level": 85,
    "charging": true,
    "plugged": "usb",
    "temperature": 25.5,
    "voltage": 4.2,
    "health": "good",
    "technology": "Li-ion"
  }
}
```



**📋 Fields:**


| Field | Range/Type | Description |
|---|---|---|
| **level** | 0-100 | Battery percentage |
| **charging** | boolean | Whether the device is charging |
| **plugged** | string | Power source: `usb`, `ac`, `wireless`, or `none` |
| **temperature** | number | Battery temperature in °C |
| **voltage** | number | Battery voltage in V |
| **health** | string | `good`, `overheat`, `dead`, `over_voltage`, `failure`, `cold`, or `unknown` |
| **technology** | string | Battery chemistry (e.g., `Li-ion`) |


```

#### `GET /api/brightness`



```json
{
  "success": true,
  "data": { "brightness": 75 }
}
```



#### `GET /api/screen`

Returns screen status with separated physical and overlay states.



```json
{
  "success": true,
  "data": {
    "on": true,
    "brightness": 75,
    "screensaverActive": false
  }
}
```



**Field Descriptions:**


| Field | Value | Description |
|---|---|---|
| **on** | `true`/`false` | Physical screen state from `PowerManager.isInteractive` |
| **brightness** | 0-100 | Current brightness percentage |
| **screensaverActive** | `true`/`false` | Whether the screensaver overlay is showing |



**Physical Screen State (`on`):**
- `true` = screen is physically on (consuming power)
- `false` = screen is physically off (power button pressed or `lockNow()` called)
- Note: Returns `true` even when screensaver overlay is active

**Screensaver State (`screensaverActive`):**
- `true` = screensaver overlay is covering content (screen may be dimmed)
- `false` = normal content is visible

**Interpreting Combined States:**


```javascript
// Screen physically on + content visible
{ "on": true, "screensaverActive": false }

// Screen physically on + screensaver overlay (dimmed/attenuated)
{ "on": true, "screensaverActive": true }

// Screen physically off (power button or Device Owner lockNow())
{ "on": false, "screensaverActive": false }
```



**Use Cases:**
- To check if screen is consuming power: `on === true`
- To check if content is visible to user: `on === true && screensaverActive === false`
- To check if in power-saving mode: `on === false || screensaverActive === true`

#### `GET /api/sensors`

Returns light, proximity, and accelerometer data.



```json
{
  "success": true,
  "data": {
    "light": 150.5,
    "proximity": 5,
    "accelerometer": { "x": 0.1, "y": 0.2, "z": 9.8 }
  }
}
```



#### `GET /api/storage`



```json
{
  "success": true,
  "data": {
    "totalMB": 32000,
    "availableMB": 15000,
    "usedMB": 17000,
    "usedPercent": 53
  }
}
```



#### `GET /api/memory`



```json
{
  "success": true,
  "data": {
    "totalMB": 4096,
    "availableMB": 2048,
    "usedMB": 2048,
    "usedPercent": 50,
    "lowMemory": false
  }
}
```



#### `GET /api/wifi`



```json
{
  "success": true,
  "data": {
    "connected": true,
    "ssid": "HomeNetwork",
    "rssi": -45,
    "ip": "192.168.1.50"
  }
}
```



#### `GET /api/info`

Device information.



```json
{
  "success": true,
  "data": {
    "ip": "192.168.1.50",
    "hostname": "freekiosk",
    "version": "2.1.0",
    "isDeviceOwner": true,
    "kioskMode": true,
    "manufacturer": "samsung",
    "model": "SM-T510",
    "androidVersion": "11",
    "apiLevel": 30,
    "processor": "qcom",
    "deviceName": "gta3xl",
    "product": "gta3xlwifixx",
    "uptime": 86400,
    "androidId": "a1b2c3d4e5f60718",
    "serialNumber": "R52N1234567",
    "imei": "356938035643809"
  }
}
```



**Field Descriptions:**


| Field | Type | Description |
|---|---|---|
| **ip** | string | Local IP address |
| **hostname** | string | Always `freekiosk` |
| **version** | string | FreeKiosk version |
| **isDeviceOwner** | boolean | Whether the app has Device Owner privileges (required for reboot, lock, true screen off) |
| **kioskMode** | boolean | Whether kiosk lock task mode is currently active |
| **manufacturer**, **model**, **deviceName**, **product**, **processor** | string | The values Android reports (`Build.MANUFACTURER`, `MODEL`, `DEVICE`, `PRODUCT`, `HARDWARE`) |
| **androidVersion** | string | Android release, for example `11` |
| **apiLevel** | number | Android API level, for example `30` |
| **uptime** | number | Seconds since the device booted |
| **androidId** | string | `Settings.Secure.ANDROID_ID`: a stable identifier per tablet, to match it with its entry in FreeKiosk Cloud (the cloud receives it as `android_id`). On Android 8+ it is scoped to FreeKiosk's signing key and the user: it survives reboots and updates and changes after a factory reset. Left out when Android does not give it |
| **serialNumber** | string | The hardware serial number (`Build.getSerial()`), the one printed on the device and its box, for an asset register. It survives a factory reset. **Device Owner only**: FreeKiosk then grants itself `READ_PHONE_STATE` without a prompt (Android 10+ gives the serial to no other app). Left out without Device Owner, in Play Store builds (which do not declare `READ_PHONE_STATE`), and when Android refuses it |
| **imei** | string | The IMEI of the first SIM slot (the MEID on a CDMA-only device), same conditions as `serialNumber`, and only on a device with telephony: a Wi-Fi-only tablet has none |



#### `GET /api/health`

Simple health check.



```json
{
  "success": true,
  "data": { "status": "ok" }
}
```



#### `GET /api/screenshot`

Returns a PNG image of the current screen.

**Response**: `image/png` binary data

**Usage examples:**


```bash
# Save screenshot to file
curl http://TABLET_IP:8080/api/screenshot -o screenshot.png

# Display in HTML
<img src="http://TABLET_IP:8080/api/screenshot" />
```



> 💡 The screenshot is captured from the app's root view. It works even when the screensaver overlay is active.
>
> **Capturing another app (multi-app / external app mode)** *(v1.2.20+)*: when a managed app is in the
> foreground, FreeKiosk's own window is off screen and cannot be copied, so the capture goes through the
> **accessibility service** instead (`Settings > Accessibility > FreeKiosk`, Android 11+ required). In addition,
> Lock Mode as Device Owner blocks screen capture device-wide (this is what disables the Power+Volume Down
> combo), which also blacks out that capture: enable **Security > Allow Remote Screenshots** to let FreeKiosk
> lift the block for the fraction of a second the capture takes. When a capture is not possible the endpoint
> answers `503` with the reason, for example:
>
> ```json
> {"success": false, "error": "Accessibility service is not enabled (required to capture another app)"}
> ```

> 💡 Home Assistant users can also get the screenshot as an auto-discovered `image` / `camera` entity over MQTT, without exposing the HTTP server — see [MQTT: Images (Screenshot & Camera)](MQTT.md#-images-screenshot--camera).

#### `GET /api/camera/photo`

Take a photo using the device camera. **(v1.2.5+)**

When no photo can be taken the answer is `503` and the `error` field says why: permission not granted, camera in use (by another app, the live camera stream or motion detection), camera disabled by a device policy, no camera, or a timeout.

**Query Parameters:**


| Parameter | Default | Description |
|---|---|---|
| **camera** | `back` | Camera to use: `front` or `back` |
| **quality** | `80` | JPEG compression quality (1-100) |
| **rotate** | *(setting, auto)* | Clockwise rotation: `auto`, `0`, `90`, `180` or `270`. Without it, the **Camera Rotation** setting (Settings > Advanced > REST API) applies, and when that is unset the photo is turned upright from the camera and screen orientation. `auto` forces that computation; a fixed value covers a camera that still comes out rotated, or a wall-mounted tablet. `0` returns the raw sensor frame, as versions before 2.0.0 did. Any other value is a `400`. **(2.0.0+)** |



**Examples:**


```
GET /api/camera/photo?camera=back&quality=80
GET /api/camera/photo?camera=front&quality=60
GET /api/camera/photo?camera=front&rotate=90
```



**Response**: `image/jpeg` binary data

**Notes:**
- First capture may take 1-2 seconds (camera initialization + auto-exposure)
- Camera permission must be granted (already included in app permissions)
- Photo resolution is automatically optimized (~1.2MP) for fast HTTP transfer
- Higher quality values produce larger files
- Capture fails while motion detection is using the camera
- Works while another app is in front, or with the screen off, as long as the REST API is on and the camera permission is granted: FreeKiosk then runs a camera foreground service (silent notification "Remote camera available"). If the app in front is itself using the camera, that app keeps it and the capture fails. **Not in Play Store builds**, where the camera works only while FreeKiosk is in front. **(2.1.0+)**

> 💡 Camera snapshots can also be published over MQTT as auto-discovered `image` / `camera` entities (one per camera) with a capture button in Home Assistant — see [MQTT: Images (Screenshot & Camera)](MQTT.md#-images-screenshot--camera).

#### `GET /api/camera/stream`

Live **MJPEG** stream of the device camera, so a kiosk tablet can be used as a camera in Home Assistant.

**Opt-in**: enable **Live Camera Stream** in Settings → Advanced → REST API. Until then the endpoint answers `503`.

**Response**: `multipart/x-mixed-replace; boundary=frame` — an endless sequence of JPEG parts, one per frame. The response only ends when the client disconnects.

**Query Parameters:** *(each overrides the configured default for that request)*


| Parameter | Default | Description |
|---|---|---|
| **camera** | *(setting)* | Camera to use: `front` or `back` |
| **fps** | *(setting, 10)* | Frames per second, 1-30 |
| **quality** | *(setting, 60)* | JPEG compression quality, 1-100 |
| **width** | *(setting, 1280)* | Largest camera resolution to use, 160-3840 |
| **rotate** | *(setting, auto)* | Clockwise rotation: `auto`, `0`, `90`, `180` or `270`, as for `/api/camera/photo`. Without it, the **Camera Rotation** setting applies, derived from the sensor when unset. Any other value is a `400` |



**Examples:**


```bash
# Watch with ffplay
ffplay "http://TABLET_IP:8080/api/camera/stream?camera=front&fps=10"

# In a web page
<img src="http://TABLET_IP:8080/api/camera/stream" />

# Save 10 seconds of stream
curl -m 10 "http://TABLET_IP:8080/api/camera/stream?fps=5" -o stream.mjpeg
```



**Home Assistant** — the *MJPEG IP Camera* integration (Settings → Devices & Services → Add integration):


| Field | Value |
|---|---|
| **MJPEG URL** | `http://TABLET_IP:8080/api/camera/stream?camera=front&fps=10` |
| **Still image URL** | `http://TABLET_IP:8080/api/camera/photo?camera=front` |
| **Username** | anything (ignored) |
| **Password** | your API key, if one is set |



**Notes:**
- **Motion detection keeps working.** A camera can only have one client, so while the stream runs, movement is measured on the stream's own frames and wakes the screen through the same path as the regular detector, with the sensitivity you chose. The exception is **Only wake for a face**: the stream's frames get no face check, so with that option on, stream motion does not wake the screen.
  - Measured on a Xiaomi tablet: frames are compared twice a second instead of once, a still scene sits at a 0.005-0.012 changed-pixel ratio against 0.026 for the regular detector, and movement reached 0.16-0.56. Detection to screen wake took 19 ms.
  - The one thing it does not see: a **colour change at constant brightness**, since only the luma plane is compared. Movement, people and lighting changes are unaffected.
- The camera is opened when the first viewer connects and released when the last one leaves.
- Up to **2 concurrent viewers**; further requests get `503`. A second viewer asking for the other camera is refused too — one camera at a time.
- Measured on a Xiaomi tablet at 1280×960, quality 60, 10 fps: ~8 fps sustained, ~80 KB per frame (~5 Mbit/s), ~66% of one CPU core. Lower `fps` and `quality` for wall-mounted tablets.
- If the picture comes out sideways, set `rotate` — see the camera orientation note under `/api/camera/photo`.

#### `GET /api/camera/list`

List available cameras on the device. **(v1.2.5+)**



```json
{
  "success": true,
  "data": {
    "cameras": [
      { "id": "0", "facing": "back", "maxWidth": 4032, "maxHeight": 3024 },
      { "id": "1", "facing": "front", "maxWidth": 2560, "maxHeight": 1920 }
    ]
  }
}
```




### Control Commands (POST)

#### `POST /api/brightness`
Set screen brightness (disables auto-brightness if enabled).

> ⚠️ When **App Brightness Control** is disabled in settings, this endpoint is ignored (brightness is managed by the system/Tasker).

```json
{ "value": 75 }
```

#### `POST /api/autoBrightness/enable`
Enable automatic brightness adjustment based on ambient light sensor.

> ⚠️ When **App Brightness Control** is disabled in settings, this endpoint is ignored.
```json
{ "min": 10, "max": 100, "offset": 10 }
```
- `min`: Minimum brightness percentage (0-100, default: 10)
- `max`: Maximum brightness percentage (0-100, default: 100)
- `offset`: *(optional)* Fixed percentage added to calculated brightness (0-100, default: keeps current setting). E.g. `10` means +10% brighter than what the sensor calculates

> 💡 Uses a logarithmic curve for natural perception. Brightness is calculated based on ambient light level (10-1000 lux range), then the offset is added (capped at 100%).

#### `POST /api/autoBrightness/disable`
Disable automatic brightness and restore previous manual brightness setting.

#### `GET /api/autoBrightness`
Get current auto-brightness status.
```json
{
  "success": true,
  "data": {
    "enabled": true,
    "min": 10,
    "max": 100,
    "currentLightLevel": 250.5
  }
}
```

#### `GET|POST /api/screen/on`
Turn screen on / wake device.

#### `GET|POST /api/screen/off`
Turn screen off.

> ⚠️ **Device Owner Required for Full Screen Control**
> 
> | Feature | No privileges | Device Admin | AccessibilityService (API 28+) | Device Owner |
> |---------|--------------|--------------|-------------------------------|---------------|
> | `screen/off` | ⚠️ Dims to 0% brightness | ✅ `lockNow()` | ✅ `GLOBAL_ACTION_LOCK_SCREEN` | ✅ `lockNow()` |
> | `screen/on` | Restores brightness | Wakes device | Wakes device | Wakes device |
> | `lock` | ❌ Error | ✅ Works | ✅ Works | ✅ Works |
> | `reboot` | ❌ Not available | ❌ Not available | ❌ Not available | ✅ Works |
> | Kiosk mode | ⚠️ User prompt | ⚠️ User prompt | ⚠️ User prompt | ✅ Silent |
> 
> **Understanding `"on"` vs `"screensaverActive"`:**  
> - `"on"` reports the **physical screen state** (PowerManager.isInteractive)
> - `"screensaverActive"` reports whether the **screensaver overlay** is showing
> - These are **independent**: screensaver can be active while screen is physically on
> 
> **FreeKiosk uses a 4-tier approach for screen off:**  
> 1. **Device Owner**: `DevicePolicyManager.lockNow()` — true screen off  
> 2. **Device Admin**: `DevicePolicyManager.lockNow()` — also works, no Device Owner needed  
> 3. **AccessibilityService (API 28+)**: `GLOBAL_ACTION_LOCK_SCREEN` — works without any admin privilege  
> 4. **Fallback**: Dims brightness to 0% (screen stays on but appears black)  
>
> This means FreeKiosk can coexist with an existing MDM that holds Device Owner — just activate Device Admin or the AccessibilityService and screen lock works fully.
> 
> To enable Device Owner mode, see [Installation Guide](installation.md#advanced-install-device-owner-mode).

#### `GET|POST /api/screensaver/on`
Enable the screensaver setting. The screensaver will activate automatically after the configured inactivity timeout.

#### `GET|POST /api/screensaver/off`
Disable the screensaver setting. The screensaver will no longer activate on inactivity. If the screensaver is currently active, it will be deactivated.

#### `GET|POST /api/reload`
Reload the current WebView page.

#### `POST /api/url`
Navigate to a new URL.
```json
{ "url": "https://example.com" }
```

**Android intent URIs.** An `intent:` URI starts an Android app instead of loading a page, with the action, data, extras, flags and even the exact activity it names, like a link in Chrome or Fully Kiosk. For example, open an RTSP camera stream in VLC:
```json
{ "url": "intent://192.168.1.20:554/stream_01#Intent;action=android.intent.action.VIEW;scheme=rtsp;component=org.videolan.vlc/org.videolan.vlc.StartActivity;end" }
```
The URI is read with Android's `Intent.parseUri()`, then made safe the way Chrome does it: any selector is dropped, `android.intent.category.BROWSABLE` is added, the URI-permission flags (`FLAG_GRANT_*`) are removed and `FLAG_ACTIVITY_NEW_TASK` is set. `component=` is kept here, since the caller holds the API key (a link in a web page cannot name one, see below). An intent aimed at FreeKiosk itself is refused.

| Answer | When |
|---|---|
| `200`, `data.executed: true`, `data.package` | The app was started |
| `200`, `data.fallback: true`, `data.url` | No app can open it, and its `S.browser_fallback_url` (http or https only) was loaded in the kiosk instead |
| `400` | The URI cannot be read |
| `403` | Lock Mode is on and the app is not allowed in it (add it to the managed apps first), screen pinning is on (no other app can start), or the intent targets FreeKiosk |
| `404` | No installed app can open it and it has no fallback |
| `500` | Android refused to start the activity (not exported, or it needs a permission) |

`POST /api/navigate` and the MQTT `url` command accept the same URIs (over MQTT the answer is not returned; the app log says what happened). Starting an app from the background needs FreeKiosk in front, Device Owner, or the "display over other apps" permission (Android 10+).

**Links in the page.** A link to an `intent:` URI in the kiosk page does nothing by default. **Settings > Security > Links to apps (intent://)** (ADB `allow_intent_links`, off by default) lets the page open them, with Chrome's restrictions: no exact activity (`component=` is ignored, so only apps that accept web links answer) and the same Lock Mode rules; the fallback, if any, loads in the page. Any page shown in the kiosk can then start those apps, so turn it on only for pages you trust.

#### `POST /api/mode`
Switch display mode at runtime, without rebooting the device. Supports all three display modes: WebView, External App, and Media Player. The switch is applied through the same setup path used when you change the mode in Settings, so it also persists across an app restart.

**Switch to WebView mode:**
```json
{ "mode": "webview", "url": "https://example.com" }
```
`url` is optional (omit to keep the current URL). If the device is configured for Dashboard mode, WebView shows the dashboard grid as configured.

**Switch to External App mode (single app):**
```json
{ "mode": "external_app", "package": "com.example.app" }
```
The app must be installed on the device. The overlay service (return button) is started automatically.

**Switch to External App mode (stored config, e.g. multi-app grid):**
```json
{ "mode": "external_app" }
```
Omit `package` to restore the device's stored External App configuration (the multi-app launcher grid when configured).

**Switch to Media Player mode:**
```json
{ "mode": "media_player" }
```
Uses the playlist and Media Player settings already configured on the device.

#### `GET|POST /api/wake`
Wake from screensaver.

#### `POST /api/tts`
Text-to-speech. Uses Android native TextToSpeech engine (handled server-side, no JS bridge dependency).
```json
{ "text": "Hello World" }
```

**Parameters:**
- `text` (string, required): The text to speak
- `language` (string, optional): BCP 47 language tag (e.g. `"zh-CN"`, `"en-US"`, `"fr"`, `"ja"`, `"ko"`). If omitted, the language is **auto-detected** from the text content based on Unicode script analysis (CJK → Chinese, Hangul → Korean, Hiragana/Katakana → Japanese, Arabic script → Arabic, Thai → Thai, Devanagari → Hindi, Cyrillic → Russian, Latin → device default)

**Examples:**
```json
{ "text": "你好世界" }
{ "text": "Hello World", "language": "en-US" }
{ "text": "こんにちは", "language": "ja" }
```
> 💡 Language is auto-detected from text content when `language` is not specified. The appropriate TTS voice is selected before each utterance. Requires the target language TTS data to be installed on the Android device (check Android Settings → TTS).

#### `POST /api/volume`
Set media volume (0-100).
```json
{ "value": 50 }
```

#### `GET /api/volume`
Get current media volume.
```json
{
  "success": true,
  "data": { "level": 80, "maxLevel": 100 }
}
```

#### `POST /api/toast`
Show a toast notification.
```json
{ "text": "Message displayed!" }
```

#### `POST /api/js`
Execute JavaScript in WebView.
```json
{ "code": "alert('Hello!')" }
```

#### `GET|POST /api/clearCache`
Clear WebView cache, cookies, localStorage and reload. Performs a full native cache clear including:
- WebView cache (HTTP cache, images, scripts)
- Cookies (all domains)
- Web Storage (localStorage, sessionStorage)
- Form data

Then forces a full WebView remount.

#### `POST /api/app/launch`
Launch an external app.
```json
{ "package": "com.spotify.music" }
```

#### `GET|POST /api/reboot`
Reboot device (requires Device Owner mode). Executed natively without JS bridge dependency.

#### `GET|POST /api/lock`
Lock device screen. Uses `DevicePolicyManager.lockNow()` (Device Owner) or `GLOBAL_ACTION_LOCK_SCREEN` (AccessibilityService, API 28+) to truly turn off the screen.

> ⚠️ Without Device Owner or AccessibilityService, this endpoint returns an error. Use `/api/screen/off` as a fallback (dims to 0 brightness).

#### `GET|POST /api/restart-ui`
Restart the FreeKiosk app UI. Calls `activity.recreate()` to fully restart the React Native activity without rebooting the device. Useful for troubleshooting UI issues remotely.

#### `GET|POST /api/open-settings`
Open the PIN screen on the tablet, as the return gesture does, so a person at the screen can enter the settings with nothing on the dashboard to tap. The PIN is still asked for. Over an external app, FreeKiosk is brought to the front first. Does nothing while the PIN or settings screen is already open.


### Audio Control (POST)

#### `POST /api/audio/play`
Play audio from URL.
```json
{
  "url": "https://example.com/sound.mp3",
  "loop": false,
  "volume": 50
}
```

#### `GET|POST /api/audio/stop`
Stop currently playing audio.

#### `GET|POST /api/audio/beep`
Play a short beep sound.


### Remote Control - Android TV (GET or POST)

Perfect for controlling Android TV devices or navigating apps.

> **How it works**: Remote key events are dispatched natively using the **AccessibilityService** (cross-app, works in external apps) or `activity.dispatchKeyEvent()` (fallback, FreeKiosk only). When the AccessibilityService is enabled:
> - Keys work across **all apps** (WebView, external apps, Android launcher)
> - D-pad navigation highlights UI elements (buttons, links, inputs)
> - Back, Home, and Recents trigger the corresponding system actions
>
> Without the AccessibilityService, keys only work within FreeKiosk's own Activity. `/api/remote/home` answers `400` with an explanation in that case, since Home cannot do anything inside FreeKiosk. The service is not in the cloud (QR setup) APK nor in the Play Store build; the GitHub APK includes it, and it has to be enabled.

| Endpoint | Key |
|----------|-----|
| `GET\|POST /api/remote/up` | D-pad Up |
| `GET\|POST /api/remote/down` | D-pad Down |
| `GET\|POST /api/remote/left` | D-pad Left |
| `GET\|POST /api/remote/right` | D-pad Right |
| `GET\|POST /api/remote/select` | Select/Enter |
| `GET\|POST /api/remote/back` | Back |
| `GET\|POST /api/remote/home` | Home |
| `GET\|POST /api/remote/menu` | Menu |
| `GET\|POST /api/remote/playpause` | Play/Pause |

### Keyboard Emulation (GET or POST) ⌨️

Simulate keyboard input on the device. Three modes are available:

#### Single Key Press: `GET|POST /api/remote/keyboard/{key}`

Press a single keyboard key. The key name is in the URL path.

```bash
# Press letter 'a'
curl http://tablet-ip:8080/api/remote/keyboard/a

# Press Enter
curl http://tablet-ip:8080/api/remote/keyboard/enter

# Press F5 (refresh in most browsers)
curl http://tablet-ip:8080/api/remote/keyboard/f5

# Press Escape
curl http://tablet-ip:8080/api/remote/keyboard/escape

# Press Space
curl http://tablet-ip:8080/api/remote/keyboard/space
```

**Supported keys:**

| Category | Keys |
|----------|------|
| Letters | `a` through `z` |
| Digits | `0` through `9` |
| Function | `f1` through `f12` |
| Navigation | `up`, `down`, `left`, `right`, `home`, `end`, `pageup`, `pagedown` |
| Editing | `enter` / `return`, `space`, `tab`, `backspace`, `delete` / `del`, `insert`, `escape` / `esc` |
| Toggles | `capslock`, `numlock`, `scrolllock` |
| Modifiers | `shift`, `ctrl` / `control`, `alt`, `meta` / `win` / `cmd` |
| Media | `playpause`, `play`, `pause`, `stop`, `next` / `nexttrack`, `previous` / `prevtrack`, `volumeup`, `volumedown`, `mute` |
| Android | `back`, `menu`, `search`, `power`, `select` / `center`, `androidhome` |
| Symbols | `period` / `dot`, `comma`, `minus` / `dash`, `plus`, `equals`, `semicolon`, `apostrophe` / `quote`, `slash`, `backslash`, `leftbracket`, `rightbracket`, `grave` / `backtick`, `at`, `pound` / `hash`, `star` / `asterisk` |
| Single char | Any single character: `.`, `,`, `-`, `=`, `/`, `;`, `'`, etc. |

> 💡 **Note**: In the keyboard endpoint, `home` maps to the keyboard Home key (cursor to beginning of line), NOT the Android Home button. Use `androidhome` or `/api/remote/home` for the Android Home button.

#### Keyboard Shortcut: `GET|POST /api/remote/keyboard?map={combo}`

Send a keyboard shortcut with modifier keys. Format: `modifier1+modifier2+key`.

```bash
# Copy (Ctrl+C)
curl "http://tablet-ip:8080/api/remote/keyboard?map=ctrl+c"

# Paste (Ctrl+V)
curl "http://tablet-ip:8080/api/remote/keyboard?map=ctrl+v"

# Select All (Ctrl+A)
curl "http://tablet-ip:8080/api/remote/keyboard?map=ctrl+a"

# Close tab (Ctrl+W)
curl "http://tablet-ip:8080/api/remote/keyboard?map=ctrl+w"

# Alt+F4
curl "http://tablet-ip:8080/api/remote/keyboard?map=alt+f4"

# Ctrl+Shift+A (uppercase A with Ctrl)
curl "http://tablet-ip:8080/api/remote/keyboard?map=ctrl+shift+a"
```

**Supported modifiers:** `ctrl` / `control`, `alt`, `shift`, `meta` / `win` / `cmd`

Response:
```json
{
  "success": true,
  "data": {
    "executed": true,
    "command": "keyboardCombo",
    "map": "ctrl+c",
    "key": "c",
    "keyCode": 31,
    "modifiers": ["ctrl"],
    "metaState": 28672
  }
}
```

#### Type Text: `POST /api/remote/text`

Type a full text string into the currently focused input field.

```bash
curl -X POST http://tablet-ip:8080/api/remote/text \
  -H "Content-Type: application/json" \
  -d '{"text": "Hello World!"}'
```

Response:
```json
{
  "success": true,
  "data": {
    "executed": true,
    "command": "keyboardText",
    "textLength": 12
  }
}
```

> #### Accessibility Service (recommended for External App mode)
>
> By default, keyboard emulation only works inside FreeKiosk's WebView. To inject keys into **external apps** (e.g., when using External App display mode), you need to enable the **FreeKiosk Accessibility Service**:
>
> 1. Go to **Settings → Advanced → Accessibility Service** and tap **"Open Accessibility Settings"**
> 2. In Android settings, find **FreeKiosk** under "Installed Services" and enable it
> 3. The status indicator in FreeKiosk settings will show **"● Active"** when ready
>
> **Device Owner shortcut**: If FreeKiosk is set as Device Owner, you can enable the service automatically without visiting Android settings — just tap **"Enable Automatically"** in Advanced Settings.
>
> **How it works**: When the Accessibility Service is active, FreeKiosk uses it for all keyboard injection (both WebView and external apps). When disabled, it falls back to `dispatchKeyEvent()` which only works within FreeKiosk's own Activity.
>
> **Privacy ROMs** (e/OS, LineageOS, CalyxOS, GrapheneOS): The Accessibility Service approach works on all ROMs, unlike the `Instrumentation` method which requires a signature-level permission that privacy ROMs block.
>
> #### 📊 Android Version Compatibility
>
> The injection method depends on the device's Android version:
>
> | Feature | Android 13+ (API 33+) | Android 5–12 (API 21–32) |
> |---|---|---|
> | **Back / Home / Recents** | ✅ `performGlobalAction()` | ✅ `performGlobalAction()` |
> | **DPAD navigation** (up, down, left, right) | ✅ `InputMethod.sendKeyEvent()` | ✅ Accessibility tree traversal + scroll |
> | **Select / Enter** (on UI elements) | ✅ `InputMethod.sendKeyEvent()` | ✅ `ACTION_CLICK` on focused element |
> | **Play/Pause** | ✅ `InputMethod.sendKeyEvent()` | ✅ `GLOBAL_ACTION_HEADSETHOOK` (API 31+) |
> | **Printable keys** (a-z, 0-9, symbols) | ✅ `InputMethod.sendKeyEvent()` | ✅ `ACTION_SET_TEXT` (appends char) |
> | **Backspace** | ✅ `InputMethod.sendKeyEvent()` | ✅ `ACTION_SET_TEXT` (removes last char) |
> | **Text input** | ✅ `InputMethod.commitText()` | ✅ `ACTION_SET_TEXT` (appends text) |
> | **Shift + letter** (e.g. Shift+A → 'A') | ✅ `InputMethod.sendKeyEvent()` | ✅ `ACTION_SET_TEXT` (shifted char) |
> | **Non-printable keys** (Tab, Escape, F1-F12) | ✅ `InputMethod.sendKeyEvent()` | ⚠️ Limited (`input keyevent` — requires root) |
> | **Ctrl/Alt combos** (Ctrl+C, Alt+F4) | ✅ `InputMethod.sendKeyEvent()` | ⚠️ Limited (meta state lost) |
>
> **Summary**: On Android 13+, everything works via InputMethod APIs. On Android 5–12, most remote control operations work: DPAD navigation via accessibility tree traversal, Select via `ACTION_CLICK`, Play/Pause via global action (API 31+), text/printable keys via `ACTION_SET_TEXT`. Only Tab, F-keys, and Ctrl/Alt shortcuts are limited.

### GPS Location (GET)

#### `GET /api/location`

Returns the device's last known GPS coordinates. Uses GPS, Network, and Passive location providers.

> ⚠️ **Requires**: Location permission granted + GPS enabled on the device.

```bash
curl http://tablet-ip:8080/api/location
```

Response:
```json
{
  "success": true,
  "data": {
    "executed": true,
    "command": "getLocation",
    "available": true,
    "latitude": 48.8566,
    "longitude": 2.3522,
    "accuracy": 15.0,
    "altitude": 35.0,
    "speed": 0.0,
    "bearing": 0.0,
    "provider": "gps",
    "time": 1704672000000,
    "providers": ["gps", "network", "passive"]
  }
}
```

If no location is available:
```json
{
  "success": true,
  "data": {
    "executed": true,
    "command": "getLocation",
    "available": false,
    "error": "No location available. Ensure GPS is enabled and location permission is granted.",
    "providers": ["network", "passive"]
  }
}
```


## Authentication

If an API key is configured, include it in requests:

```bash
curl -H "X-Api-Key: your-api-key" http://tablet-ip:8080/api/status
```

The key is also accepted as the **password of an HTTP Basic credential** (the username is ignored). This exists for clients that cannot send custom headers — Home Assistant's *MJPEG IP Camera* integration among them:

```bash
curl -u "freekiosk:your-api-key" http://tablet-ip:8080/api/status
```

> [!TIP]
> Prefer the header when you can. A Basic credential travels in every request and, over plain HTTP, is no more protected than the header — but it does keep the key out of URLs, browser history and server logs, unlike a query parameter.


## Home Assistant Integration

### Basic Sensors

```yaml
# configuration.yaml

rest:
  - resource: http://TABLET_IP:8080/api/status
    scan_interval: 30
    sensor:
      - name: "Tablet Battery"
        value_template: "{{ value_json.data.battery.level }}"
        unit_of_measurement: "%"
        device_class: battery
      
      - name: "Tablet Brightness"
        value_template: "{{ value_json.data.screen.brightness }}"
        unit_of_measurement: "%"
      
      - name: "Tablet Light Sensor"
        value_template: "{{ value_json.data.sensors.light | round(0) }}"
        unit_of_measurement: "lx"
        device_class: illuminance
      
      - name: "Tablet WiFi Signal"
        value_template: "{{ value_json.data.wifi.rssi }}"
        unit_of_measurement: "dBm"
        device_class: signal_strength

    binary_sensor:
      - name: "Tablet Screen"
        value_template: "{{ value_json.data.screen.on }}"
        device_class: power
      
      - name: "Tablet Charging"
        value_template: "{{ value_json.data.battery.charging }}"
        device_class: battery_charging
      
      - name: "Tablet Screensaver"
        value_template: "{{ value_json.data.screen.screensaverActive }}"

  - resource: http://TABLET_IP:8080/api/location
    scan_interval: 300
    sensor:
      - name: "Tablet GPS Latitude"
        value_template: "{{ value_json.data.latitude | default('unavailable') }}"
      
      - name: "Tablet GPS Longitude"
        value_template: "{{ value_json.data.longitude | default('unavailable') }}"
      
      - name: "Tablet GPS Accuracy"
        value_template: "{{ value_json.data.accuracy | default('unavailable') }}"
        unit_of_measurement: "m"

  - resource: http://TABLET_IP:8080/api/battery
    scan_interval: 60
    sensor:
      - name: "Tablet Battery Temperature"
        value_template: "{{ value_json.data.temperature }}"
        unit_of_measurement: "°C"
        device_class: temperature
      
      - name: "Tablet Battery Health"
        value_template: "{{ value_json.data.health }}"
```

### REST Commands

```yaml
rest_command:
  tablet_screen_on:
    url: http://TABLET_IP:8080/api/screen/on
    method: POST
  
  tablet_screen_off:
    url: http://TABLET_IP:8080/api/screen/off
    method: POST
  
  tablet_brightness:
    url: http://TABLET_IP:8080/api/brightness
    method: POST
    content_type: "application/json"
    payload: '{"value": {{ brightness }}}'
  
  tablet_navigate:
    url: http://TABLET_IP:8080/api/url
    method: POST
    content_type: "application/json"
    payload: '{"url": "{{ url }}"}'
  
  tablet_reload:
    url: http://TABLET_IP:8080/api/reload
    method: POST
  
  tablet_lock:
    url: http://TABLET_IP:8080/api/lock
    method: POST
  
  tablet_restart_ui:
    url: http://TABLET_IP:8080/api/restart-ui
    method: POST
  
  tablet_open_settings:
    url: http://TABLET_IP:8080/api/open-settings
    method: POST
  
  tablet_tts:
    url: http://TABLET_IP:8080/api/tts
    method: POST
    content_type: "application/json"
    payload: '{"text": "{{ message }}", "language": "{{ language | default(\'\') }}"}'
  
  tablet_volume:
    url: http://TABLET_IP:8080/api/volume
    method: POST
    content_type: "application/json"
    payload: '{"value": {{ volume }}}'
  
  tablet_beep:
    url: http://TABLET_IP:8080/api/audio/beep
    method: POST
  
  tablet_toast:
    url: http://TABLET_IP:8080/api/toast
    method: POST
    content_type: "application/json"
    payload: '{"text": "{{ message }}"}'
  
  tablet_screensaver_on:
    url: http://TABLET_IP:8080/api/screensaver/on
    method: POST
  
  tablet_screensaver_off:
    url: http://TABLET_IP:8080/api/screensaver/off
    method: POST
  
  tablet_keyboard_key:
    url: "http://TABLET_IP:8080/api/remote/keyboard/{{ key }}"
    method: GET
  
  tablet_keyboard_combo:
    url: "http://TABLET_IP:8080/api/remote/keyboard?map={{ combo }}"
    method: GET
  
  tablet_type_text:
    url: http://TABLET_IP:8080/api/remote/text
    method: POST
    content_type: "application/json"
    payload: '{"text": "{{ text }}"}'
```

### Switches with state

A `rest_command` is a *service*, not an entity: calling it works, but it has nothing to
show, which is why the commands above give you buttons and never a toggle that reflects
what the tablet is actually doing. Pair one with the matching sensor from **Basic
Sensors** above and you get a real switch.

```yaml
template:
  - switch:
      - name: "Tablet screen"
        state: "{{ is_state('binary_sensor.tablet_screen', 'on') }}"
        turn_on:
          service: rest_command.tablet_screen_on
        turn_off:
          service: rest_command.tablet_screen_off

      - name: "Tablet screensaver"
        state: "{{ is_state('binary_sensor.tablet_screensaver', 'on') }}"
        turn_on:
          service: rest_command.tablet_screensaver_on
        turn_off:
          service: rest_command.tablet_screensaver_off
```

`binary_sensor.tablet_screen` reads `screen.on`, which is the **physical** screen state
from `PowerManager`, while `screen.screensaverActive` is separate: the screensaver is an
overlay drawn by the app, so it can be showing while the panel is still on. That is why
they are two switches and not one.

> ⚠️ **REST state is polled, MQTT state is pushed.** The sensors above use
> `scan_interval: 30`, so a switch built this way can be up to 30 seconds behind the
> tablet, including right after you flip it yourself. Lowering `scan_interval` shortens
> the lag and costs one HTTP request per tablet per interval. If you want a toggle that
> updates the instant the tablet changes, use MQTT instead: it publishes on the real
> `ACTION_SCREEN_ON` / `ACTION_SCREEN_OFF` broadcast and Home Assistant discovers the
> entities on its own. See [MQTT](MQTT.md). The two can coexist on the same tablet.

### Screenshot Camera

```yaml
camera:
  - platform: generic
    name: "Tablet Screenshot"
    still_image_url: http://TABLET_IP:8080/api/screenshot
    content_type: image/png
```

### Device Camera (Photo)

```yaml
camera:
  - platform: generic
    name: "Tablet Camera (Back)"
    still_image_url: http://TABLET_IP:8080/api/camera/photo?camera=back&quality=80
    content_type: image/jpeg

  - platform: generic
    name: "Tablet Camera (Front)"
    still_image_url: http://TABLET_IP:8080/api/camera/photo?camera=front&quality=80
    content_type: image/jpeg
```

> 💡 **Tip**: Use the front camera as a basic security camera, or the back camera for monitoring. Combine with automations to capture photos on motion detection events.

### Example Automations

#### Auto-brightness based on room light
```yaml
automation:
  - alias: "Tablet Auto Brightness"
    trigger:
      - platform: state
        entity_id: sensor.living_room_light_level
    action:
      - service: rest_command.tablet_brightness
        data:
          brightness: "{{ (states('sensor.living_room_light_level') | float / 10) | int | min(100) }}"
```

#### Turn off screen at night
```yaml
automation:
  - alias: "Tablet Screen Off at Night"
    trigger:
      - platform: time
        at: "23:00:00"
    action:
      - service: rest_command.tablet_screensaver_on
```

#### Wake tablet on motion
```yaml
automation:
  - alias: "Wake Tablet on Motion"
    trigger:
      - platform: state
        entity_id: binary_sensor.living_room_motion
        to: "on"
    condition:
      - condition: state
        entity_id: binary_sensor.tablet_screensaver
        state: "on"
    action:
      - service: rest_command.tablet_screensaver_off
```

#### Doorbell notification
```yaml
automation:
  - alias: "Doorbell Alert on Tablet"
    trigger:
      - platform: state
        entity_id: binary_sensor.doorbell
        to: "on"
    action:
      - service: rest_command.tablet_beep
      - service: rest_command.tablet_toast
        data:
          message: "Someone is at the door!"
      - service: rest_command.tablet_navigate
        data:
          url: "http://homeassistant:8123/lovelace/cameras"
```


## Testing with cURL

```bash
# Get status
curl http://TABLET_IP:8080/api/status

# Set brightness
curl -X POST -H "Content-Type: application/json" \
  -d '{"value": 50}' http://TABLET_IP:8080/api/brightness

# Play beep
curl -X POST http://TABLET_IP:8080/api/audio/beep

# Save screenshot
curl http://TABLET_IP:8080/api/screenshot -o screenshot.png

# Show toast
curl -X POST -H "Content-Type: application/json" \
  -d '{"text": "Hello!"}' http://TABLET_IP:8080/api/toast

# Keyboard: press Enter
curl http://TABLET_IP:8080/api/remote/keyboard/enter

# Keyboard: Ctrl+A (select all)
curl "http://TABLET_IP:8080/api/remote/keyboard?map=ctrl+a"

# Type text into focused field
curl -X POST -H "Content-Type: application/json" \
  -d '{"text": "Hello World!"}' http://TABLET_IP:8080/api/remote/text

# Get GPS location
curl http://TABLET_IP:8080/api/location
```


## Error Responses

```json
{
  "success": false,
  "error": "Error message",
  "timestamp": 1704672000
}
```

Common errors:
- `401 Unauthorized` - Invalid or missing API key
- `403 Forbidden` - Control commands disabled
- `404 Not Found` - Unknown endpoint
- `500 Internal Error` - Server error


## See Also

- [ADB Configuration Guide](adb-configuration.md) - Headless provisioning via ADB
- [Installation Guide](installation.md) - Manual setup


## Changelog

### v1.2.0
- Initial REST API release
- 40+ endpoints for full device control
- Home Assistant integration ready
- Sensors: battery, brightness, light, proximity, storage, memory, WiFi
- Controls: screen, brightness, volume, audio, navigation, remote
- Screenshot capture
- Audio playback (URL, beep)
