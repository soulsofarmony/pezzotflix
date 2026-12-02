package dev.pezzotflix.tv.player.failures

import androidx.media3.common.C
import androidx.media3.common.PlaybackException

/** What the controller does about a player failure (doc 04 §8, doc 05 §8.10). */
sealed interface FailureAction {
    /** reportPlaybackFailure with this dimension: the server re-plans with the minimum change. */
    data class Replan(val suspect: String, val error: String) : FailureAction

    /** The stream answered 401/403/404/410: ask the control plane why once, then start again or show the reason. */
    data class Restart(val error: String) : FailureAction

    /** No answer after the player's own retries: "Connessione persa". */
    data class Network(val error: String) : FailureAction
}

/**
 * A Media3 PlaybackException reduced to what the classification needs (the engine extracts it): the error code and its
 * name, the track type of the failing renderer's format (C.TRACK_TYPE_*), the HTTP status and URI of a failed load, and
 * the stall when the error is Media3's own stuck-player detection (StuckPlayerException).
 */
data class PlayerError(
    val code: Int,
    val codeName: String,
    val rendererTrackType: Int? = null,
    val httpStatus: Int? = null,
    val uri: String? = null,
    val stall: StallKind? = null,
)

/**
 * Media3 loads only the stream (progressive file, HLS playlists and segments). Subtitles served apart never go
 * through it: the sidecar overlay reports their failures itself (SUBTITLE_LOAD_FAILED:<trackId>, suspect subtitle).
 */
object FailureClassifier {
    /** A subtitle served apart that will not load: re-plan from the subtitle, as the web client reports it. */
    fun subtitleLoadFailed(trackId: String): FailureAction = FailureAction.Replan("subtitle", "SUBTITLE_LOAD_FAILED:$trackId")

    /**
     * A stall the player cannot leave (StallWatchdog, or Media3's stuck-player detection).
     * - A full buffer waiting for a missing track is the file's interleaving, so the suspect is the container: Direct
     *   Play moves to Direct Stream, where the server remuxes the file.
     * - A stall with no progress names no dimension: the server's record of the stream decides, else a heavier mode.
     */
    fun stalled(kind: StallKind): FailureAction = when (kind) {
        StallKind.BUFFER_FULL -> FailureAction.Replan("container", STALLED_BUFFER_FULL)
        StallKind.NO_PROGRESS -> FailureAction.Replan("unknown", STALLED_NO_PROGRESS)
    }

    const val STALLED_BUFFER_FULL = "PLAYBACK_STALLED_BUFFER_FULL"
    const val STALLED_NO_PROGRESS = "PLAYBACK_STALLED_NO_PROGRESS"

    fun classify(e: PlayerError): FailureAction {
        e.stall?.let { return stalled(it) }
        e.httpStatus?.let { status ->
            return when (status) {
                401, 403, 404, 410 -> FailureAction.Restart("HTTP_$status")
                // 503 is retried by the load policy (Retry-After); still failing after that, like any other 5xx.
                else -> FailureAction.Replan("unknown", "STREAM_FAILED")
            }
        }
        return when (e.code) {
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT -> FailureAction.Network(e.codeName)
            PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED, PlaybackException.ERROR_CODE_DECODING_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES, PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            -> FailureAction.Replan(suspectOf(e.rendererTrackType), e.codeName)
            PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED, PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED,
            PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_INIT_FAILED, PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_WRITE_FAILED,
            -> FailureAction.Replan("audio", e.codeName)
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED, PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED -> FailureAction.Replan("container", e.codeName)
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED, PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED -> FailureAction.Replan("unknown", e.codeName)
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS -> FailureAction.Replan("unknown", "STREAM_FAILED")
            else -> FailureAction.Replan(suspectOf(e.rendererTrackType), e.codeName)
        }
    }

    private fun suspectOf(trackType: Int?): String = when (trackType) {
        C.TRACK_TYPE_VIDEO -> "video"
        C.TRACK_TYPE_AUDIO -> "audio"
        C.TRACK_TYPE_TEXT -> "subtitle"
        else -> "unknown"
    }
}

/**
 * Retry delays of the load error policy (doc 05 §8.10), pure: null means fatal at once.
 * - 503: after Retry-After, else 2 s, for about a minute (STREAM_PREPARING of a segment);
 * - any other HTTP status: fatal at once (the controller re-plans or restarts);
 * - no answer: backoff 1, 2, 4, 8, 8, 8 s, then fatal ("Connessione persa").
 */
object LoadRetry {
    const val PREPARING_LIMIT_MS = 60_000L
    const val DEFAULT_RETRY_AFTER_MS = 2_000L
    private const val NETWORK_ATTEMPTS = 6

    fun delayMs(httpStatus: Int?, isNetwork: Boolean, errorCount: Int, retryAfterMs: Long?): Long? = when {
        httpStatus == 503 -> {
            val step = (retryAfterMs ?: DEFAULT_RETRY_AFTER_MS).coerceIn(500, 10_000)
            if (step * (errorCount - 1) < PREPARING_LIMIT_MS) step else null
        }
        httpStatus != null -> null
        isNetwork && errorCount <= NETWORK_ATTEMPTS -> 1_000L shl minOf(errorCount - 1, 3)
        else -> null
    }
}
