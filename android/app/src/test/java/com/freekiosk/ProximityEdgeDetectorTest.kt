package com.freekiosk

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProximityEdgeDetectorTest {
  private val detector = ProximityEdgeDetector(1000L)

  @Test
  fun `a sensor latched on near at start does not wake (#489)`() {
    detector.start(0L)
    assertFalse(detector.onReading(near = true, nowMs = 40L))
  }

  @Test
  fun `after a near start, a real approach needs far then near`() {
    detector.start(0L)
    detector.onReading(near = true, nowMs = 40L)
    assertFalse(detector.onReading(near = true, nowMs = 5_000L))
    assertFalse(detector.onReading(near = false, nowMs = 6_000L))
    assertTrue(detector.onReading(near = true, nowMs = 7_000L))
  }

  @Test
  fun `a far start then an approach wakes`() {
    detector.start(0L)
    assertFalse(detector.onReading(near = false, nowMs = 40L))
    assertTrue(detector.onReading(near = true, nowMs = 3_000L))
  }

  @Test
  fun `holding a hand in front fires once`() {
    detector.start(0L)
    detector.onReading(near = false, nowMs = 40L)
    assertTrue(detector.onReading(near = true, nowMs = 3_000L))
    assertFalse(detector.onReading(near = true, nowMs = 3_200L))
  }

  @Test
  fun `a sensor silent on registration keeps its first approach`() {
    detector.start(0L)
    assertTrue(detector.onReading(near = true, nowMs = 20_000L))
  }

  @Test
  fun `each start takes a new starting state`() {
    detector.start(0L)
    detector.onReading(near = false, nowMs = 40L)
    detector.start(60_000L)
    assertFalse(detector.onReading(near = true, nowMs = 60_040L))
  }
}
