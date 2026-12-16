package com.freekiosk

/**
 * Decides when a proximity reading is a real approach (far -> near), for the screensaver's
 * Wake on proximity.
 *
 * The proximity sensor is an on-change sensor: right after registerListener() Android
 * delivers its CURRENT state. Compared with a hard-coded "far", a sensor already reading
 * "near" looked like an approach and woke the screensaver about 40 ms after it started
 * (RushB-fr/freekiosk#489; some sensors stay latched on "near" after a hand has passed).
 * So the first reading that arrives shortly after start() is taken as the starting state,
 * not as a change. A first reading that comes later is a real change (a sensor that sends
 * nothing on registration) and is judged as usual, so its first approach is not lost.
 */
class ProximityEdgeDetector(private val baselineWindowMs: Long = BASELINE_WINDOW_MS) {

    private var wasNear = false
    private var hasBaseline = false
    private var startedAtMs = 0L

    /** The listener was (re)registered at [nowMs]. */
    fun start(nowMs: Long) {
        wasNear = false
        hasBaseline = false
        startedAtMs = nowMs
    }

    /** A reading at [nowMs]; true when it is a far -> near transition. */
    fun onReading(near: Boolean, nowMs: Long): Boolean {
        if (!hasBaseline) {
            hasBaseline = true
            if (nowMs - startedAtMs <= baselineWindowMs) {
                wasNear = near
                return false
            }
        }
        val approach = near && !wasNear
        wasNear = near
        return approach
    }

    companion object {
        // The state delivered on registration came 40 ms after it in the report of #489.
        const val BASELINE_WINDOW_MS = 1000L
    }
}
