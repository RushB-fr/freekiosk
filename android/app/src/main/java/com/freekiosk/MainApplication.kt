package com.freekiosk

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.freekiosk.api.HttpServerPackage
import com.freekiosk.mqtt.MqttPackage
import com.freekiosk.printing.SilentPrintPackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here
          add(KioskPackage())
          add(CertificatePackage())
          add(MotionDetectionPackage())
          add(AppLauncherPackage())
          add(OverlayPermissionPackage())
          add(LauncherPackage())
          add(OverlayServicePackage())
          add(SystemInfoPackage())
          add(UpdatePackage())
          add(ManagedAppInstallerPackage())
          add(SoundPlayerPackage())
          add(HttpServerPackage())
          add(MqttPackage())
          add(BlockingOverlayPackage())
          add(AutoBrightnessPackage())
          add(PrintPackage())
          add(SilentPrintPackage())
          add(AccessibilityPackage())
          add(FilePickerPackage())
          add(MediaCachePackage())
          add(WifiControlPackage())
          add(BluetoothControlPackage())
          add(AudioControlPackage())
          add(FlashlightPackage())
          add(RotationControlPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // Before anything else, so a crash during React Native start-up is covered too.
    CrashGuard.install(this)
    loadReactNative(this)
  }
}
