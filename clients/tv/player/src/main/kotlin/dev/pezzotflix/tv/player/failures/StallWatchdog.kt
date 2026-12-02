package dev.pezzotflix.tv.player.failures

/** A stall the player would never leave on its own; each becomes a failure report (doc 04 §8). */
enum class StallKind {
    /**
     * Buffering while it should play, and Media3 is not loading: the buffer reached its byte cap with one track while
     * another is still missing (an MKV whose audio is stored far after the video of the same time). Media3 waits forever.
     */
    BUFFER_FULL,

    /** Buffering while it should play, and neither the position nor the buffered position moves. */
    NO_PROGRESS,
}

/** The player as the watchdog reads it. [wantsToPlay]: playWhenReady and no playback suppression. */
data class StallSample(
    val buffering: Boolean,
    val wantsToPlay: Boolean,
    val loading: Boolean,
    val positionMs: Long,
    val bufferedMs: Long,
)

/**
 * Pure stall detector, fed by the engine on every player event and on a periodic tick, with its own clock.
 * - It looks only at a stall that wants to play: paused, ready or ended resets it, so does [reset] (a load, a seek).
 * - [BUFFER_FULL]: not loading for [bufferFullMs] in a row. Slow Wi-Fi buffering keeps loading, and so do the load
 *   policy's retries (a 503 "in preparazione", the network backoff): the Loader holds the task while it waits.
 * - [NO_PROGRESS]: position and buffered position both still for [noProgressMs]; longer than the load policy's
 *   windows, so a failing load reports its own error first.
 * - One report per stall: after it, nothing until the player leaves buffering or is reset.
 */
class StallWatchdog(
    private val bufferFullMs: Long = BUFFER_FULL_MS,
    private val noProgressMs: Long = NO_PROGRESS_MS,
) {
    private var notLoadingSince = NONE
    private var progressAt = NONE
    private var lastPositionMs = NONE
    private var lastBufferedMs = NONE
    private var stallSince = NONE
    private var reported = false

    fun reset() {
        notLoadingSince = NONE
        progressAt = NONE
        lastPositionMs = NONE
        lastBufferedMs = NONE
        stallSince = NONE
        reported = false
    }

    /** The stall to report now, at most once per stall. */
    fun update(nowMs: Long, s: StallSample): StallKind? {
        if (!s.buffering || !s.wantsToPlay) {
            reset()
            return null
        }
        if (stallSince == NONE) stallSince = nowMs
        if (reported) return null
        notLoadingSince = when {
            s.loading -> NONE
            notLoadingSince == NONE -> nowMs
            else -> notLoadingSince
        }
        if (progressAt == NONE || s.positionMs != lastPositionMs || s.bufferedMs != lastBufferedMs) {
            progressAt = nowMs
            lastPositionMs = s.positionMs
            lastBufferedMs = s.bufferedMs
        }
        val kind = when {
            notLoadingSince != NONE && nowMs - notLoadingSince >= bufferFullMs -> StallKind.BUFFER_FULL
            nowMs - progressAt >= noProgressMs -> StallKind.NO_PROGRESS
            else -> null
        }
        if (kind != null) reported = true
        return kind
    }

    /** How long the player has been buffering while it should play, for the log; 0 when it is not. */
    fun bufferingForMs(nowMs: Long): Long = if (stallSince == NONE) 0 else nowMs - stallSince

    companion object {
        /** Long enough for a load to start after a seek or a track change; a real deadlock never recovers. */
        const val BUFFER_FULL_MS = 10_000L

        /** The 60 s of 503 retries (LoadRetry) and the ~31 s network backoff end in their own error before this. */
        const val NO_PROGRESS_MS = LoadRetry.PREPARING_LIMIT_MS + 30_000L
        private const val NONE = Long.MIN_VALUE
    }
}
