package com.freekiosk.mqtt

import com.freekiosk.api.HttpServerModule
import org.junit.Assert.assertEquals
import org.junit.Test

class MqttNativeCommandsTest {

    @Test
    fun everyRoutedCommandIsHandledNatively() {
        // executeNative() refuses anything else, and the command would be lost again
        val missing = MqttModule.REST_HANDLED - HttpServerModule.NATIVELY_COMPLETE
        assertEquals(emptySet<String>(), missing)
    }
}
