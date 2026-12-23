# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What is FreeKiosk

FreeKiosk is a free, open-source Android kiosk platform built with React Native + TypeScript, with extensive Kotlin native modules for device control. It is designed as an open alternative to Fully Kiosk Browser.

Key capabilities: WebView kiosk, external app launcher, dashboard, media player, 40+ REST API endpoints, MQTT/Home Assistant integration, Device Owner mode, ADB provisioning.

## Commands

```bash
# Development
npm start                           # Start Metro bundler
npm run android                     # Run on connected device/emulator
npm run lint                        # ESLint
npm test                            # Jest unit tests
npm test -- --testPathPattern=foo   # Run a single test file

# Android build - three variants, selected by a -P flag
cd android && ./gradlew assembleRelease                 # APK for the GitHub release
cd android && ./gradlew assembleRelease -Pcloudprovi    # APK uploaded to the cloud
cd android && ./gradlew bundleRelease   -Pplaystore     # AAB for the Play Store
```

| Build | Goes where | Self-update | AccessibilityService |
|-------|-----------|-------------|----------------------|
| `assembleRelease` | GitHub release, website download | yes | yes |
| `assembleRelease -Pcloudprovi` | uploaded as the cloud's beta APK | yes | **stripped** |
| `bundleRelease -Pplaystore` | Play Store | **no** | **stripped** |

**A release needs two APK builds, not one.** The cloud serves its uploaded APK through two
routes - the public `dpc-apk-download` the Android setup wizard fetches during QR
provisioning, and the dashboard download a signed-in tester uses - so that one has to be the
`-Pcloudprovi` build. Play Protect blocks a sideloaded install outright when the app declares
an accessibility service ("App blocked to protect your device"), which kills QR provisioning
mid-wizard with no way past it. The GitHub APK keeps the service, so anyone provisioning over
ADB still gets it, and ADB is the only way to grant the `WRITE_SECURE_SETTINGS` it needs to
turn on anyway.

The Play Store build alone also has the rating prompt (`src/utils/reviewPrompt.ts`: a support banner after 5 openings of the settings, Google's in-app review after 15 and a week of use) and the Advanced > About section. The Play In-App Review library is a `-Pplaystore` dependency, and `InAppReviewFlow.kt` exists twice, the real one in `android/app/src/playstore/java` and a stub in `src/nostore/java`, chosen by the `sourceSets` block of `app/build.gradle`. Google forbids a question about the person's opinion before the rating card, so nothing may make the card depend on an answer, and a button never triggers the in-app dialog (it opens the store page).

The two flags are mutually exclusive and the build fails if both are set. Each strips its
service with `tools:node="remove"` in `android/app/src/<flag>/AndroidManifest.xml`, which
removes the declaration rather than disabling it - Play Protect reads the manifest, so
`android:enabled="false"` would not help.

Output APK: `android/app/build/outputs/apk/release/app-release.apk`

Requirements: Node 20+, JDK 17+, Android SDK 26+.

## Architecture

### React Native ↔ Native Bridge Pattern

Every piece of device functionality lives in a Kotlin module (`android/app/src/main/java/com/freekiosk/`) paired with a TypeScript bridge in `src/utils/`. When adding device-level features, both sides must be updated together.

Key native modules:
- **KioskModule.kt** — lock task, screen on/off, power, home button override
- **AppLauncherModule.kt** — external app lifecycle management
- **BlockingOverlayModule.kt** — draws overlay views to block UI regions
- **HttpServerModule.kt** — embedded HTTP server for REST API
- **FreeKioskAccessibilityService.kt** — accessibility service for back-button/gesture suppression
- **BackgroundAppMonitorService.kt** / **KioskWatchdogService.kt** — foreground services keeping kiosk alive

### State & Storage

`src/utils/storage.ts` is the central persistent state layer (~2000+ lines). All settings, kiosk config, and feature flags are stored via AsyncStorage abstractions here. `src/utils/secureStorage.ts` handles credentials via Keychain. Virtually every component reads settings through these utilities.

### Display Modes

`src/screens/KioskScreen.tsx` is the primary runtime screen. It conditionally renders one of:
- **WebViewComponent** — wraps `react-native-webview` with auto-reload, keyboard avoidance, cookie injection, HTTP basic auth
- **ExternalAppOverlay** — launches and monitors an external Android app
- **MediaPlayerComponent** — video/image slideshow player
- **DashboardGrid** — tile-based launcher

Mode is determined by settings read from storage at startup.

### Settings UI

`src/screens/settings/SettingsScreenNew.tsx` hosts a tabbed settings interface. Each tab is a separate component under `src/screens/settings/tabs/` and `src/components/settings/`. The components are plain React Native views styled from `src/theme` (React Native Paper is a dependency but is not used).

The settings, Blocking Overlays and PIN screens follow **Settings > General > Appearance** (`light` by default, `dark`, `system`; `@kiosk_app_theme`, #164): `AppNavigator` wraps them in `withAppTheme`, and their components take colours from the theme, never from a static import: `const makeStyles = ({ Colors, Typography, pick }: ThemeTokens) => StyleSheet.create({...})` at module level, `const styles = useThemedStyles(makeStyles)` and `const { Colors } = useTheme()` in the component (`src/theme/ThemeContext.tsx`). `Colors` is the light palette and `DarkColors` its dark twin, key for key (`*Light` are tinted backgrounds, `*Dark` the text drawn on them); a colour with no palette entry goes through `pick(light, dark)` so the light theme stays exactly as it was. Give every `Text` and `TextInput` an explicit colour: without one Android uses the system theme, not this setting. Outside the scope (kiosk screen, setup wizard) `useTheme()` gives the light theme. `__tests__/SettingsDarkTheme.test.tsx` checks the text contrast of the shared components.

### First launch

`src/screens/SetupWizardScreen.tsx` is the guided first launch (page address, own PIN, keep-alive, lock, "ready" screen with tap practice). `AppNavigator` starts on it only when `isFreshInstall()` (`src/utils/setupWizard.ts`) says nothing is configured: no `@kiosk_*` key but the language and the wizard flag, no PIN, no cloud enrolment, no pending QR enrolment, no pending ADB config. Anything that writes configuration before the first JS run (ADB, cloud, an earlier version) must keep counting as "configured". Nothing is a kiosk yet while it is on screen: it shows the status and navigation bars (`KioskModule.setSystemBarsVisible`, read by `MainActivity.hideSystemUI()`, which pads the content with the bar insets and, below Android 11, lifts the `FLAG_FULLSCREEN` that `App.tsx`'s hidden `StatusBar` sets) and hides them again when it unmounts, and Back on the welcome step leaves the app. Right after the page address, a `page` step (not on TV, skipped with a setup QR code) asks whether the page itself uses the camera, the microphone or the location and requests only the ticked ones: Android shows no permission prompt once the kiosk is pinned. **No runtime permission is asked at launch** (#499): a Device Owner gets them silently from `MainActivity`, everyone else is asked by `askPermissions()` (`src/utils/runtimePermissions.ts`) when they turn on the feature that needs one (Auto Wake: notifications; REST API: location and camera; MQTT: location; lock screen Wi-Fi / Bluetooth / audio controls and the status bar Bluetooth icon: location, nearby devices, Bluetooth; motion detection, MQTT camera, camera stream and the QR scanner ask for the camera themselves). A new feature needing a runtime permission asks it the same way, from its switch. It saves nothing until "Start the kiosk", and leaves for the settings through the PIN screen (the kiosk screen revokes the settings access when it mounts, so a direct jump to Settings is refused). On Android TV: `hasTVPreferredFocus`/`autoFocus` on each step (remounted by `key`), and no lock choice without Device Owner (pinning does not start there).

FreeKiosk Cloud comes right under the main button: **Connect to FreeKiosk Cloud** opens Settings > Advanced > Cloud at once (`grantSettingsAccess()` then a reset to `[Settings]` alone, the kiosk screen not mounted; no PIN to choose, the default 1234 stays until the user sets one; not marked as set up, so a restart before enrollment shows the welcome screen again). "Open the settings" and the cloud card of the "ready" screen use the same direct path with the PIN just chosen.

A **scan icon in the top right corner** (not on TV) opens a screen explaining the two codes, then one scanner reads both, sorted by `src/utils/scannedCode.ts`: a FreeKiosk Cloud enrollment code (the bare token the dashboard encodes, or JSON `{url, token}` / `url|token`) goes to Advanced > Cloud with the token passed as `cloudToken`/`cloudUrl` params, and `AdvancedTab` fills the fields and asks to enroll; a setup code is a JSON object made on the website (`freekiosk-website`, `/setup-qr/`), read and validated by `src/utils/setupQr.ts` (the website page applies the same rules for the PIN, the API key and the address, keep both in step; the format is documented in `docs/installation.md`). Only the page address and the format version are required; the PIN, the REST API key, the lock, auto launch, orientation, brightness, status bar and an `expires` instant are optional. A summary is shown before anything is applied, the wizard then skips what the code answers (the PIN step stays when the code has none), and nothing is saved before "Start the kiosk", as usual. Format version 2 adds an optional `settings` object (wave 1: `SETUP_QR_SETTINGS` in `setupQr.ts`, named like the structured config sent to the cloud; applied in `SetupWizardScreen` through `QR_SETTING_SAVE`, summary labels through `QR_SETTING_LABEL`): both versions are read, a version-1 reader refuses version 2, and a setting the app does not apply is listed as unused (RushB-fr/freekiosk#460, the iOS app and the website follow the same table). The scan is offered at the first launch only. The code is unsigned: `expires` is a guard against an old printed code, not a protection. The ML Kit barcode model is bundled (`VisionCamera_enableCodeScanner = true` in `android/build.gradle`, about 2.4 MB) so the scan works on tablets without Google services; without it VisionCamera downloads the model through Google Play Services. To test on an emulator: it needs a front camera (`-camera-front emulated`, otherwise CameraX refuses to start and VisionCamera sees no camera), and the QR can be shown by replacing `poster.png` and placing it in `Toren1BD.posters` of the emulator `resources` folder with `-camera-back virtualscene`.

### Navigation

Minimal stack: `src/navigation/AppNavigator.tsx` routes between KioskScreen, PinScreen, SettingsScreenNew, and BlockingOverlaysScreen.

### REST API & MQTT

`src/utils/ApiService.ts` handles inbound REST requests (routed through `HttpServerModule`). `src/utils/MqttModule.ts` manages MQTT for Home Assistant discovery. Documentation for all endpoints is in `docs/rest-api.md` and `docs/MQTT.md`.

### Types

Shared TypeScript types for complex features live in `src/types/` — important ones: `managedApps.ts`, `dashboard.ts`, `blockingOverlay.ts`, `screenScheduler.ts`, `planner.ts`.

### Dependency Patches

`patches/` contains patch-package patches applied via `postinstall`. Do not upgrade patched dependencies without verifying the patches still apply.

Current patches:
- **`react-native-webview+13.16.0.patch`** — auto-grant camera/mic permissions in kiosk mode (and, since #219, also request the matching Android runtime permission when it is missing: auto-granting only covers the web layer, and nothing else in the app asked for `CAMERA`/`RECORD_AUDIO` outside the permission wizard. The system suppresses that dialog in lock task, so it has to be granted before Lock Mode), SSL certificate handling (self-signed warning dialog, accepted-fingerprint store; a main-frame navigation to another host - link, popup, redirect - is recognised from the target seen in `shouldOverrideUrlLoading`/`onPageStarted`, because `WebView.getUrl()` still returns the old page then, #421), a native `DownloadListener` hook routing PDFs to the bundled viewer, `injectedJavaScriptBeforeContentLoaded` registered as a real document-start script in every frame (`WebViewCompat.addDocumentStartJavaScript`, re-registered when it changes, before the source loads) when `injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}` - the media guard of #177 relies on it to reach cross-origin iframes and pages loaded while paused, and a guard in `RNCWebViewManagerImpl.applyUserAgentString()` that catches the `IllegalArgumentException` Chromium throws for a custom User-Agent containing illegal header characters (it crashed the app on the Fabric mount thread) and falls back to the default UA.
- **`@react-native-community+slider+5.1.1.patch`** — re-entrancy guard in `ReactSliderManager.onProgressChanged()` to stop a `StackOverflowError` when initializing a Slider on Android 8.x (#86).
- **`@react-native-cookies+cookies+6.2.1.patch`** — build/compat fix.
- **`react-native-vision-camera+4.7.3.patch`** — four fixes: (1) guard `CameraDevicesManager` against `getCameraIdList()` returning `null` on cameraless x86 / BlissOS devices, which otherwise throws an NPE during TurboModule init and crashes the app on launch (#187); (2) `runOnUiThreadAndWait()` now routes exceptions back to the suspended coroutine via `resumeWith(Result.failure(e))` instead of letting them escape as an uncaught exception on the UI Handler thread (which crashed the app); (3) `CameraViewModule.takePhoto()` calls `findCameraView()` inside `withPromise` so a `ViewNotFoundError` (CameraView unmounted mid-capture, e.g. motion detection) rejects the promise instead of crashing — the `backgroundCoroutineScope` has no exception handler. Together (2)+(3) fix the `ViewNotFoundError` crash from `findCameraView` reported on v1.2.19. (4) `OrientationManager.setTargetOutputOrientation()` reads the current display rotation: it started at `ROTATION_0` and only learned the rotation from a display change, which a kiosk screen never makes, so photos came out turned for a portrait screen and the motion detector's face check (which only finds upright faces) saw every face sideways.
