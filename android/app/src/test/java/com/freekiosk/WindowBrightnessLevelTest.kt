package com.freekiosk

import android.os.Build
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WindowBrightnessLevelTest {

  /** What the platform does with the window's value up to Android 10 */
  private fun platformLevel(value: Float) = (value * 255).toInt()

  @Test
  fun `the darkest levels stay above zero up to Android 10`() {
    for (sdk in listOf(Build.VERSION_CODES.N, Build.VERSION_CODES.P, Build.VERSION_CODES.Q)) {
      for (level in listOf(0f, 0.001f, 0.0039f)) {
        assertEquals("level $level on API $sdk", 1, platformLevel(BrightnessPrefs.windowLevel(level, sdk)))
      }
    }
  }

  @Test
  fun `Android 11 and later get the level as it is`() {
    assertEquals(0f, BrightnessPrefs.windowLevel(0f, Build.VERSION_CODES.R), 0f)
    assertEquals(0.001f, BrightnessPrefs.windowLevel(0.001f, Build.VERSION_CODES.R), 0f)
  }

  @Test
  fun `other levels do not change`() {
    for (sdk in listOf(Build.VERSION_CODES.P, Build.VERSION_CODES.R)) {
      assertEquals(0.5f, BrightnessPrefs.windowLevel(0.5f, sdk), 0f)
      assertEquals(1f, BrightnessPrefs.windowLevel(1f, sdk), 0f)
    }
  }

  @Test
  fun `out of range levels are clamped`() {
    assertEquals(1f, BrightnessPrefs.windowLevel(2f, Build.VERSION_CODES.P), 0f)
    assertTrue(BrightnessPrefs.windowLevel(-1f, Build.VERSION_CODES.R) == 0f)
  }
}
