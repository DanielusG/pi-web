package app.pimobile.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.io.IOException

class TtsErrorsTest {

    // --- What the snackbar says when a Listen reading fails ---

    @Test
    fun `a stream that never started says the server was unreachable`() {
        for (code in listOf(
            "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED",
            "ERROR_CODE_IO_NETWORK_CONNECTION_LOST",
            "ERROR_CODE_IO_NETWORK_TIMEOUT",
        )) {
            assertEquals("TTS server unreachable.", TtsErrors.messageFor(code, null))
        }
    }

    @Test
    fun `a refused request says which status the speech server answered`() {
        // A server that does not serve the format asked for answers 400, and the status is the
        // whole of what an operator can act on.
        assertEquals(
            "TTS server answered HTTP 400.",
            TtsErrors.messageFor("ERROR_CODE_IO_UNSPECIFIED", TtsServerFailure.Answered(400)),
        )
    }

    @Test
    fun `the status is still said when Media3 wraps our failure in another exception`() {
        val wrapped = IOException(
            "Failed to read from the stream",
            IOException("Opening failed", TtsServerFailure.Answered(413)),
        )
        assertEquals(
            "TTS server answered HTTP 413.",
            TtsErrors.messageFor("ERROR_CODE_IO_BAD_HTTP_STATUS", wrapped),
        )
    }

    @Test
    fun `a successful answer with no body says there was no audio`() {
        assertEquals(
            "TTS server answered HTTP 200 with no audio.",
            TtsErrors.messageFor("ERROR_CODE_IO_UNSPECIFIED", TtsServerFailure.EmptyBody(200)),
        )
    }

    @Test
    fun `a failure with no server answer behind it keeps the media3 code`() {
        assertEquals(
            "TTS playback failed (ERROR_CODE_DECODING_FAILED).",
            TtsErrors.messageFor("ERROR_CODE_DECODING_FAILED", IOException("the decoder said no")),
        )
        assertEquals("TTS playback failed (ERROR_CODE_IO_UNSPECIFIED).", TtsErrors.messageFor("ERROR_CODE_IO_UNSPECIFIED", null))
    }

    @Test
    fun `nothing the speech server wrote comes back to the person`() {
        // An upstream error body can name the configured address and the text it was given; both
        // stay out of the snackbar and out of logcat, where the exception's own message lands.
        val serverBody = "speech.internal:8880 rejected the words being read aloud"
        val answered = TtsServerFailure.Answered(400)
        val empty = TtsServerFailure.EmptyBody(200)
        assertFalse(answered.message!!.contains(serverBody))
        assertFalse(empty.message!!.contains(serverBody))
        assertFalse(TtsErrors.messageFor("ERROR_CODE_IO_UNSPECIFIED", answered).contains(serverBody))
        assertFalse(TtsErrors.messageFor("ERROR_CODE_IO_UNSPECIFIED", empty).contains(serverBody))
    }
}
