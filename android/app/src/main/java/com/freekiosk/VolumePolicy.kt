package com.freekiosk

object VolumePolicy {
  fun minimumRawVolume(maxVolume: Int, minimumPercent: Int): Int {
    if (maxVolume <= 0) return 0

    val percent = minimumPercent.coerceIn(0, 100)
    return (maxVolume * percent + 99) / 100
  }
}
