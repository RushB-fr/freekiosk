# Installation Guide

**Complete setup from basic mode to full Device Owner lockdown**

[Docs Home](README.md) • [Features](features-and-modes.md) • [ADB Config](adb-configuration.md)


> [!TIP]
> For production deployments or public-facing tablets, go directly to [Device Owner Mode](#device-owner-mode-advanced).

## Table of Contents

- [Basic Mode (No PC Required)](#basic-mode-no-pc-required)
- [Device Owner Mode (Advanced)](#device-owner-mode-advanced)
- [Set Up with a QR Code](#set-up-with-a-qr-code)
- [What's the Difference?](#whats-the-difference)
- [Troubleshooting](#troubleshooting)
- [Removing Device Owner](#removing-device-owner)
- [Uninstall](#uninstall)


## Basic Mode (No PC Required)

**Perfect for:** Testing, personal use, or when you don't have a PC available.

### Requirements

- Android tablet (version 8.0+)
- APK file from [Releases](https://github.com/rushb-fr/freekiosk/releases)
- PIN code (4-6 digits)

### Installation Steps

**1. Download APK**
- Visit [GitHub Releases](https://github.com/rushb-fr/freekiosk/releases)
- Download the latest `FreeKiosk-vX.X.X.apk`
- Transfer to tablet (USB, email, or direct download)

**2. Install**
- Open the APK file on your tablet
- Allow "Install from unknown sources" if prompted
- Complete installation

**3. Follow the setup wizard**

Open FreeKiosk. On a device where nothing is configured yet, a short wizard starts (about a minute):

1. **The page to show**: type its address. `https://` is added when missing, and a local server such as `http://192.168.1.20:8123` works too.
2. **Your own PIN**: 4 to 6 digits, typed twice. It replaces the default code `1234`.
3. **Keep it running**: start FreeKiosk when the device restarts, and let Android ignore battery optimisation (not offered on Android TV).
4. **Lock the device**: **Lock this device** (Android asks you to confirm once) or **Not now**. On an Android TV without Device Owner there is nothing to choose: the wizard explains that a TV needs Device Owner mode to be locked.
5. **Your kiosk is ready**: how to get back to the settings (5 quick taps at the same spot, or Volume Up 5 times; on Android TV, Back 5 times), with a practice zone, then **Start the kiosk**.

Every screen works with an Android TV remote. Leaving half way saves nothing.

The wizard only appears when nothing is configured. A device configured over ADB, provisioned by QR code, enrolled in FreeKiosk Cloud, or updated from an earlier version goes straight to the kiosk. On the first screen, **Connect to FreeKiosk Cloud** asks for a PIN and opens the cloud settings, and **I know FreeKiosk: open all the settings** skips the wizard and keeps the earlier behaviour (default PIN `1234`, then all the settings).

**4. Start Kiosk Mode**
- Tap "Start the kiosk"
- Your tablet is now locked in basic kiosk mode!

> [!WARNING]
> Basic mode allows some system interactions (notifications, back button). For complete lockdown, use Device Owner mode below.


## Device Owner Mode (Advanced)

**Perfect for:** Production deployments, public displays, corporate kiosks, complete lockdown.

### Requirements

- Android tablet (version 8.0+)
- Computer (Windows, Mac, or Linux)
- USB cable
- ADB tool (Android Debug Bridge)

### Step 1: Install ADB

#### Windows

1. Download [SDK Platform Tools](https://dl.google.com/android/repository/platform-tools-latest-windows.zip) (~15 MB)
2. Extract to `C:\platform-tools\`
3. Open Command Prompt in that directory

#### Mac

**Option A: Homebrew** (recommended)
```bash
brew install android-platform-tools
```

**Option B: Manual**
1. Download [SDK Platform Tools](https://dl.google.com/android/repository/platform-tools-latest-darwin.zip)
2. Extract and add to PATH

#### Linux

**Ubuntu/Debian:**
```bash
sudo apt install adb
```

**Fedora:**
```bash
sudo dnf install android-tools
```
### Step 2: Prepare Tablet

#### 1. Remove All Accounts

Device Owner requires **no active user accounts**. A factory reset is **not required**.

**Remove these accounts:**
- Google accounts (Settings → Accounts → Google → Remove)
- Samsung accounts (Settings → Accounts → Samsung → Remove)
- Work/Microsoft 365 accounts
- SIM card (remove or disable SIM profile)

**Verify:** Settings → Accounts should show "No accounts"

> [!IMPORTANT]
> You can sign back in **after** Device Owner is activated.

> [!NOTE]
> **Fallback:** If the `dpm` command fails after removing accounts, perform a factory reset (Settings → System → Reset → Factory data reset). Do **not** add any account before activating Device Owner.

#### 2. Enable USB Debugging

1. **Enable Developer Mode:** Settings → About tablet → Tap "Build number" 7 times
2. **Enable USB Debugging:** Settings → System → Developer options → Enable "USB debugging"

#### 3. Install FreeKiosk

1. Transfer APK to tablet
2. Install the APK
3. **Do NOT open yet** - wait for Device Owner activation
### Step 3: Activate Device Owner

#### 1. Connect Tablet to PC

- Connect tablet to PC via USB cable
- On tablet, check "Always allow from this computer"
- Tap "Allow" on the USB debugging popup

#### 2. Verify Connection

**Windows:**
```bash
cd C:\platform-tools
adb devices
```

**Mac/Linux:**
```bash
adb devices
```

**Expected output:**
```
List of devices attached
ABC123XYZ    device
```

> [!NOTE]
> If you see "unauthorized", check the tablet screen for the authorization popup.

#### 3. Set Device Owner

Run this command:

```bash
adb shell dpm set-device-owner com.freekiosk/.DeviceAdminReceiver
```

**Expected output:**
```
Success: Device owner set to package com.freekiosk
Active admin set to component {com.freekiosk/com.freekiosk.DeviceAdminReceiver}
```

> [!TIP]
> **Success!** Your tablet is now in Device Owner mode.

#### 4. Reboot (Optional)

```bash
adb reboot
```

### Step 4: Configure and Launch

1. Open FreeKiosk from the app drawer
2. Configure URL/app and PIN in settings
3. Tap "Start Kiosk Mode"
4. Full lockdown is now active!

## Set Up with a QR Code

For one tablet or a whole fleet, you can skip the setup questions by scanning a setup QR code on the first launch.

1. Make the code on [freekiosk.app/setup-qr](https://freekiosk.app/setup-qr/). It is generated in your browser: nothing you type is sent to a server.
2. Install FreeKiosk and open it for the first time.
3. On the welcome screen, tap the **scan icon** at the top right, then **Open the camera** (tablets and phones with a camera; not offered on Android TV).
4. Read the summary of what the code sets, then tap **Use this setup**.
5. If the code has no PIN, choose one on the device.

The same scanner also reads the enrollment QR code of FreeKiosk Cloud (shown in the dashboard when you add a device): the device then opens Settings > Advanced > Cloud with the token filled in and asks to enroll.

The scan is offered at the first launch only: a device that is already set up keeps its settings.

A code holds a small JSON object. Only `freekiosk` (the format version, `1`) and `url` are required; everything else is optional, and what is missing is asked by the setup screens as usual:

| Field | Value | Effect |
|-------|-------|--------|
| `freekiosk` | `1` | Format version (required) |
| `url` | `https://example.com` | Page to show (required, http or https) |
| `kiosk` | `true` / `false` | Lock the device at the end of the setup |
| `autoLaunch` | `true` / `false` | Start FreeKiosk when the device boots |
| `orientation` | `auto`, `portrait`, `landscape`, `reverse_portrait`, `reverse_landscape` | Screen orientation |
| `brightness` | `0` to `100` | Default brightness, in percent |
| `statusBar` | `true` / `false` | Show the status bar |
| `pin` | 4 to 6 digits | PIN that protects the settings |
| `apiKey` | 8 to 128 characters, no space | REST API key; the REST API is turned on with it |
| `expires` | ISO 8601 instant, e.g. `2026-12-31T22:59:59Z` | The code is refused after this instant |

Things to know:

- A code with a `pin` or an `apiKey` is a password on paper: anyone who photographs or copies it has them. Hand it only to the person who sets up the tablets, and if it leaks, change the PIN and make a new code.
- `expires` keeps an old printed code from setting up a tablet months later, using the clock of the tablet. The code is not signed, so it is not a lock: anyone who can edit a QR code can remove the date.
- Unknown fields are ignored, so a newer website never breaks an older app. A code made for a newer format version is refused with a message asking to update the app.
- The QR reader uses the ML Kit model bundled in the app (about 2.4 MB), so it works on tablets without Google services.

### Format version 2: more settings

A code with `"freekiosk":2` may also carry a `settings` object, named like the structured config the app sends to the cloud (groups `general`, `display`, `security`). The nine fields above stay at the top level; `settings` only holds the new ones. A version-1 reader refuses a version-2 code and asks to update the app, so a code is never half applied; the website writes version 1 unless a setting is used. Both versions are read.

```json
{"freekiosk":2,"url":"https://example.com","settings":{"general":{"autoReload":true,"inactivityReturn":{"enabled":true,"delay":120}},"security":{"pinMaxAttempts":5}}}
```

| Name in `settings` | Value | Effect |
|-------|-------|--------|
| `general.autoReload` | `true` / `false` | Reload the page after a loading error |
| `general.hideErrorUrl` | `true` / `false` | Leave the address out of the error screen |
| `general.alwaysLoadFromNetwork` | `true` / `false` | Never use cached files |
| `general.inactivityReturn.enabled` | `true` / `false` | Return to the start page after inactivity |
| `general.inactivityReturn.delay` | 5 to 3600 (seconds) | That delay |
| `display.pullToRefresh` | `true` / `false` | Drag down to reload the page |
| `display.disableOverscroll` | `true` / `false` | Remove the elastic stretch at the page edges |
| `display.zoom.level` | 50 to 200 | Page zoom |
| `display.zoom.mode` | `standard`, `fit` | How the zoom is applied |
| `display.zoom.disableUserZoom` | `true` / `false` | Block pinch and double-tap zoom |
| `security.returnTapCount` | 3 to 10 | Taps that open the settings |
| `security.returnTapTimeout` | 1000 to 5000 (ms) | Time window for those taps |
| `security.pinMaxAttempts` | 3 to 10 | Wrong PINs before lockout |

The ranges are the ones both the Android and the iOS app accept. A wrong type or a value out of range refuses the code and names the setting. A setting this app does not apply (for example the iOS-only `security.acceptAllCertificates`) is listed in the summary as not used.


## What's the Difference?

| Feature | Basic Mode | Device Owner Mode |
|---------|:----------:|:-----------------:|
| **Kiosk Lockdown** | Partial | Complete |
| **System Notifications** | Visible | Blocked |
| **Status Bar** | May appear | Hidden |
| **Navigation Buttons** | Accessible | Disabled |
| **Home Button** | May work | Disabled |
| **Recent Apps** | Accessible | Disabled |
| **Samsung Popups** | Can appear | Blocked |
| **Exit Without PIN** | Possible | Impossible |
| **Auto-start on Boot** | Yes | Yes |
| **Recommended For** | Testing, personal | Production, public |


## Troubleshooting

### "adb: command not found" (Windows)

**Cause:** Not in the platform-tools directory

**Solution:**
```bash
cd C:\platform-tools
adb devices
```

### "Not allowed to set the device owner"

**Causes & Solutions:**

| Cause | Solution |
|-------|----------|
| User accounts exist | Remove ALL accounts (Google, Samsung, Microsoft) |
| Hidden SIM account | Remove SIM card or disable SIM profile |
| Device-specific accounts | Factory reset and try again (no accounts added) |

### Device Owner set on some tablets, not on others

When one script sets up many tablets, `dpm set-device-owner` can fail on a few of them (an account left on the tablet, for example) while the script carries on to the next one. Check every connected tablet:

```bash
# Linux, macOS, Git Bash on Windows
for s in $(adb devices | awk 'NR > 1 && $2 == "device" { print $1 }'); do
  if adb -s "$s" shell dpm list-owners | grep -q "com.freekiosk/.DeviceAdminReceiver,DeviceOwner"; then
    echo "$s  Device Owner OK"
  else
    echo "$s  NO DEVICE OWNER"
  fi
done
```

```powershell
# Windows PowerShell
$devices = adb devices | Select-Object -Skip 1 | Where-Object { $_ -match "\tdevice$" } | ForEach-Object { ($_ -split "\t")[0] }
foreach ($s in $devices) {
  $owners = adb -s $s shell dpm list-owners | Out-String
  if ($owners -match "com\.freekiosk/\.DeviceAdminReceiver,DeviceOwner") { "$s  Device Owner OK" } else { "$s  NO DEVICE OWNER" }
}
```

`dpm list-owners` answers `1 owner:` then `User  0: admin=com.freekiosk/.DeviceAdminReceiver,DeviceOwner,Affiliated` on a tablet with Device Owner, and `no owners` on one without (checked on Android 15 emulators, FreeKiosk 2.1.1-beta.1).

On a tablet that failed: remove its accounts (see the table above), run `adb -s <serial> shell dpm set-device-owner com.freekiosk/.DeviceAdminReceiver` again, check again, then restart the tablet so that FreeKiosk starts with Device Owner.

Right after the very first boot, the command once failed on an emulator with the accounts message although no account had been added; run a few seconds later, it worked.

The whole story, with a check to put in your install script: [freekiosk.app/device-owner-check](https://freekiosk.app/device-owner-check/).

### "No devices/emulators found"

**Causes & Solutions:**

| Cause | Solution |
|-------|----------|
| USB not connected | Check USB cable connection |
| USB debugging disabled | Enable in Developer Options |
| Driver issues (Windows) | Install [USB drivers](https://developer.android.com/studio/run/oem-usb) |
| Popup not accepted | Check tablet for "Allow USB debugging" popup |

### Tablet Not Recognized (Windows)

Install manufacturer USB drivers:

- **Samsung:** [Samsung USB Driver](https://developer.samsung.com/android-usb-driver)
- **Other brands:** Search "[Brand] USB driver for Windows"

### "Error: Not enough permissions" (Linux)

**Quick fix:**
```bash
sudo adb kill-server
sudo adb start-server
adb devices
```

**Permanent fix:**
```bash
sudo nano /etc/udev/rules.d/51-android.rules
```
Add: `SUBSYSTEM=="usb", ATTR{idVendor}=="[vendor_id]", MODE="0666", GROUP="plugdev"`
```bash
sudo udevadm control --reload-rules
```

### Device Owner Set But Kiosk Doesn't Lock Completely

1. Reboot the tablet
2. Exit and restart kiosk mode
3. Verify Device Owner is active


## Removing Device Owner

### Option 1: Via FreeKiosk App

1. Tap 5 times on secret button (bottom-right)
2. Enter your PIN code
3. Tap "⚠️ Remove Device Owner" button
4. Confirm the action
5. Device Owner removed and settings reset

> [!WARNING]
> "Exit Kiosk Mode" only closes the app but keeps Device Owner active. Use "Remove Device Owner" to completely disable it.

### Option 2: Via ADB (does not work on a release build)

```bash
adb shell dpm remove-active-admin com.freekiosk/.DeviceAdminReceiver
```

Android only accepts this command for an app built `android:testOnly="true"`. On the released FreeKiosk it fails with `SecurityException: Attempt to remove non-test admin` (checked on an Android 15 emulator, FreeKiosk 2.0.0). Use Option 1. If you forgot the PIN, the only way left is a factory reset.


## Uninstall

### If Device Owner is Active

1. Remove Device Owner (see above)
2. Uninstall app normally

### Standard Uninstall

Settings → Apps → FreeKiosk → Uninstall


## Quick FAQ

**Do I need to root my tablet?**
No! FreeKiosk uses Android's official Device Owner API.

**Can I use FreeKiosk without Device Owner?**
Yes! Basic mode works, but lockdown is not complete.

**Does Device Owner void my warranty?**
No. It's an official Android feature with no system modifications.

**Can I have multiple Device Owner apps?**
No. Android allows only ONE Device Owner per device.

**Can I use my tablet normally after removing Device Owner?**
Yes! Just remove Device Owner and uninstall.

**Does it work on Fire tablets (Amazon)?**
Should work, but not officially tested.


## Need Help?

- **FAQ:** [Complete FAQ](faq.md)
- **Community:** [GitHub Discussions](https://github.com/rushb-fr/freekiosk/discussions)
- **Bug Reports:** [GitHub Issues](https://github.com/rushb-fr/freekiosk/issues)
- **Email:** support@freekiosk.app
