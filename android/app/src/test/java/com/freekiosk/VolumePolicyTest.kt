package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Test

class VolumePolicyTest {

  @Test
  fun `calculates minimum volume percentage`() {
    assertEquals(3, VolumePolicy.minimumRawVolume(15, 20))
    assertEquals(5, VolumePolicy.minimumRawVolume(15, 30))
    assertEquals(15, VolumePolicy.minimumRawVolume(15, 100))
  }

  @Test
  fun `zero percent allows zero volume`() {
    assertEquals(0, VolumePolicy.minimumRawVolume(15, 0))
  }

  @Test
  fun `rounds fractional volume upward`() {
    assertEquals(1, VolumePolicy.minimumRawVolume(15, 1))
  }

  @Test
  fun `clamps percentages to valid range`() {
    assertEquals(0, VolumePolicy.minimumRawVolume(15, -10))
    assertEquals(15, VolumePolicy.minimumRawVolume(15, 120))
  }

  @Test
  fun `handles invalid maximum volume`() {
    assertEquals(0, VolumePolicy.minimumRawVolume(0, 20))
    assertEquals(0, VolumePolicy.minimumRawVolume(-1, 20))
  }
}
