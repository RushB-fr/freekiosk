

# FreeKiosk MQTT Documentation

**Real-time telemetry, command topics, and Home Assistant auto-discovery**

<p>
  <a href="README.md">Docs Home</a> •
  <a href="INTEGRATIONS.md">Integrations</a> •
  <a href="rest-api.md">REST API</a>
</p>

## Table of Contents

- [Overview](#overview)
- [Enabling MQTT](#enabling-mqtt)
- [Configuration Options](#configuration-options)
- [Topic Structure](#topic-structure)
- [Home Assistant MQTT Discovery](#home-assistant-mqtt-discovery)
- [Command Reference](#command-reference)
- [Motion Detection](#motion-detection)
- [Connection Behavior](#connection-behavior)
- [Home Assistant on another network (Nabu Casa)](#home-assistant-on-another-network-nabu-casa)
- [Testing with MQTT CLI](#testing-with-mqtt-cli)
- [🏠 Home Assistant Examples](#-home-assistant-examples)
- [Troubleshooting](#troubleshooting)
- [Technical Details](#technical-details)
- [See Also](#see-also)




FreeKiosk includes a native MQTT client for real-time integration with **Home Assistant** and other MQTT-based platforms.

## Overview



| Feature | Details |
|---|---|
| **Protocol** | MQTT v5 / v3.1.1 (HiveMQ Client) |
| **Default Port** | 1883 |
| **Discovery** | Home Assistant MQTT Discovery (auto-creates device + entities) |
| **Push-based** | Real-time status updates (no polling needed) |
| **LWT** | Availability tracking via Last Will and Testament |



> [!TIP]
> **MQTT vs REST API**: MQTT is push-based — the tablet publishes status updates automatically every N seconds. The REST API requires polling. MQTT is the preferred integration for Home Assistant. Both can run simultaneously.

> [!NOTE]
> **ioBroker**: the [ioBroker.freekiosk](https://github.com/typhosj/ioBroker.freekiosk) adapter brings its own MQTT broker and maps the tablet's status, images and commands to ioBroker states. See [Integrations > ioBroker](INTEGRATIONS.md#iobroker).

## Enabling MQTT

### Via UI



| Step | Action |
|---|---|
| **1** | 5-tap + PIN to enter FreeKiosk settings |
| **2** | Go to **Advanced** tab |
| **3️⃣ MQTT Section** | Scroll to **MQTT** section |
| **4️⃣ Enable MQTT** | Toggle **MQTT** switch |
| **5️⃣ Configure Broker** | Enter broker URL (e.g. `192.168.1.100`) |
| **6️⃣ Set Credentials** | Configure port, username, password |
| **7️⃣ Connect** | Press **Connect** button |
| **8️⃣ Verify Status** | Check connection indicator shows Connected |



> [!NOTE]
> Settings are saved automatically as you type. Connection is only established when you press "Connect" — no auto-reconnect on every keystroke.

### Via Backup/Restore

MQTT settings are included in FreeKiosk backup/restore. You can configure one device and export the configuration to others.


## Configuration Options



| Setting | Default | Description |
|---|---|---|
| **Enable MQTT** | Off | Master toggle for MQTT client |
| **Broker URL** | *(empty)* | MQTT broker hostname or IP address (required) |
| **Port** | 1883 | MQTT broker port (1-65535) |
| **Username** | *(empty)* | MQTT username (optional) |
| **Password** | *(empty)* | MQTT password (stored in Android Keychain, optional) |
| **Client ID** | *(auto)* | MQTT client ID (auto-generated as `freekiosk_{deviceId}` if empty) |
| **Device Name** | *(empty)* | Friendly name used in MQTT topics and HA device name (e.g. "lobby", "entrance"). If empty, uses Android ID. |
| **Base Topic** | `freekiosk` | Base MQTT topic prefix for this device |
| **Discovery Prefix** | `homeassistant` | Home Assistant MQTT discovery prefix |
| **Status Interval** | 30 | How often to publish status (5-3600 seconds) |
| **Allow Remote Control** | On | Enable commands via MQTT (brightness, reload, etc.) |
| **Always-on Motion Detection** | Off | Run camera-based motion detection continuously (higher battery usage) |




## Topic Structure

For a device with `deviceName = lobby` (or `deviceId` if no name set) and default base topic `freekiosk`:



| Purpose | Topic | QoS | Retained |
|---|---|---|---|
| **Availability (LWT)** | `freekiosk/lobby/availability` | 1 | Yes |
| **State (all data)** | `freekiosk/lobby/state` | 0 | Yes |
| **Commands** | `freekiosk/lobby/set/{entity}` | 1 | No |
| **Screenshot (JPEG)** | `freekiosk/lobby/image/screenshot` | 0 | Yes |
| **Camera (JPEG)** | `freekiosk/lobby/image/camera_front` `freekiosk/lobby/image/camera_back` | 0 | Yes |
| **Discovery** | `homeassistant/{component}/freekiosk_{deviceId}/{objectId}/config` | 1 | Yes |



### Topic ID

The topic identifier is either the configured **Device Name** (sanitized: lowercased, spaces replaced with underscores) or the `ANDROID_ID` if no name is set. This makes topics human-readable when using device names (e.g. `freekiosk/lobby/state` instead of `freekiosk/9774d56d682e549c/state`).

### Availability



| Status | Action | Retained |
|---|---|---|
| **Online** | Published on successful connection | `"online"` |
| **Offline** | Published via LWT on unexpected disconnect | `"offline"` |
| **Graceful disconnect** | Publishes before disconnecting | `"offline"` |



### State

A JSON object published periodically (default: every 30 seconds) containing all device data:



```json
{
  "battery": {
    "level": 85,
    "charging": true
  },
  "screen": {
    "on": true,
    "brightness": 75,
    "screensaverActive": false
  },
  "wifi": {
    "ssid": "HomeNetwork",
    "signalLevel": 83,
    "ip": "192.168.1.50"
  },
  "device": {
    "ip": "192.168.1.50",
    "version": "1.2.12",
    "kioskMode": true,
    "isDeviceOwner": true,
    "motionAlwaysOn": false,
    "manufacturer": "samsung",
    "model": "SM-X200",
    "androidVersion": "14",
    "processor": "ums9230",
    "uptime": 86400
  },
  "sensors": {
    "light": 150.5
  },
  "autoBrightness": {
    "enabled": false
  },
  "memory": {
    "usedPercent": 41
  },
  "storage": {
    "availableMB": 27685
  },
  "audio": {
    "volume": 50
  },
  "webview": {
    "currentUrl": "http://192.168.1.244",
    "motionDetected": false
  },
  "displayMode": "webview",
  "foregroundApp": "com.freekiosk",
  "images": {
    "screenshotEnabled": true,
    "screenshotAuto": false,
    "screenshotInterval": 60,
    "cameraEnabled": false,
    "cameraAuto": false,
    "cameraInterval": 300
  }
}
```

> 💡 The `images` block is only present when MQTT image publishing is available (see
> [Images (Screenshot & Camera)](#-images-screenshot--camera)).

> 💡 `foregroundApp` is the package of the app in front. It is `null` until FreeKiosk has Android's
> Usage Access: grant it in the Android settings (Usage access > FreeKiosk) or with
> `adb shell appops set com.freekiosk GET_USAGE_STATS allow`. Opening another app does not trigger a
> publish, the new value comes with the next status update.




## Home Assistant MQTT Discovery

FreeKiosk automatically publishes [MQTT Discovery](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery) configurations on connect/reconnect. All entities appear under a single device in Home Assistant.

### Prerequisites



| Requirement | Details |
|---|---|
| **Home Assistant** | With [MQTT integration](https://www.home-assistant.io/integrations/mqtt/) configured |
| **MQTT Broker** | Accessible by both HA and the tablet (e.g. Mosquitto) |
| **Discovery** | MQTT Discovery enabled in HA (enabled by default) |



### 📱 Device

All entities are grouped under one HA device:



| Field | Value |
|---|---|
| **Name** | The **Device Name** setting *(or `FreeKiosk {deviceId}` if no name set)* |
| **Model** | `{Android model} (FreeKiosk)` |
| **Manufacturer** | Android manufacturer *(first letter capitalised)* |
| **SW Version** | *(app version)* |
| **HW Version** | `Android {release} (API {level})` |
| **Configuration URL** | `http://{localIp}:8080` |



### Entities

The object ID is the `{objectId}` part of the discovery topic. Each entity is published with
`unique_id` and `object_id` set to `freekiosk_{deviceId}_{objectId}`, which gives entity IDs
such as `sensor.freekiosk_{deviceId}_battery_level`. Sensors, binary sensors, numbers and
switches read their value from the [state](#state) topic `.../state` through the value
template shown; numbers, switches, buttons and texts send commands to their own `.../set/...`
topic.

#### Sensors (18)



| Entity | Object ID | Value Template | Device Class | Unit |
|---|---|---|---|---|
| **Battery Level** | `battery_level` | `battery.level` | battery | % |
| **Brightness** | `brightness` | `screen.brightness` | - | % |
| **WiFi SSID** | `wifi_ssid` | `wifi.ssid` | - | - |
| **WiFi Signal** | `wifi_signal` | `wifi.signalLevel` | - | % |
| **Light Sensor** | `light_sensor` | `sensors.light` | illuminance | lx |
| **IP Address** | `ip_address` | `device.ip` | - | - |
| **App Version** | `app_version` | `device.version` | - | - |
| **Memory Used** | `memory_used` | `memory.usedPercent` | - | % |
| **Storage Free** | `storage_free` | `storage.availableMB` | - | MB |
| **Current URL** | `current_url` | `webview.currentUrl` | - | - |
| **Display Mode** *(next release, not in 2.1.0)* | `display_mode` | `displayMode` (`webview`, `external_app` or `media_player`) | - | - |
| **Foreground App** *(next release)* | `foreground_app` | `foregroundApp` (package name, needs Usage Access) | - | - |
| **Volume** | `volume` | `audio.volume` | - | % |
| **Manufacturer** | `device_manufacturer` | `device.manufacturer` | - | - |
| **Model** | `device_model` | `device.model` | - | - |
| **Android Version** | `android_version` | `device.androidVersion` | - | - |
| **Processor** | `processor` | `device.processor` | - | - |
| **Uptime** | `uptime` | `device.uptime` | duration | s |



#### Binary Sensors (6)



| Entity | Object ID | Value Template | Device Class |
|---|---|---|---|
| **Screen** | `screen_on` | `screen.on` | power |
| **Screensaver** | `screensaver_active` | `screen.screensaverActive` | - |
| **Battery Charging** | `battery_charging` | `battery.charging` | battery_charging |
| **Kiosk Mode** | `kiosk_mode` | `device.kioskMode` | - |
| **Device Owner** | `device_owner` | `device.isDeviceOwner` | - |
| **Motion** | `motion_detected` | `webview.motionDetected` | motion |



#### Number Controls (2)

Plus the screenshot and camera interval numbers when image publishing is on, see [Images](#-images-screenshot--camera).

| Entity | Object ID | Command Topic | Value Template | Min | Max | Unit |
|---|---|---|---|---|---|---|
| **Brightness Control** | `brightness_control` | `.../set/brightness` | `screen.brightness` | 0 | 100 | % |
| **Volume Control** | `volume_control` | `.../set/volume` | `audio.volume` | 0 | 100 | % |



#### Switches (4)

Plus the screenshot and camera auto-publish switches when image publishing is on, see [Images](#-images-screenshot--camera).

| Entity | Object ID | Command Topic | Value Template | Payload |
|---|---|---|---|---|
| **Screen Power** | `screen_power` | `.../set/screen` | `screen.on` | ON / OFF |
| **Screensaver** | `screensaver` | `.../set/screensaver` | `screen.screensaverActive` | ON / OFF |
| **Always-on Motion Detection** | `motion_always_on` | `.../set/motion_always_on` | `device.motionAlwaysOn` | ON / OFF |
| **Auto Brightness** | `auto_brightness` | `.../set/auto_brightness` | `autoBrightness.enabled` | ON / OFF |



#### Buttons (15)

Plus one capture button per image stream when image publishing is on, see [Images](#-images-screenshot--camera).

| Entity | Object ID | Command Topic | Icon |
|---|---|---|---|
| **Reload** | `reload` | `.../set/reload` | mdi:reload |
| **Wake** | `wake` | `.../set/wake` | mdi:alarm |
| **Reboot** | `reboot` | `.../set/reboot` | mdi:restart |
| **Clear Cache** | `clear_cache` | `.../set/clear_cache` | mdi:delete-sweep |
| **Lock** | `lock` | `.../set/lock` | mdi:lock |
| **Open Settings** | `open_settings` | `.../set/open_settings` | mdi:cog |
| **Remote Up** | `remote_up` | `.../set/remote_up` | mdi:arrow-up-bold |
| **Remote Down** | `remote_down` | `.../set/remote_down` | mdi:arrow-down-bold |
| **Remote Left** | `remote_left` | `.../set/remote_left` | mdi:arrow-left-bold |
| **Remote Right** | `remote_right` | `.../set/remote_right` | mdi:arrow-right-bold |
| **Remote Select** | `remote_select` | `.../set/remote_select` | mdi:radiobox-marked |
| **Remote Back** | `remote_back` | `.../set/remote_back` | mdi:arrow-left-circle |
| **Remote Home** | `remote_home` | `.../set/remote_home` | mdi:home |
| **Remote Menu** | `remote_menu` | `.../set/remote_menu` | mdi:menu |
| **Remote Play/Pause** | `remote_playpause` | `.../set/remote_playpause` | mdi:play-pause |



#### Text (6)



| Entity | Object ID | Command Topic | Description |
|---|---|---|---|
| **Navigate URL** | `navigate_url` | `.../set/url` | Navigate WebView to a URL (shows `webview.currentUrl`) |
| **Text to Speech** | `tts` | `.../set/tts` | Speak text aloud on the tablet |
| **Toast Message** | `toast` | `.../set/toast` | Show a toast notification on screen |
| **Keyboard Key** | `keyboard_key` | `.../set/keyboard_key` | Press a single key (e.g. `enter`, `a`, `f5`) |
| **Keyboard Combo** | `keyboard_combo` | `.../set/keyboard_combo` | Press a key combination (e.g. `ctrl+c`, `alt+f4`) |
| **Keyboard Text** | `keyboard_text` | `.../set/keyboard_text` | Type a text string into focused field |



#### 📷 Images (Screenshot & Camera)

**Opt-in** — nothing is captured or published until enabled in **Settings → MQTT**. Each enabled
stream publishes a JPEG payload on its own topic and adds these entities:



| Stream | Entities *(prefix `freekiosk_{deviceId}_`)* | Enabled by |
|---|---|---|
| **Screenshot** | `image.*_screenshot_image`, `camera.*_screenshot_cam`, `button.*_screenshot_capture`, `switch.*_screenshot_auto`, `number.*_screenshot_interval` | "Publish Screenshot" |
| **Camera** *(one set per camera present)* | `image.*_camera_front_image`, `camera.*_camera_front_cam`, `button.*_camera_front_capture` (+ `camera_back_*` variants), `switch.*_camera_auto`, `number.*_camera_interval` | "Publish Camera Snapshots" |



Both an `image` and a `camera` entity are published for each stream: `image` works well in
Markdown/picture cards and notifications, `camera` in `picture-glance` / `picture-entity` cards.
They share the same topic, so both show the same picture.



| Setting | Default | Notes |
|---|---|---|
| **Auto-publish** | Off | Publishes periodically; also togglable from HA (`switch`) |
| **Interval** | 60 s (screenshot) / 300 s (camera) | 5-3600 s, also settable from HA (`number`) |
| **JPEG quality** | 70 | Lower quality = smaller MQTT messages |
| **Screenshot max width** | 1280 px | `0` keeps the native resolution |



> [!NOTE]
> Images are published **retained** so Home Assistant restores the last picture after a restart.
> Disabling a stream clears both its discovery config and its retained image, so nothing stale
> is left on the broker.

> [!CAUTION]
> **Anyone who can read the broker can see these pictures, and anyone who can write to the
> command topic can take one.** That is the point of the feature, but it is worth stating:
> a screenshot shows whatever the kiosk displays, including a form somebody is filling in,
> and a camera snapshot shows whoever is standing in front of it.
>
> Three consequences to plan for:
> - **The connection is only encrypted on port 8883.** FreeKiosk enables TLS when the port
>   is 8883 and not otherwise, so on the default 1883 the JPEG crosses the network in clear.
> - **Images are retained**, which is what lets Home Assistant restore them after a restart,
>   but it also means the last picture stays on the broker until something overwrites it.
>   A device that is simply switched off leaves its last snapshot there indefinitely.
>   Disabling the stream and reconnecting clears it (see the note above).
> - **Restrict the topics with a broker ACL.** On Mosquitto, limit who can subscribe to
>   `{baseTopic}/+/image/#` and who can publish to `{baseTopic}/+/set/#`. Turning off
>   "Allow Remote Control" removes the capture commands but not the periodic publishing.

> [!IMPORTANT]
> These are still images, not a video stream. A capture takes ~1-2 s for the camera
> (sensor warm-up), so intervals below 5 s are rejected and repeated requests within 2 s are ignored.

**Total: 51 entities** auto-discovered in Home Assistant (18 sensors, 6 binary sensors,
2 numbers, 4 switches, 15 buttons, 6 texts; 49 in 2.1.0, without Display Mode and Foreground App),
plus up to 13 image entities when screenshot and camera publishing are enabled: 5 for the
screenshot (image, camera, capture button, auto-publish switch, interval number), 3 per camera
present (image, camera, capture button) and the shared camera auto-publish switch and interval
number.


## Command Reference

Commands are sent by publishing to `{baseTopic}/{topicId}/set/{entity}`.



| Topic Suffix | Command | Payload | Description |
|---|---|---|---|
| **brightness** | setBrightness | `0-100` (integer) | Set screen brightness |
| **volume** | setVolume | `0-100` (integer) | Set media volume |
| **screen** | screenOn / screenOff | `ON` / `OFF` | Turn screen on or off |
| **screensaver** | screensaverOn / screensaverOff | `ON` / `OFF` | Enable/disable screensaver |
| **motion_always_on** | setMotionAlwaysOn | `ON` / `OFF` | Toggle always-on motion detection |
| **auto_brightness** | autoBrightnessEnable / autoBrightnessDisable | `ON` / `OFF` | Follow the light sensor with the configured min/max, or go back to the manual brightness |
| **reload** | reload | any | Reload WebView |
| **wake** | wake | any | Wake from screensaver |
| **reboot** | reboot | any | Reboot device (Device Owner required) |
| **clear_cache** | clearCache | any | Clear WebView cache |
| **lock** | lockDevice | any | Lock device screen |
| **open_settings** | openSettings | any | Open the PIN screen to the settings (the PIN is still asked for) |
| **url** | setUrl | URL string | Navigate to URL |
| **mode** | setMode | JSON: `{"mode":"webview","url":"https://..."}`, `{"mode":"external_app","package":"com.app"}` (omit `package` for the stored multi-app config), or `{"mode":"media_player"}` | Switch display mode at runtime (webview / external_app / media_player) |
| **tts** | tts | text string | Text-to-speech (handled natively) |
| **toast** | toast | text string | Show toast notification (handled natively) |
| **launch_app** | launchApp | package name | Launch external app |
| **execute_js** | executeJs | JS code string | Execute JavaScript in WebView |
| **audio_play** | audioPlay | JSON `{"url":"...","loop":false,"volume":50}` | Play audio from URL |
| **audio_stop** | audioStop | any | Stop audio playback |
| **audio_beep** | audioBeep | any | Play beep sound |
| **rotation_start** | rotationStart | any | Start URL rotation |
| **rotation_stop** | rotationStop | any | Stop URL rotation |
| **restart_ui** | restartUi | any | Restart app UI |
| **remote_up** | remoteKey (up) | `PRESS` | D-pad Up |
| **remote_down** | remoteKey (down) | `PRESS` | D-pad Down |
| **remote_left** | remoteKey (left) | `PRESS` | D-pad Left |
| **remote_right** | remoteKey (right) | `PRESS` | D-pad Right |
| **remote_select** | remoteKey (select) | `PRESS` | D-pad Select / Enter |
| **remote_back** | remoteKey (back) | `PRESS` | Back |
| **remote_home** | remoteKey (home) | `PRESS` | Home |
| **remote_menu** | remoteKey (menu) | `PRESS` | Menu |
| **remote_playpause** | remoteKey (playpause) | `PRESS` | Media Play/Pause |
| **keyboard_key** | keyboardKey | key name (e.g. `enter`, `a`, `f5`) | Press a single key |
| **keyboard_combo** | keyboardCombo | combo string (e.g. `ctrl+c`) | Press a key combination |
| **keyboard_text** | keyboardText | text string | Type text into focused field |
| **screenshot_capture** | publishScreenshot | `PRESS` | Capture the screen and publish it on `.../image/screenshot` |
| **camera_capture_front** | publishCameraPhoto (front) | `PRESS` | Capture the front camera and publish it on `.../image/camera_front` |
| **camera_capture_back** | publishCameraPhoto (back) | `PRESS` | Capture the back camera and publish it on `.../image/camera_back` |
| **screenshot_auto** | setImageAutoPublish (screenshot) | `ON` / `OFF` | Toggle periodic screenshot publishing |
| **camera_auto** | setImageAutoPublish (camera) | `ON` / `OFF` | Toggle periodic camera publishing |
| **screenshot_interval** | setImageInterval (screenshot) | `5-3600` (seconds) | Screenshot auto-publish interval |
| **camera_interval** | setImageInterval (camera) | `5-3600` (seconds) | Camera auto-publish interval |



> [!NOTE]
> Commands have full parity with the [REST API](rest-api.md). Both interfaces dispatch through the same native command handler. Remote control and keyboard commands are handled natively via the AccessibilityService (cross-app) or Activity key dispatch (in-app). TTS and Toast are also handled natively (no JS round-trip).


## Motion Detection

FreeKiosk can detect motion using the device camera and report it as a binary sensor in Home Assistant.



| Mode | Behavior | Battery Impact |
|---|---|---|
| **Default** | Motion detection only runs during screensaver (to wake the screen on movement) | Minimal |
| **Always-on** | Continuous motion detection via HA switch or MQTT setting | Higher |



**Always-on mode**: Enable "Always-on Motion Detection" in MQTT settings or via the HA switch entity to run motion detection continuously. The `motion_detected` binary sensor will update in real-time. Note: this uses the camera continuously and increases battery usage.

**Only wake for a face**: with Settings > Display > Screensaver > Motion Detection > *Only wake for a face* on, `motion_detected` turns on only for motion followed by a face in the camera image (a face within about 2 m of the camera; one turned away may be missed). Movement measured on a running camera stream has no face check and is not reported while the option is on. The setting is applied even with always-on motion detection, though the switch is only shown in the screensaver settings while screensaver motion detection is on.

> [!NOTE]
> Camera permission must be granted for motion detection to work. FreeKiosk requests this permission automatically on first launch.


## Connection Behavior

### Auto-reconnect

The MQTT client automatically reconnects when the connection is lost (WiFi drop, broker restart). On reconnect, it:


| Step | Action |
|---|---|
| **1** | Publishes `"online"` to the availability topic |
| **2** | Re-publishes all HA Discovery configs (50, plus the enabled image entities) |
| **3** | Re-subscribes to command topics |
| **4** | Resumes periodic status publishing |



### LWT (Last Will and Testament)

If the connection is lost unexpectedly, the broker publishes `"offline"` to the availability topic. Home Assistant will show the device as "Unavailable".

### Concurrent with REST API

MQTT and the REST API can run simultaneously. Both use the same internal command handler and status data. Enabling MQTT does not disable the REST API.


## Home Assistant on another network (Nabu Casa)

FreeKiosk talks to an **MQTT broker**, never to the Home Assistant API. `mqtt.publish` is a Home Assistant service that publishes to the same broker, so there is no Home Assistant token or session to configure in FreeKiosk.

Nabu Casa remote access is documented as access to the Home Assistant web interface (and to the add-ons served through it); its documentation does not describe carrying MQTT, so do not plan on using it as a broker address. If the tablet is not on the same network as Home Assistant, give it a path to the broker:



| Step | Action |
|---|---|
| **1** | In Home Assistant, install the **Mosquitto broker** add-on and add the MQTT integration |
| **2** | Make the broker reachable from the tablet: put both on a VPN (Tailscale, WireGuard), **or** expose it with TLS on port **8883** |
| **3** | In **Settings > Advanced > MQTT**, enter the broker address, port, username and password |
| **4** | Press **Connect**. Home Assistant discovers the tablet, and `mqtt.publish` automations drive it as in the examples below |



> [!NOTE]
> FreeKiosk enables TLS when the port is 8883 and not otherwise. It uses the system certificate store, so the broker needs a certificate that Android trusts (a self-signed certificate is not accepted).

> [!CAUTION]
> Do not expose a plain-text broker (port 1883) to the Internet. The state, the commands and, when enabled, the screenshots and camera pictures would cross the network in clear. Use a VPN, or TLS on 8883 with a username, a password and the topic ACLs described in [Images](#-images-screenshot--camera).

If the tablet and Home Assistant share a network, skip step 2 and use the broker's local address.


## Testing with MQTT CLI



```bash
# Subscribe to all FreeKiosk topics
mosquitto_sub -h BROKER_IP -t "freekiosk/#" -v

# Check device availability
mosquitto_sub -h BROKER_IP -t "freekiosk/TOPIC_ID/availability"

# Read device state
mosquitto_sub -h BROKER_IP -t "freekiosk/TOPIC_ID/state"

# Set brightness to 50%
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/brightness" -m "50"

# Turn screen off
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/screen" -m "OFF"

# Turn screen on
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/screen" -m "ON"

# Navigate to URL
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/url" -m "https://example.com"

# Start an app with an Android intent URI (same rules as POST /api/url, see rest-api.md)
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/url" -m "intent://192.168.1.20:554/stream_01#Intent;scheme=rtsp;component=org.videolan.vlc/org.videolan.vlc.StartActivity;end"

# Reload WebView
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/reload" -m "PRESS"

# Play audio
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/audio_play" -m '{"url":"https://example.com/sound.mp3","volume":50}'

# Text-to-speech
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/tts" -m "Hello from Home Assistant"

# Show toast
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/toast" -m "Hello!"

# Toggle always-on motion detection
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/motion_always_on" -m "ON"

# Request a screenshot, then watch the payload size arriving
mosquitto_sub -h BROKER_IP -t "freekiosk/TOPIC_ID/image/#" -F "%t %l bytes" &
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/screenshot_capture" -m "PRESS"

# Request a front camera snapshot and save it to a file
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/camera_capture_front" -m "PRESS"
mosquitto_sub -h BROKER_IP -t "freekiosk/TOPIC_ID/image/camera_front" -C 1 > snapshot.jpg

# Publish a screenshot every 30 seconds
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/screenshot_interval" -m "30"
mosquitto_pub -h BROKER_IP -t "freekiosk/TOPIC_ID/set/screenshot_auto" -m "ON"

# View HA discovery configs
mosquitto_sub -h BROKER_IP -t "homeassistant/#" -v
```



Replace `BROKER_IP` with your MQTT broker IP and `TOPIC_ID` with the device name (e.g. `lobby`) or Android ID if no name is configured.


## 🏠 Home Assistant Examples

### 🤖 Automations

#### 🏃 Wake tablet on room motion



```yaml
automation:
  - alias: "Wake Tablet on Room Motion"
    trigger:
      - platform: state
        entity_id: binary_sensor.freekiosk_abc123_motion
        to: "on"
    condition:
      - condition: state
        entity_id: binary_sensor.freekiosk_abc123_screensaver_active
        state: "on"
    action:
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/wake"
          payload: "PRESS"
```



#### 🌙 Turn off tablet screen at night



```yaml
automation:
  - alias: "Tablet Screen Off at Night"
    trigger:
      - platform: time
        at: "23:00:00"
    action:
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/screen"
          payload: "OFF"
```



#### 🌅 Turn on tablet screen in the morning



```yaml
automation:
  - alias: "Tablet Screen On in Morning"
    trigger:
      - platform: time
        at: "07:00:00"
    action:
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/screen"
          payload: "ON"
```



#### 🔔 Doorbell alert on tablet



```yaml
automation:
  - alias: "Doorbell Alert on Tablet"
    trigger:
      - platform: state
        entity_id: binary_sensor.doorbell
        to: "on"
    action:
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/audio_beep"
          payload: "PRESS"
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/toast"
          payload: "Someone is at the door!"
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/url"
          payload: "http://homeassistant:8123/lovelace/cameras"
```



#### 💡 Adjust brightness based on room light



```yaml
automation:
  - alias: "Tablet Auto Brightness via MQTT"
    trigger:
      - platform: state
        entity_id: sensor.living_room_light_level
    action:
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/brightness"
          payload: >-
            {{ (states('sensor.living_room_light_level') | float / 10) | int | min(100) }}
```



#### 🗣️ TTS announcement



```yaml
automation:
  - alias: "Announce Weather on Tablet"
    trigger:
      - platform: time
        at: "08:00:00"
    action:
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/tts"
          payload: "Good morning! Today's forecast is {{ states('weather.home') }}."
```



#### 📷 Check what the kiosk is displaying after an update



```yaml
automation:
  - alias: "Notify with Kiosk Screenshot"
    trigger:
      - platform: state
        entity_id: update.freekiosk_lobby
        to: "off"
    action:
      # Ask for a fresh screenshot, then give the tablet time to capture and publish it
      - service: mqtt.publish
        data:
          topic: "freekiosk/lobby/set/screenshot_capture"
          payload: "PRESS"
      - delay: "00:00:05"
      - service: notify.mobile_app_phone
        data:
          message: "Lobby kiosk after update"
          data:
            image: /api/image_proxy/image.freekiosk_abc123_screenshot_image
```



### 📊 Dashboard Card (Lovelace)



```yaml
type: entities
title: Tablet
entities:
  - entity: sensor.freekiosk_abc123_battery_level
  - entity: binary_sensor.freekiosk_abc123_battery_charging
  - entity: binary_sensor.freekiosk_abc123_screen_on
  - entity: number.freekiosk_abc123_brightness_control
  - entity: number.freekiosk_abc123_volume_control
  - entity: switch.freekiosk_abc123_screen_power
  - entity: switch.freekiosk_abc123_screensaver
  - entity: switch.freekiosk_abc123_motion_always_on
  - entity: binary_sensor.freekiosk_abc123_motion_detected
  - entity: text.freekiosk_abc123_tts
  - entity: text.freekiosk_abc123_toast
  - entity: sensor.freekiosk_abc123_wifi_ssid
  - entity: sensor.freekiosk_abc123_wifi_signal
  - entity: button.freekiosk_abc123_reload
  - entity: button.freekiosk_abc123_wake
  - entity: button.freekiosk_abc123_reboot
```



Kiosk screen and camera (when image publishing is enabled):



```yaml
type: picture-glance
title: Lobby Kiosk
camera_image: camera.freekiosk_abc123_screenshot_cam
camera_view: auto
entities:
  - entity: button.freekiosk_abc123_screenshot_capture
  - entity: switch.freekiosk_abc123_screenshot_auto
  - entity: binary_sensor.freekiosk_abc123_screen_on
```




## Troubleshooting

### Device not appearing in Home Assistant



| Check | Solution |
|---|---|
| **MQTT Integration** | Verify MQTT integration is configured in HA |
| **Broker Reachability** | Check broker URL is correct and reachable from tablet |
| **Discovery Enabled** | Check MQTT Discovery is enabled in HA (Settings > Integrations > MQTT > Configure) |
| **Discovery Messages** | Use `mosquitto_sub -h BROKER_IP -t "homeassistant/#" -v` to verify discovery messages |



### Entities showing "Unknown"



| Issue | Solution |
|---|---|
| **First Status Publish** | Wait for the first status publish (up to 30 seconds by default) |
| **State Topic** | Check: `mosquitto_sub -h BROKER_IP -t "freekiosk/TOPIC_ID/state"` |
| **Binary Sensors** | Ensure state JSON contains expected boolean fields |
| **TTS/Toast** | These always show empty — this is by design (fire-and-forget commands) |



### Connection keeps dropping



| Cause | Solution |
|---|---|
| **WiFi Stability** | Check WiFi stability on the tablet |
| **Client ID Conflict** | Verify broker allows the configured client ID |
| **Duplicate Client** | Check if another client is using the same client ID |
| **Normal Behavior** | The client auto-reconnects automatically — brief disconnections are normal |



### Screen Power switch flips back to ON



| Issue | Solution |
|---|---|
| **Version Bug** | This is resolved in v1.2.20+. The tablet publishes the new state as soon as the screen actually changes (native `ACTION_SCREEN_ON`/`OFF` hook), so Home Assistant no longer keeps the previous value until the next periodic publish |
| **No Device Owner / Accessibility** | Without either, FreeKiosk cannot power the display off, it only dims it to 0. The state then honestly reports `on`, so the switch returns to ON. Enable Device Owner or the FreeKiosk accessibility service |



### Screensaver switch does not turn the screensaver on



| Issue | Solution |
|---|---|
| **Version Bug** | Resolved in v1.2.20+. Sending `ON` now shows the screensaver immediately; before, it only re-enabled the feature and the screen went dark after the inactivity timeout |
| **Entity Meaning** | The switch mirrors `screen.screensaverActive`, i.e. whether the screensaver is showing right now, not whether the feature is enabled in settings |



### Device becomes unavailable after a few hours



| Cause | Solution |
|---|---|
| **Doze / battery optimization** | Once the tablet is unplugged and idle, Android defers the app's network and the broker drops the connection despite the wake lock FreeKiosk holds. Exempt FreeKiosk: the MQTT settings section shows a warning with a one-tap button when the exemption is missing |
| **Lock Mode active** | Supported from v1.2.20+: FreeKiosk whitelists the system dialog for the few seconds it is shown, so the in-app button works while pinned. If the dialog still does not appear, grant it over ADB: `adb shell dumpsys deviceidle whitelist +com.freekiosk` |
| **Keep it plugged in** | A tablet on permanent power never enters Doze, which is the usual kiosk setup |
| **Process killed (no Lock Mode)** | Without Lock Mode, FreeKiosk used to run with no foreground service, so OEM battery managers could kill it and MQTT never came back. From v1.2.20+ a silent keep-alive notification appears when MQTT is enabled without Lock Mode. Do not disable that notification |


### Motion detection not working



| Issue | Solution |
|---|---|
| **Camera Permission** | Grant camera permission to the app (requested automatically on first launch) |
| **Default Behavior** | By default, motion only activates during screensaver |
| **Always-on Mode** | Enable "Always-on Motion Detection" for continuous detection |
| **Debug Logs** | Check logs: `adb logcat | grep MotionDetection` |



### Screenshot or camera image not updating



| Issue | Solution |
|---|---|
| **Stream Disabled** | Enable "Publish Screenshot" / "Publish Camera Snapshots" in Settings > MQTT — both are off by default |
| **Entities Missing** | The entity set is published on connect: reconnect MQTT after enabling a stream |
| **Camera Busy** | Motion detection holds the camera: the snapshot gives up after ~10 s (`Camera capture failed … nothing published`), the previous image is kept and motion detection recovers on its own. Turn off always-on motion detection, or capture while the screensaver is idle |
| **Screen Off** | *Expected, not measured:* screenshots need a window on screen, so they should fail while the screen is off, and camera snapshots should keep working since their path is fully native. Not yet verified on a device |
| **Camera Permission** | Grant camera permission (requested when enabling the camera stream) |
| **Payload Too Large** | Some brokers cap message size (Mosquitto `message_size_limit`). Lower the JPEG quality / max width; a warning is logged above 1 MB |
| **Repeated Requests** | Two captures of the same stream within 2 seconds are throttled — the second is ignored |
| **Debug Logs** | Check logs: `adb logcat \| grep MqttImagePublisher` |



### WiFi SSID showing "WiFi" instead of real name



| Issue | Solution |
|---|---|
| **Location Permission** | Grant location permissions (requested automatically on first launch) |
| **Android Requirement** | Android requires location permissions to read WiFi SSID (Android 8.0+) |



### TTS not speaking



| Issue | Solution |
|---|---|
| **TTS Engine** | Ensure the device has a TTS engine installed (most Android devices include Google TTS) |
| **Volume** | Check device volume is not muted |
| **Native Handling** | TTS is handled natively by the MQTT module — no need for the REST API to be running |




## Technical Details



| Component | Details |
|---|---|
| **MQTT Library** | HiveMQ MQTT Client (`com.hivemq:hivemq-mqtt-client:1.3.12`) |
| **Connection** | Automatic reconnect with exponential backoff |
| **Clean Session** | Yes (no persistent subscriptions) |
| **Keep Alive** | 30 seconds |
| **Thread Safety** | MQTT callbacks are dispatched to the main thread via `Handler(Looper.getMainLooper())` |
| **Password Storage** | Encrypted in Android Keychain (same as REST API key) |
| **TTS & Toast** | Handled natively in the MQTT module (no JS round-trip) |
| **Image Publishing** | Off by default. Captured and published natively, JPEG payloads on `.../image/*`, QoS 0, **retained**. Readable by anyone with subscribe rights on the topic, and in clear text unless the broker port is 8883 (see the caution in [Images](#-images-screenshot--camera)) |




## See Also



| Document | Focus |
|---|---|
| **REST API Documentation** | HTTP-based integration (polling) |
| **ADB Configuration Guide** | Headless provisioning via ADB |
| **Installation Guide** | Device setup |
| **Integrations Overview** | Comparison of integration methods |








