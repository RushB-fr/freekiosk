package com.freekiosk

import org.junit.Assert.assertEquals
import org.junit.Test

class ProvisioningConfigTest {

    private val known = setOf("pin", "url", "mqtt_broker_url", "mqtt_port", "mqtt_enabled", "cloud_url")

    @Test
    fun keepsConfigKeysAsStrings() {
        val got = ProvisioningConfig.select(
            mapOf("pin" to "1234", "url" to "https://example.com", "mqtt_port" to 1883, "mqtt_enabled" to true),
            known::contains,
        )
        assertEquals(
            mapOf("pin" to "1234", "url" to "https://example.com", "mqtt_port" to "1883", "mqtt_enabled" to "true"),
            got,
        )
    }

    @Test
    fun leavesEnrollmentAndUnknownKeysAlone() {
        val got = ProvisioningConfig.select(
            mapOf("enroll_token" to "t", "cloud_url" to "https://c", "org_id" to "o", "nope" to "x", "pin" to "1"),
            known::contains,
        )
        assertEquals(mapOf("pin" to "1"), got)
    }

    @Test
    fun dropsNestedAndNullValues() {
        val got = ProvisioningConfig.select(
            mapOf("url" to null, "mqtt_broker_url" to listOf("a"), "pin" to "1"),
            known::contains,
        )
        assertEquals(mapOf("pin" to "1"), got)
    }
}
