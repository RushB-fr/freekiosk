# Frequently Asked Questions

**Common questions and troubleshooting for FreeKiosk**

[Docs Home](README.md) • [Installation](installation.md) • [Integrations](INTEGRATIONS.md)

> [!TIP]
> Start from [Installation Guide](installation.md) for first deployment, then use this page for edge cases.

## Installation

**Q: Do I need to root my tablet?**
- **A:** No! FreeKiosk uses Android's official Device Owner API. **No root required**.

**Q: Do I need Android Studio?**
- **A:** No! Just ADB tool (15 MB download). See [Installation Guide](installation.md).

**Q: Can I install from Play Store?**
- **A:** Yes! Search "FreeKiosk" on Google Play Store, or download APK from [Releases](https://github.com/rushb-fr/freekiosk/releases).

**Q: Which Android versions are supported?**
- **A:** Android 8.0+ (API 26 and above).

## Device Owner

**Q: What is Device Owner mode?**
- **A:** Device Owner is Android's official enterprise feature that gives FreeKiosk complete control over the device for full kiosk lockdown. It's like MDM (Mobile Device Management) but built into Android.

**Q: Is Device Owner required?**
- **A:** No, but **highly recommended** for production use. Without Device Owner, kiosk lockdown is partial (users may exit with back button, see notifications, etc.).

**Q: Can I activate Device Owner after installing FreeKiosk?**
- **A:** Yes! You just need to remove **all accounts** from the device first (Settings → Accounts). Once the `dpm` command succeeds, you can sign back into your accounts. A factory reset is **not** required — only the absence of active accounts matters.

**Q: Factory reset required?**
- **A:** No! Android's actual requirement is that **no user accounts** are active on the device. Simply remove all accounts (Google, Samsung, Microsoft, SIM profiles), run the `dpm` command, then sign back in. A factory reset is only needed as a fallback if account removal alone doesn't work (some devices retain hidden accounts).

**Q: Can I remove Device Owner?**
- **A:** Yes! In FreeKiosk settings (5 taps, PIN), Advanced tab, use the "⚠️ Remove Device Owner" button (NOT "Exit Kiosk Mode"). ADB cannot do it: `adb shell dpm remove-active-admin` is refused for the released app (`SecurityException: Attempt to remove non-test admin`), because Android only allows it for an app built `android:testOnly`.

**Q: Does Device Owner void warranty?**
- **A:** No. Device Owner is an official Android feature with no system modifications.

## Usage

**Q: How to access settings in kiosk mode?**
- **A:** Tap 5 times on the secret button (default: bottom-right corner), then enter your PIN code.

**Q: Can I use custom URLs?**
- **A:** Yes! Any HTTPS/HTTP URL works (Home Assistant, dashboards, websites, web apps, etc.).

**Q: Does it work with Home Assistant?**
- **A:** Perfectly! Many users deploy FreeKiosk for Home Assistant dashboards.

**Q: Does it work with ioBroker?**
- **A:** Yes, through the [ioBroker.freekiosk](https://github.com/typhosj/ioBroker.freekiosk) adapter, over REST or MQTT. See [Integrations > ioBroker](INTEGRATIONS.md#iobroker).

**Q: Can I display local HTML files?**
- **A:** Yes, in Website mode, in three ways. For all of them you must turn on **General > PDF Viewer >
  Inline PDF Viewer** first (the settings screen refuses a local file until you do): that setting is what
  grants the WebView file access (`allowFileAccess`, `allowFileAccessFromFileURLs`,
  `allowUniversalAccessFromFileURLs`, the `file://` and `content://` origins). Without it the page
  fails with `net::ERR_ACCESS_DENIED`.
  1. **In FreeKiosk's own folder**, which needs nothing more. Enter, for example,
     `file:///storage/emulated/0/Android/data/com.freekiosk/files/dashboard/index.html`. A page there can load
     the images, styles and scripts next to it.
  2. **Anywhere on the device**: type the path, `/storage/emulated/0/news/news001.html` or
     `file:///storage/emulated/0/news/news001.html` (a path, or `file://` with a slash too few, becomes a
     `file:///` address when you save). Android must allow FreeKiosk **All files access**: the settings screen
     tells you and opens that Android screen, or over ADB:
     `adb shell appops set com.freekiosk MANAGE_EXTERNAL_STORAGE allow`. **Not in the Play Store build**, which has
     no such permission: use the app's folder or the next option there.
  3. **General > URL to Display > Choose a local HTML file**: pick the page with Android's document picker. The file is
     read where it is (the address is a `content://` document that FreeKiosk keeps the permission on, also after a
     restart), so a page that another app rewrites is shown fresh. It needs no extra permission, but the images and
     scripts next to the page do not load: use one self-contained file. A TV without a document picker has no such button.
     The permission is on that one file: if another app replaces it with a new file (delete, then create, as some sync
     apps do) the page fails with `net::ERR_FILE_NOT_FOUND` until you pick it again, whereas a file rewritten in place
     keeps working. Checked on an Android 14 tablet: after `adb push` over the file the page failed, and loaded again
     after picking the file again.

**Q: How do I change the URL?**
- **A:** Tap 5 times bottom-right → Enter PIN → **General** tab → **URL to Display**.

**Q: I forgot my PIN code. What do I do?**
- **A:** If Device Owner is active: You'll need to factory reset. ADB cannot remove Device Owner without the app (`dpm remove-active-admin` is refused for a released build). This is by design for security.

**Q: Can I rotate between multiple URLs?**
- **A:** Yes. In **Settings > General > URL Rotation**, turn on **Enable Rotation**, add at least 2 URLs and set the **Rotation Interval (seconds)**. To show given URLs at set times instead, use **Settings > General > URL Planner** (**Enable Scheduled URLs**); scheduled events take priority over the rotation. URL Rotation is not available in Dashboard mode.

## Compatibility

**Q: Which tablets are supported?**
- **A:** Any Android 8.0+ tablet. Tested on:
  | Brand | Models |
  |---|---|
  | **Samsung** | Galaxy Tab A8, A9+, S6 Lite |
  | **Lenovo** | Tab M10, M11 |
  | **Xiaomi** | Redmi Pad SE |
  | **Generic** | Most Android tablets |

**Q: Does it work on Samsung tablets?**
- **A:** Yes! Device Owner mode specifically blocks Samsung update popups and bloatware.

**Q: Does it work on Fire tablets (Amazon)?**
- **A:** Should work, but not officially tested. Device Owner setup may differ on Fire OS.

**Q: Does it work on smartphones?**
- **A:** Technically yes, but FreeKiosk is optimized for tablets. Phone screens are small for kiosk displays.

**Q: Does it work on Chromebooks?**
- **A:** No. FreeKiosk is Android-only.

## Troubleshooting

**Q: Kiosk mode doesn't lock completely**
- **A:** Make sure Device Owner is activated. Without Device Owner, lockdown is partial. See [Installation Guide](installation.md#advanced-install-device-owner-mode).

**Q: System notifications still appear**
- **A:** Device Owner mode blocks all notifications. If they still appear:
  1. Verify Device Owner is active: `adb shell dpm list-owners`
  2. Check that **Settings > Security > Lock Mode > Allow Notifications (NFC)** is off (the default): when it is on, the notification panel is reachable
  3. Reboot tablet
  4. Restart kiosk mode

**Q: My website can scan NFC tags in Chrome. How do I enable this in FreeKiosk?**
- **A:** Enable NFC in Android, then turn on **Settings > Security > Web NFC > Read NFC tags on web pages** and save. Open the configured HTTPS site and tap its scan button. Check the origin shown in the Web NFC dialog.
  - **Allow once** covers the current page, including repeat scans. Reloading or opening a new document ends that permission.
  - **Always allow** lets that HTTPS origin (host and port) start scanning without another prompt, even after a restart. This applies to every path on that origin. Other subdomains and ports need separate approval.
  - **Cancel** rejects the request without remembering a decision.
- The Web NFC switch controls access independently of Device Owner and **Allow NFC Tags In Lock Mode**. Turning Web NFC off stops access but keeps saved choices. Persistent approvals are local to this installation, are excluded from configuration exports, and are removed when Android app data is cleared.
- FreeKiosk adds read-only `NDEFReader.scan()` support on Android WebViews with document-start scripts and origin-scoped messaging. If the API is missing, update Android System WebView and check that the final page has the same scheme, host and port as the configured URL. Only the top page can scan. Enabling Web NFC also blocks mixed HTTP content on that WebView.
- Subscribe to `reading` and `readingerror` on the reader. A reading contains the tag serial number and NDEF records. Text, URL, MIME and external records are supported. Writing, locking tags and raw card commands are outside this feature. Scanning pauses while the page is hidden. Abort with an `AbortController` to release the reader and let Android handle tags again.

**Q: An NFC tag (for example a Home Assistant tag) does nothing in Lock Mode**
- **A:** Android does not open the tag's app directly: it first starts a screen of the system NFC service, which Lock Mode refuses. Turn on **Settings > Security > Allow NFC Tags In Lock Mode** (`--ez allow_nfc_tags true`). It needs Device Owner, it applies the next time Lock Mode starts, and the app the tag opens (Home Assistant Companion, for example) must also be a managed app. It is off by default because the whitelist is per package: with it on, every screen of the NFC service, such as a list of apps or a Wi-Fi connection request, can appear over the kiosk when a tag is scanned, so use it only if you control the tags and who can reach the device.

**Q: Samsung update popup appears**
- **A:** Device Owner mode should block Samsung popups: when Lock Mode starts with Device Owner, FreeKiosk suspends the Samsung update apps and postpones system updates (there is no setting for it). If they still appear, try:
  1. Verify Device Owner: `adb shell dpm list-owners`
  2. Make sure Lock Mode is on, then restart kiosk mode

**Q: WebView doesn't load my URL**
- **Causes:**
  - URL is not HTTPS/HTTP
  - No internet connection
  - Self-signed SSL certificate (not trusted)
- **Solutions:**
  - Use valid HTTPS URL
  - Check WiFi connection
  - Use trusted SSL certificate
  - For a self-signed certificate, accept the warning once, or trust its SHA-256 fingerprint in advance in **Settings > Advanced > Trusted certificates** (or with the `trusted_cert_fingerprints` ADB key), for a tablet nobody is in front of

**Q: App crashes on start**
- **A:** Please report a bug with:
  - Device model
  - Android version
  - Crash logs (if possible)

**Q: FreeKiosk doesn't auto-start after hard restart**
- **A:** A hard restart (holding power + volume buttons for 10s) may reset the app to initial state. Make sure "Launch on Boot" is enabled in Settings → Security tab. Starting from v1.3.0, the app checks the stored setting before launching, ensuring consistent behavior.

**Q: Power button doesn't work in kiosk mode**
- **A:** By default, a long press on the power button shows the power menu (Restart/Shutdown) in Lock Mode, and a short press turns the screen on or off. The setting is **Block Power Menu** in Settings → Security tab → Lock Mode section (shown when Lock Mode is on and FreeKiosk is Device Owner): turn it on and a long press does nothing. Blocking the power menu may mute audio on some Samsung/OneUI devices, which is why it is off by default.

**Q: Are my settings preserved after updating FreeKiosk?**
- **A:** **Yes!** All your settings (URL, PIN, display mode, etc.) are stored locally on your device and are preserved when updating FreeKiosk. You don't need to reconfigure anything after an update.

## Dashboard Mode

**Q: What is Dashboard Mode?**
- **A:** Dashboard Mode replaces the single-URL WebView with a grid of configurable URL tiles. Each tile has a name and a URL — tap it to open the page. A navigation bar lets you go back, forward, refresh, or return to the grid.

**Q: How do I enable Dashboard Mode?**
- **A:** Go to Settings → General tab → **URL to Display** → turn on "Use Dashboard Mode". Then add your tiles, with a name and URL for each, in the Dashboard tab.

**Q: Can I use Dashboard Mode with Inactivity Return?**
- **A:** Yes! Enable "Inactivity Return" in Settings → General. After the configured timeout without touch, the app automatically returns to the dashboard grid.

**Q: What happens with the URL Planner in Dashboard Mode?**
- **A:** Scheduled planner events take priority — they switch from the grid to the scheduled URL. When the event ends, the app returns to the dashboard grid automatically.

**Q: How many tiles can I create?**
- **A:** There is no hard limit. The grid adapts to the number of tiles.

## Features

**Q: Can I customize the PIN length?**
- **A:** A numeric PIN is 4-6 digits. For a longer one, turn on **Settings > General > Password > Advanced Password Mode**: the password can then use letters, numbers and special characters, minimum 4 characters.

**Q: Can I hide the "Exit Kiosk Mode" button?**
- **A:** Not yet, but planned for v1.1 (configurable in settings).

**Q: Can I schedule the screen on/off?**
- **A:** Yes. **Settings > Display > Screen Sleep Schedule** (**Enable Screen Schedule**) turns the screen off and on at the times of your schedule rules, optionally letting a touch wake it during a sleep period. To show different URLs at set times, use **Settings > General > URL Planner**.

**Q: Does FreeKiosk collect data?**
- **A:** **No!** FreeKiosk is 100% offline. No analytics, no tracking, no data collection. Your privacy is respected.

**Q: Can I use FreeKiosk offline?**
- **A:** Yes! Once configured, FreeKiosk works offline (your URL must be accessible offline too).

## Comparison

**Q: FreeKiosk vs Fully Kiosk Browser?**
| Feature | FreeKiosk | Fully Kiosk |
|---------|-----------|-------------|
| **Price** | Free | 8.90 € (or 10.99 US$) + tax per device, one-time ([Fully PLUS licence](https://www.fully-kiosk.com/docs/en/legal/fully-plus-license)) |
| **Open-source** | Yes (MIT) | No |
| **Device Owner** | Yes | Yes |
| **Basic kiosk** | Yes | Yes |
| **Advanced features** | Roadmap | Yes |
| **Support** | Community | Commercial |

**Q: Why is Fully Kiosk more expensive?**
- **A:** Fully Kiosk is a mature commercial product with many advanced features. FreeKiosk is new and community-driven. We're catching up!

**Q: Will FreeKiosk always be free?**
- **A:** Yes! The app will always be 100% free and open-source. We may offer optional paid cloud services (FreeKiosk Cloud) in the future, but the core app stays free forever.

## Development

**Q: Can I contribute?**
- **A:** Absolutely! See [Contributing Guide](../CONTRIBUTING.md).

**Q: Is FreeKiosk really open-source?**
- **A:** Yes! MIT licensed. View source on [GitHub](https://github.com/rushb-fr/freekiosk).

**Q: Who develops FreeKiosk?**
- **A:** FreeKiosk is developed by [Rushb](https://rushb.io), a French tech company passionate about open-source.

**Q: Can I self-host FreeKiosk?**
- **A:** The app is self-contained (no server needed). Future cloud features will offer self-hosting options.

## Roadmap

**Q: What happened to the v1.1 plans?**
- **A:** They have shipped:

| Feature | Where |
|---|---|
| **Multi-language** | 9 app languages in 2.1.0 (EN, FR, DE, ES, IT, NL, PT-BR, PL, ZH-Hans), Japanese since 2.1.1-beta.1 |
| **URL Rotation** | Settings > General > URL Rotation |
| **Motion Detection** | Wakes the screen from the screensaver on movement, also reported over [MQTT](MQTT.md#motion-detection) |
| **Auto-brightness** | Settings > Display > Auto-Brightness, follows the light sensor (also an MQTT switch) |

**Q: What about v2.0?**
| Feature | Description |
|---|---|
| **FreeKiosk Cloud** | MDM Dashboard |
| **Remote Config** | Centralized management |
| **Multi-device** | Fleet management |
| **Analytics** | Usage insights |

> See full [Roadmap and Changelog](roadmap-and-changelog.md).

## Support

**Q: Where can I get help?**
| Resource | Link |
|---|---|
| **Installation Guide** | [Installation](installation.md) |
| **GitHub Discussions** | [Discussions](https://github.com/rushb-fr/freekiosk/discussions) |
| **Report Bug** | [Issues](https://github.com/rushb-fr/freekiosk/issues) |
| **Email Support** | support@freekiosk.app |

**Q: How can I support FreeKiosk?**
| Action | How to |
|---|---|
| **Star on GitHub** | [Star Repository](https://github.com/rushb-fr/freekiosk) |
| **Spread the word** | Share with friends & colleagues |
| **Report bugs** | [Open Issue](https://github.com/rushb-fr/freekiosk/issues) |
| **Contribute code** | [Contributing Guide](../CONTRIBUTING.md) |
| **Buy us coffee** | [Ko-fi](https://ko-fi.com/rushb) (coming soon) |

**Didn't find your answer? Ask in [Discussions](https://github.com/rushb-fr/freekiosk/discussions)!**
