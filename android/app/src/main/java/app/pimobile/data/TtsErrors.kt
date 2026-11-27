package app.pimobile.data

import java.io.IOException

/**
 * A speech server that answered, but not with audio. The message carries the status only:
 * the server's own error body can hold the configured address or the words being read aloud,
 * and neither belongs in a snackbar or in logcat. The web route keeps the same rule
 * (`app/api/tts/route.ts`: "the upstream's own error body is never echoed").
 */
sealed class TtsServerFailure(message: String) : IOException(message) {

    /** The server refused the request — a 4xx such as a format it does not serve, or a 5xx. */
    class Answered(val status: Int) : TtsServerFailure("TTS server answered HTTP $status.")

    /** The server answered 2xx with no body: there is nothing to hand to the player. */
    class EmptyBody(val status: Int) : TtsServerFailure("TTS server answered HTTP $status with no audio.")
}

/**
 * What the chat's snackbar says when a Listen reading fails. Split from the
 * [androidx.media3.common.PlaybackException] it describes so the mapping runs as a JVM test.
 */
object TtsErrors {

    /** The codes Media3 reports when the stream never started at all. */
    private val networkCodes = setOf(
        "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED",
        "ERROR_CODE_IO_NETWORK_CONNECTION_LOST",
        "ERROR_CODE_IO_NETWORK_TIMEOUT",
    )

    /**
     * The message for a failure, keeping the cause's status when there is one. Media3 hands the
     * source's exception over as the cause and sometimes wraps it in another `IOException`, so the
     * whole chain is walked — reading `errorCodeName` alone would say
     * "TTS playback failed (ERROR_CODE_IO_UNSPECIFIED)" where the server actually answered 400.
     */
    fun messageFor(errorCodeName: String, cause: Throwable?): String {
        if (errorCodeName in networkCodes) return "TTS server unreachable."
        val failure = generateSequence(cause) { it.cause }
            .filterIsInstance<TtsServerFailure>()
            .firstOrNull()
        return failure?.message ?: "TTS playback failed ($errorCodeName)."
    }
}
