package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Test

class MotionDetectionSampleSizeTest {
    @Test
    fun keepsALongSideOf320OrMore() {
        assertEquals(4, MotionDetectionModule.sampleSizeFor(4000))
        assertEquals(4, MotionDetectionModule.sampleSizeFor(1280)) // Camera2 fallback
        assertEquals(2, MotionDetectionModule.sampleSizeFor(1024))
        assertEquals(2, MotionDetectionModule.sampleSizeFor(640))
        assertEquals(1, MotionDetectionModule.sampleSizeFor(320))
    }
}
