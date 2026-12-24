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

  @Test
  fun `locked policy blocks mute`() {
    assertEquals(true, VolumePolicy.shouldBlockMute("locked", 0))
  }

  @Test
  fun `minimum policy blocks mute above zero percent`() {
    assertEquals(true, VolumePolicy.shouldBlockMute("minimum", 1))
    assertEquals(true, VolumePolicy.shouldBlockMute("minimum", 20))
  }

  @Test
  fun `minimum policy allows mute at zero percent`() {
    assertEquals(false, VolumePolicy.shouldBlockMute("minimum", 0))
  }

  @Test
  fun `normal policy allows mute`() {
    assertEquals(false, VolumePolicy.shouldBlockMute("normal", 20))
  }
}
