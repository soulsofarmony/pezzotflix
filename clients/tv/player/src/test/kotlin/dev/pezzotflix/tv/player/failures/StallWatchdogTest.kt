package dev.pezzotflix.tv.player.failures

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The stall watchdog's rules, on its own clock. */
class StallWatchdogTest {
    private val full = StallWatchdog.BUFFER_FULL_MS
    private val still = StallWatchdog.NO_PROGRESS_MS

    private fun s(
        buffering: Boolean = true,
        wantsToPlay: Boolean = true,
        loading: Boolean = false,
        positionMs: Long = 600_000,
        bufferedMs: Long = 600_400,
    ) = StallSample(buffering, wantsToPlay, loading, positionMs, bufferedMs)

    /** Feeds samples at the given times; returns the first report and when it came. */
    private fun run(w: StallWatchdog, vararg steps: Pair<Long, StallSample>): Pair<Long, StallKind>? {
        for ((t, sample) in steps) w.update(t, sample)?.let { return t to it }
        return null
    }

    /** One sample per second from [from] to [to], each made by [at]. */
    private fun seconds(from: Long, to: Long, at: (Long) -> StallSample): Array<Pair<Long, StallSample>> =
        (from..to step 1_000).map { it to at(it) }.toTypedArray()

    @Test
    fun rules() {
        data class Case(val name: String, val steps: Array<Pair<Long, StallSample>>, val expected: Pair<Long, StallKind>?)
        val cases = listOf(
            // The 2026-12-02 deadlock: buffer full of video, audio 146 s further in the file, Media3 stops loading.
            Case("buffering and not loading → BUFFER_FULL at the threshold", seconds(0, 30_000) { s() }, full to StallKind.BUFFER_FULL),
            Case(
                "slow Wi-Fi: loading, buffer growing → nothing",
                seconds(0, 200_000) { s(loading = true, bufferedMs = 600_400 + it / 10) },
                null,
            ),
            Case(
                "a load retry waits with loading true and nothing arriving → only NO_PROGRESS, after the load policy's window",
                seconds(0, 200_000) { s(loading = true) },
                still to StallKind.NO_PROGRESS,
            ),
            Case("paused while buffering → nothing", seconds(0, 200_000) { s(wantsToPlay = false) }, null),
            Case("ready, not loading (buffer full while playing) → nothing", seconds(0, 200_000) { s(buffering = false) }, null),
            Case(
                "not loading only between loads → nothing",
                seconds(0, 200_000) { s(loading = (it / 1_000) % 5 != 0L, bufferedMs = 600_400 + it / 10) },
                null,
            ),
            Case(
                "loading resumes before the threshold, stops again → counted from the new stop",
                arrayOf(*seconds(0, 9_000) { s() }, 9_500L to s(loading = true, bufferedMs = 601_000), *seconds(10_000, 30_000) { s(bufferedMs = 601_000) }),
                10_000 + full to StallKind.BUFFER_FULL,
            ),
            Case(
                "leaving buffering resets the count",
                arrayOf(*seconds(0, 9_000) { s() }, 9_500L to s(buffering = false), *seconds(10_000, 30_000) { s() }),
                10_000 + full to StallKind.BUFFER_FULL,
            ),
            Case(
                "a pause resets the count",
                arrayOf(*seconds(0, 9_000) { s() }, 9_500L to s(wantsToPlay = false), *seconds(15_000, 40_000) { s() }),
                15_000 + full to StallKind.BUFFER_FULL,
            ),
        )
        for (c in cases) assertEquals(c.name, c.expected, run(StallWatchdog(), *c.steps))
    }

    @Test
    fun oneReportPerStall() {
        val w = StallWatchdog()
        val reports = seconds(0, 300_000) { s() }.mapNotNull { (t, sample) -> w.update(t, sample) }
        assertEquals(listOf(StallKind.BUFFER_FULL), reports)
        // Leaving buffering ends the stall; the next one is reported again.
        assertNull(w.update(301_000, s(buffering = false)))
        assertEquals(302_000 + full to StallKind.BUFFER_FULL, run(w, *seconds(302_000, 400_000) { s() }))
    }

    @Test
    fun aSeekResetsTheCount() {
        val w = StallWatchdog()
        assertNull(run(w, *seconds(0, 9_000) { s() }))
        w.reset() // the engine's seekTo
        // The seek loads, then the deadlock returns at the new position: counted from the seek.
        assertNull(run(w, *seconds(9_500, 12_000) { s(loading = true, positionMs = 1_200_000, bufferedMs = 1_200_000 + it) }))
        val found = run(w, *seconds(13_000, 40_000) { s(positionMs = 1_200_000, bufferedMs = 1_212_000) })
        assertEquals(13_000 + full to StallKind.BUFFER_FULL, found)
    }

    @Test
    fun bufferingForTheLog() {
        val w = StallWatchdog()
        assertEquals(0L, w.bufferingForMs(5_000))
        run(w, *seconds(5_000, 15_000) { s() })
        assertEquals(10_000L, w.bufferingForMs(15_000))
        w.update(16_000, s(buffering = false))
        assertEquals(0L, w.bufferingForMs(16_000))
    }

    @Test
    fun thresholds() {
        assertEquals(10_000L, StallWatchdog.BUFFER_FULL_MS)
        // Past the 60 s of 503 retries, so a segment "in preparazione" ends in its own error first.
        assertEquals(90_000L, StallWatchdog.NO_PROGRESS_MS)
    }
}
