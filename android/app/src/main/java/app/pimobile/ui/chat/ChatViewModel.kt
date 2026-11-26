package app.pimobile.ui.chat

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.pimobile.data.ApiException
import app.pimobile.data.AskForm
import app.pimobile.data.AskUserQuestion
import app.pimobile.data.AsrClient
import app.pimobile.data.AttachedFile
import app.pimobile.data.AttachedImage
import app.pimobile.data.AttachmentPrefix
import app.pimobile.data.AttachmentRef
import app.pimobile.data.Block
import app.pimobile.data.ChatItem
import app.pimobile.data.FileAttachments
import app.pimobile.data.ImageAttachments
import app.pimobile.data.ImagePayload
import app.pimobile.data.LoadedMessage
import app.pimobile.data.Messages
import app.pimobile.data.PendingQuestion
import app.pimobile.data.PiApi
import app.pimobile.data.SessionTree
import app.pimobile.data.SlashDisplay
import app.pimobile.data.SubagentInfo
import app.pimobile.data.SubagentRelation
import app.pimobile.data.Subagents
import app.pimobile.data.StreamingAssembler
import app.pimobile.data.ToolResult
import app.pimobile.data.TreeNode
import app.pimobile.data.arr
import app.pimobile.data.asObj
import app.pimobile.data.bool
import app.pimobile.data.double
import app.pimobile.data.int
import app.pimobile.data.long
import app.pimobile.data.obj
import app.pimobile.data.str
import app.pimobile.data.strings
import app.pimobile.data.type
import app.pimobile.notify.RunSnapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import java.io.File
import java.io.IOException
import java.util.Locale
import kotlin.math.roundToLong

enum class LinkState { Idle, Connecting, Live, Reconnecting }

data class ModelRef(val provider: String, val modelId: String) {
    val key: String get() = "$provider:$modelId"
}

data class ModelOption(
    val provider: String,
    val id: String,
    val name: String,
    /** Input modalities from /api/models, e.g. ["text", "image"]; null when unknown. */
    val input: List<String>? = null,
) {
    val key: String get() = "$provider:$id"
}

data class LiveTool(val id: String, val name: String, val output: String)

/** Server-computed diff for an edit that has no result yet (POST /api/edit-preview). */
sealed interface EditPreview {
    data object Loading : EditPreview
    data class Ready(val patch: String?) : EditPreview
    data class Failed(val message: String) : EditPreview
}

data class ExtensionDialog(
    val id: String,
    val method: String,
    val title: String,
    val message: String?,
    val options: List<String>,
    val prefill: String?,
    val placeholder: String?,
    val expiresAt: Long? = null,
)

/** Another session the screen should switch to, e.g. the result of /clone. */
data class OpenSession(val sessionId: String, val cwd: String, val notice: String?)

data class SessionStats(
    val userMessages: Int,
    val assistantMessages: Int,
    val toolCalls: Int,
    val input: Long,
    val output: Long,
    val cacheRead: Long,
    val cacheWrite: Long,
    val totalTokens: Long,
    val cost: Double,
    val activeMs: Long,
) {
    /** Cache reads over all input-class tokens, as pi-web computes it. */
    val cacheHitRate: Double?
        get() {
            val denominator = cacheRead + cacheWrite + input
            return if (cacheRead + cacheWrite > 0 && denominator > 0) cacheRead * 100.0 / denominator else null
        }
}

data class ChatUiState(
    val sessionId: String?,
    val cwd: String,
    val title: String = "",
    val loading: Boolean = false,
    val items: List<ChatItem> = emptyList(),
    val toolResults: Map<String, ToolResult> = emptyMap(),
    val streaming: ChatItem.Assistant? = null,
    val liveTools: Map<String, LiveTool> = emptyMap(),
    val running: Boolean = false,
    val status: String? = null,
    val link: LinkState = LinkState.Idle,
    val hasMore: Boolean = false,
    /** A message key to scroll to once (a session search hit); [ChatViewModel.jumpHandled] clears it. */
    val jumpTo: String? = null,
    val loadingEarlier: Boolean = false,
    val model: ModelRef? = null,
    val thinkingLevel: String? = null,
    val models: List<ModelOption> = emptyList(),
    val thinkingLevels: Map<String, List<String>> = emptyMap(),
    val contextPercent: Double? = null,
    val contextTokens: Long? = null,
    val contextWindow: Long? = null,
    val stats: SessionStats? = null,
    /** Web: SessionData tree/leafId — the projected session tree and the active leaf, for /tree. */
    val tree: List<TreeNode> = emptyList(),
    val leafId: String? = null,
    val fullThinking: Map<String, String> = emptyMap(),
    val editPreviews: Map<String, EditPreview> = emptyMap(),
    val queued: List<String> = emptyList(),
    val dialog: ExtensionDialog? = null,
    /**
     * Native ask_user_question calls waiting for an answer, oldest first: the dialog shows the
     * first one, the rest wait behind it. Each form survives the stream reconnecting.
     */
    val questions: List<PendingQuestion> = emptyList(),
    val askForms: Map<String, AskForm> = emptyMap(),
    val error: String? = null,
    val notice: String? = null,
    val restoredDraft: String? = null,
    /** Edit from here: replaces the composer content, like the web's ChatInput replaceMessage. */
    val editDraft: String? = null,
    val attachments: List<AttachedImage> = emptyList(),
    /** Picked images still being read and compressed. */
    val pendingImages: Int = 0,
    /** Documents to upload with the next message (camera photos and gallery picks are [attachments]). */
    val files: List<AttachedFile> = emptyList(),
    /** Picked documents still being copied into the app cache. */
    val pendingFiles: Int = 0,
    /** Extension, prompt and skill commands from `get_commands`; built-ins are local. */
    val slashCommands: List<SlashCommand> = emptyList(),
    val slashCommandsLoading: Boolean = false,
    /** Skill name -> disable-model-invocation, from /api/skills. */
    val skillDormancy: Map<String, Boolean> = emptyMap(),
    /** A built-in slash command is in flight; the composer is disabled meanwhile. */
    val commandPending: Boolean = false,
    /** Voice dictation is live (long-press send); the composer shows the mic state. */
    val dictating: Boolean = false,
    /** Title-bar status while a built-in runs outside an agent run, e.g. compaction. */
    val commandStatus: String? = null,
    /** Web: the compact result line above the composer, e.g. "Compacted 47k -> 12k tokens (35k saved)". */
    val compactResult: String? = null,
    /** One-shot requests from built-ins, consumed by the screen. */
    val openStats: Boolean = false,
    val openTree: Boolean = false,
    val clipboard: String? = null,
    val openSession: OpenSession? = null,
    /** Direct subagents of this session from /api/sessions; empty hides the bar. */
    val subagents: List<SubagentInfo> = emptyList(),
    /**
     * Sessions parked on a blocking extension dialog (a permission gate), from the app's
     * shared run-state stream. A subagent row whose id is here shows the orange dot.
     */
    val waiting: Set<String> = emptySet(),
    /** Set when this session is itself a subagent: the top bar shows it. */
    val subagentRelation: SubagentRelation? = null,
) {
    /** Web: modelSupportsImageInput — unknown modality info never warns. */
    val modelSupportsImages: Boolean
        get() {
            val ref = model ?: return true
            val input = models.firstOrNull { it.provider == ref.provider && it.id == ref.modelId }?.input ?: return true
            return "image" in input
        }
}

private val DEFAULT_TOOLS = listOf("read", "bash", "edit", "write")
private const val STATE_POLL_MS = 15_000L
/** A search jump loads older history this many entries at a time (the server caps a page at 1000)... */
private const val JUMP_PAGE = 200
/** ...and gives up past this many pages, opening the chat at its end. */
private const val JUMP_MAX_PAGES = 10
private const val IDLE_CLOSE_MS = 30_000L
private const val LEASE_RENEW_MS = 30_000L
/** Background time after which the chat closes its event stream. */
private const val BACKGROUND_CLOSE_MS = 10_000L
/** 10 streaming UI updates per second: smooth to read, half the cost of 20. */
private const val STREAM_FLUSH_MS = 100L

/**
 * One chat session. Mirrors the web client's rules (hooks/useAgentSession.ts):
 * SSE is opened before a prompt and kept for a grace window afterwards; a run
 * ends on `prompt_done`/`agent_settled`, never on the first `agent_end`; state
 * polling and turn-boundary reloads cover events lost while offline.
 * The context indicator additionally reconciles on every turn boundary
 * (assistant `message_end`, `tool_execution_end`, `compaction_end`) so it
 * tracks usage per turn instead of waiting for the 15s poll.
 */
class ChatViewModel(
    private val context: Context,
    private val api: PiApi,
    sessionId: String?,
    cwd: String,
    /** Lets the app start its background run watcher (completion notifications). */
    private val onRunActive: () -> Unit = {},
    /**
     * [app.pimobile.notify.RunStatus.snapshot]: the server-wide live run state, pushed over one
     * connection shared with the session list and the notification watcher. Collected by
     * [watchRunState] only while the subagent bar has an active row.
     */
    private val runStatus: StateFlow<RunSnapshot?> = MutableStateFlow(null),
    /** A session search hit: the chat opens at this message entry instead of its end. */
    jumpEntryId: String? = null,
    /** Remembers the last chat cwd for fresh-session launches (assistant trigger). */
    private val saveLastCwd: (String) -> Unit = {},
) : ViewModel() {
    private val _state = MutableStateFlow(ChatUiState(sessionId = sessionId, cwd = cwd, loading = sessionId != null))
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private var messages: List<LoadedMessage> = emptyList()
    private var oldestEntryId: String? = null
    private val sessionMutex = Mutex()
    private var compactResultJob: Job? = null
    private var localCounter = 0

    private val assembler = StreamingAssembler()
    /** Pending coalesced publish of the streaming bubble; null while nothing is buffered. */
    private var flushJob: Job? = null
    /** Latest `tool_execution_update` per tool call, applied with the next flush. */
    private val pendingToolUpdates = LinkedHashMap<String, JsonObject>()

    private var eventsJob: Job? = null
    private var streamJob: Job? = null
    private var idleCloseJob: Job? = null
    private var pollJob: Job? = null
    private val connected = MutableStateFlow(false)
    private var everConnected = false
    private var reconnectAttempt = 0

    private var promptPending = false
    /** Key of the in-flight optimistic user bubble, consumed by its delivered message_end. */
    private var optimisticKey: String? = null
    private var sdkActive = false
    private var lastSendAt = 0L
    private var foregroundSeen = false
    private var backgroundJob: Job? = null
    /** Live updates are paused while the chat is in the background; see [onBackground]. */
    private var suspended = false

    init {
        if (cwd.isNotBlank()) saveLastCwd(cwd)
        viewModelScope.launch { loadModels() }
        if (sessionId != null) {
            viewModelScope.launch {
                refreshSession(sessionId, holdLoading = jumpEntryId != null)
                jumpEntryId?.let { locate(sessionId, it) }
                reconcile(sessionId)
                refreshSubagents()
            }
        }
    }

    // region public actions

    fun send(text: String) {
        val message = text.trim()
        val images = _state.value.attachments
        val files = _state.value.files
        if (message.isEmpty() && images.isEmpty() && files.isEmpty()) return
        _state.update { it.copy(attachments = emptyList(), files = emptyList()) }
        viewModelScope.launch {
            val steering = _state.value.running
            fun userJson(text: String) = buildJsonObject {
                put("role", "user")
                if (images.isEmpty()) {
                    put("content", text)
                } else {
                    putJsonArray("content") {
                        if (text.isNotEmpty()) addJsonObject { put("type", "text"); put("text", text) }
                        images.forEach { addJsonObject { putImage(it.payload) } }
                    }
                }
            }
            // Until the server names the saved copies, the bubble's chips carry the names only
            // (a pending bubble's chips do not open).
            val optimistic = LoadedMessage(
                key = "pending-${localCounter++}",
                entryId = null,
                json = userJson(AttachmentPrefix.wrap("…", files.map { AttachmentRef(it.name, it.name) }, message)),
                pending = true,
            )
            if (!steering) {
                messages = messages + optimistic
                publishMessages()
                val title = message.ifEmpty { files.joinToString(", ") { it.name } }
                if (_state.value.title.isBlank() && title.isNotEmpty()) {
                    _state.update { it.copy(title = title.lineSequence().first().take(80)) }
                }
                promptPending = true
                optimisticKey = optimistic.key
                setRunning(
                    when {
                        files.isNotEmpty() -> "Uploading files…"
                        images.isEmpty() && message.startsWith("/") -> "Running command…"
                        else -> "Starting…"
                    },
                )
            }
            lastSendAt = SystemClock.elapsedRealtime()
            var sessionId = _state.value.sessionId
            // Before the prompt goes out, every failure leaves nothing running: the message comes back.
            var promptSent = false
            try {
                if (sessionId == null) sessionId = ensureSession()
                val prompt = if (files.isEmpty()) message else uploadFiles(sessionId, files, message)
                if (prompt != message && !steering) {
                    messages = messages.map { if (it.key == optimistic.key) it.copy(json = userJson(prompt)) else it }
                    publishMessages()
                    setRunning("Starting…")
                }
                ensureEvents(sessionId)
                withTimeoutOrNull(60_000) { connected.first { it } }
                    ?: throw IOException("Could not open the event stream")
                promptSent = true
                api.command(sessionId, buildJsonObject {
                    put("type", "prompt")
                    put("message", prompt)
                    if (images.isNotEmpty()) {
                        putJsonArray("images") { images.forEach { addJsonObject { putImage(it.payload) } } }
                    }
                    if (steering) put("streamingBehavior", "steer")
                })
                files.forEach { it.file.delete() }
                if (steering) _state.update { it.copy(notice = "Steering message sent") }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val rejected = !promptSent || (e as? ApiException)?.code == "prompt_rejected" ||
                    sessionId == null || !connected.value
                if (rejected) {
                    if (!steering) {
                        messages = messages - optimistic
                        publishMessages()
                        promptPending = false
                        optimisticKey = null
                        if (!sdkActive) markIdle()
                    }
                    _state.update {
                        it.copy(
                            error = e.message ?: "Message not sent",
                            restoredDraft = message.ifEmpty { null },
                            attachments = (images + it.attachments).take(ImageAttachments.MAX_IMAGES),
                            files = (files + it.files).take(FileAttachments.MAX_FILES),
                        )
                    }
                } else {
                    // Ambiguous failure: the prompt may be running. Ask the server.
                    _state.update { it.copy(error = "Connection problem: ${e.message}. Checking…") }
                    reconcile(sessionId)
                }
            }
        }
    }

    // --- Voice dictation (Nemotron ASR streaming server) ---

    private var asr: AsrClient? = null

    /** True when an ASR server is configured; the composer's long-press dictation needs it. */
    fun hasAsr(): Boolean = api.config.asrUrl.isNotBlank()

    /**
     * Start dictation: [onReady] fires once the server accepts audio (the composer's halo),
     * [onToken] receives each transcribed token on the main thread, anchored by the caller
     * into the draft. Failures surface through [state].error.
     */
    fun startDictation(onReady: () -> Unit, onToken: (String) -> Unit) {
        val base = api.config.asrUrl
        if (base.isBlank() || asr != null) return
        val client = AsrClient(context, base)
        asr = client
        client.start(
            // Dictating starts here, not on the press: the halo must mean "speak now".
            onReady = {
                _state.update { it.copy(dictating = true) }
                onReady()
            },
            onToken = onToken,
            onFinished = {
                asr = null
                _state.update { it.copy(dictating = false) }
            },
            onError = { message -> _state.update { it.copy(error = message) } },
        )
    }

    fun stopDictation() {
        asr?.stop()
    }

    /** Release before the server was ready: nothing was recorded, so send no "stop". */
    fun cancelDictation() {
        asr?.cancel()
    }

    override fun onCleared() {
        // cancel() delegates to stop() once the server was ready, so a flushed transcript
        // is never lost; before ready it just drops socket and mic.
        asr?.cancel()
        // Unsent documents' cache copies; a send in flight deletes its own once delivered.
        _state.value.files.forEach { it.file.delete() }
        super.onCleared()
    }

    /** Reads picked images off the main thread; extras past the per-message limit are dropped, as on the web. */
    fun addImages(resolver: ContentResolver, uris: List<Uri>) {
        if (uris.isEmpty()) return
        val current = _state.value
        val room = (ImageAttachments.MAX_IMAGES - current.attachments.size - current.pendingImages).coerceAtLeast(0)
        val accepted = uris.take(room)
        if (accepted.size < uris.size) {
            _state.update { it.copy(notice = "A message can include at most ${ImageAttachments.MAX_IMAGES} images") }
        }
        if (accepted.isEmpty()) return
        _state.update { it.copy(pendingImages = it.pendingImages + accepted.size) }
        viewModelScope.launch {
            val failures = mutableListOf<String>()
            for (uri in accepted) {
                val id = localCounter++.toLong()
                val image = try {
                    withContext(Dispatchers.IO) { ImageAttachments.load(resolver, uri, id) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    failures += e.message ?: "Could not read the image"
                    null
                }
                _state.update { state ->
                    val added = image?.takeIf { state.attachments.size < ImageAttachments.MAX_IMAGES }
                    state.copy(
                        attachments = if (added != null) state.attachments + added else state.attachments,
                        pendingImages = (state.pendingImages - 1).coerceAtLeast(0),
                    )
                }
            }
            failures.distinct().firstOrNull()?.let { message -> _state.update { it.copy(error = message) } }
        }
    }

    fun removeImage(id: Long) = _state.update { state ->
        state.copy(attachments = state.attachments.filterNot { it.id == id })
    }

    private val attachmentCache by lazy { File(context.cacheDir, "attachments") }

    /** Copies picked documents into the app cache off the main thread; they upload at send time. */
    fun addFiles(resolver: ContentResolver, uris: List<Uri>) {
        if (uris.isEmpty()) return
        val current = _state.value
        val room = (FileAttachments.MAX_FILES - current.files.size - current.pendingFiles).coerceAtLeast(0)
        val accepted = uris.take(room)
        if (accepted.size < uris.size) {
            _state.update { it.copy(notice = "A message can include at most ${FileAttachments.MAX_FILES} files") }
        }
        if (accepted.isEmpty()) return
        _state.update { it.copy(pendingFiles = it.pendingFiles + accepted.size) }
        viewModelScope.launch {
            val failures = mutableListOf<String>()
            for (uri in accepted) {
                val id = localCounter++.toLong()
                var file = try {
                    withContext(Dispatchers.IO) { FileAttachments.load(resolver, uri, id, attachmentCache) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    failures += e.message ?: "Could not read the file"
                    null
                }
                val state = _state.value
                if (file != null && state.files.sumOf { it.size } + file.size > FileAttachments.MAX_TOTAL_BYTES) {
                    file.file.delete()
                    file = null
                    failures += "Attachments must total ${FileAttachments.MAX_TOTAL_BYTES / (1024 * 1024)} MB or less"
                }
                _state.update {
                    it.copy(
                        files = if (file != null) it.files + file else it.files,
                        pendingFiles = (it.pendingFiles - 1).coerceAtLeast(0),
                    )
                }
            }
            failures.distinct().firstOrNull()?.let { message -> _state.update { it.copy(error = message) } }
        }
    }

    fun removeFile(id: Long) {
        _state.value.files.firstOrNull { it.id == id }?.file?.delete()
        _state.update { state -> state.copy(files = state.files.filterNot { it.id == id }) }
    }

    /** Uploads [files] and answers the prompt that names them before [message]. */
    private suspend fun uploadFiles(sessionId: String, files: List<AttachedFile>, message: String): String {
        val body = api.uploadAttachments(sessionId, files).asObj()
        val dir = body?.str("dir") ?: throw IOException("The server did not save the attachments")
        val saved = body.arr("files").orEmpty().mapNotNull { it.asObj() }
        if (saved.size != files.size) throw IOException("The server did not save the attachments")
        val refs = saved.mapIndexed { index, file ->
            AttachmentRef(
                path = file.str("path") ?: throw IOException("The server did not save the attachments"),
                name = file.str("name") ?: files[index].name,
            )
        }
        return AttachmentPrefix.wrap(dir, refs, message)
    }

    fun abort() {
        val id = _state.value.sessionId ?: return
        _state.update { it.copy(status = "Stopping…") }
        viewModelScope.launch {
            runCatchingApi { api.command(id, buildJsonObject { put("type", "abort") }) }
        }
    }

    fun refresh() {
        val id = _state.value.sessionId ?: return
        viewModelScope.launch {
            refreshSession(id)
            reconcile(id)
        }
        refreshSubagents()
    }

    /**
     * Subagent bar (web: AgentSessionPanel): the direct children of this
     * session from the shared /api/sessions list. Failures keep the last list.
     */
    fun refreshSubagents() {
        val id = _state.value.sessionId ?: return
        viewModelScope.launch {
            try {
                val body = api.get("/api/sessions/${PiApi.encode(id)}/subagents").asObj() ?: return@launch
                _state.update { it.copy(subagents = Subagents.parse(body)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The next event/foreground refresh retries; a dead server must not clear the bar.
            }
        }
    }

    /**
     * Which subagents need a person: [app.pimobile.notify.RunStatus.snapshot] carries the sessions
     * parked on a blocking extension dialog (a permission gate included), pushed by the server on
     * every change — nothing is polled, and the connection is the one the session list and
     * [app.pimobile.notify.RunWatcherService] already share. The collection is gated on an active
     * row so a bar of finished runs never holds the stream open.
     */
    suspend fun watchRunState() {
        _state.map { state -> state.subagents.any { it.active } }
            .distinctUntilChanged()
            .collectLatest { live ->
                if (!live) {
                    _state.update { it.copy(waiting = emptySet()) }
                    return@collectLatest
                }
                runStatus.filterNotNull().collect { snapshot ->
                    _state.update { it.copy(waiting = snapshot.waiting) }
                }
            }
    }

    /** Long-press on an active subagent row; 409 (already settled) is not an error. */
    fun abortSubagent(id: String) {
        viewModelScope.launch {
            try {
                api.post("/api/subagents/${PiApi.encode(id)}", buildJsonObject { put("action", "abort") })
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                if (e.status != 409) _state.update { it.copy(error = e.message ?: "Abort failed") }
            } catch (e: Exception) {
                _state.update { it.copy(error = e.message ?: "Abort failed") }
            }
            refreshSubagents()
        }
    }

    /** The chat is on screen again: catch up on what the background missed. */
    fun onForeground() {
        backgroundJob?.cancel()
        suspended = false
        if (!foregroundSeen) {
            foregroundSeen = true
            return
        }
        refresh()
    }

    /**
     * The chat left the screen. After a grace period (a quick app switch keeps the
     * stream), stop consuming the session: RunWatcherService covers notifications
     * meanwhile, and [onForeground] reloads and reconnects, the server replaying the
     * message in progress.
     */
    fun onBackground() {
        backgroundJob?.cancel()
        backgroundJob = viewModelScope.launch {
            delay(BACKGROUND_CLOSE_MS)
            suspended = true
            eventsJob?.cancel()
            eventsJob = null
            idleCloseJob?.cancel()
            pollJob?.cancel()
            cancelFlush()
            pendingToolUpdates.clear()
            assembler.clear()
            // A fresh connection on return, not a "reconnect": no Reconnecting… flash,
            // and the refresh that precedes it already reconciled.
            everConnected = false
            reconnectAttempt = 0
            _state.update { it.copy(streaming = null, liveTools = emptyMap(), questions = emptyList()) }
        }
    }

    fun loadEarlier() {
        val id = _state.value.sessionId ?: return
        val before = oldestEntryId ?: return
        if (_state.value.loadingEarlier) return
        _state.update { it.copy(loadingEarlier = true) }
        viewModelScope.launch {
            runCatchingApi {
                val body = api.get(
                    "/api/sessions/${PiApi.encode(id)}/context?before=${PiApi.encode(before)}&deferThinking=1&deferMedia=1",
                ).asObj()
                val context = body?.obj("context")
                if (context != null) {
                    messages = parseContext(context) + messages
                    oldestEntryId = context.str("oldestEntryId") ?: oldestEntryId
                    _state.update { it.copy(hasMore = context.bool("hasMore") == true) }
                    publishMessages()
                }
            }
            _state.update { it.copy(loadingEarlier = false) }
        }
    }

    fun loadFullThinking(entryId: String, blockIndex: Int) {
        val id = _state.value.sessionId ?: return
        val key = "$entryId:$blockIndex"
        if (key in _state.value.fullThinking) return
        viewModelScope.launch {
            runCatchingApi {
                val body = api.get(
                    "/api/sessions/${PiApi.encode(id)}/entries/${PiApi.encode(entryId)}/thinking?blockIndex=$blockIndex",
                ).asObj()
                body?.str("thinking")?.let { text ->
                    _state.update { it.copy(fullThinking = it.fullThinking + (key to text)) }
                }
            }
        }
    }

    fun loadEditPreview(call: Block.ToolCall) {
        val existing = _state.value.editPreviews[call.id]
        if (existing is EditPreview.Loading || existing is EditPreview.Ready) return
        val input = call.input ?: return
        _state.update { it.copy(editPreviews = it.editPreviews + (call.id to EditPreview.Loading)) }
        viewModelScope.launch {
            val preview = try {
                val body = api.post("/api/edit-preview", buildJsonObject {
                    put("toolName", call.name)
                    put("cwd", _state.value.cwd)
                    put("input", input)
                }).asObj()
                EditPreview.Ready(body?.str("patch")?.takeIf { it.isNotBlank() })
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Not cached as final: expanding again retries, like pi-web.
                EditPreview.Failed(e.message ?: "Preview unavailable")
            }
            _state.update { it.copy(editPreviews = it.editPreviews + (call.id to preview)) }
        }
    }

    fun selectModel(option: ModelOption) {
        val id = _state.value.sessionId
        _state.update { it.copy(model = ModelRef(option.provider, option.id)) }
        if (id == null) return
        viewModelScope.launch {
            runCatchingApi {
                api.command(id, buildJsonObject {
                    put("type", "set_model")
                    put("provider", option.provider)
                    put("modelId", option.id)
                })
            }
            refreshSession(id)
        }
    }

    fun selectThinking(level: String) {
        val id = _state.value.sessionId
        _state.update { it.copy(thinkingLevel = level) }
        if (id == null) return
        viewModelScope.launch {
            runCatchingApi {
                api.command(id, buildJsonObject {
                    put("type", "set_thinking_level")
                    put("level", level)
                })
            }
        }
    }

    fun respondDialog(value: String? = null, confirmed: Boolean? = null, cancelled: Boolean = false) {
        val dialog = _state.value.dialog ?: return
        val id = _state.value.sessionId ?: return
        _state.update { it.copy(dialog = null) }
        viewModelScope.launch {
            runCatchingApi {
                api.command(id, buildJsonObject {
                    put("type", "extension_ui_response")
                    put("id", dialog.id)
                    when {
                        cancelled -> put("cancelled", true)
                        confirmed != null -> put("confirmed", confirmed)
                        else -> put("value", value.orEmpty())
                    }
                })
            }
        }
    }

    fun updateAskForm(toolCallId: String, transform: (AskForm) -> AskForm) {
        _state.update { state ->
            val form = state.askForms[toolCallId] ?: return@update state
            state.copy(askForms = state.askForms + (toolCallId to transform(form)))
        }
    }

    /** Sends the form's answers; the dialog stays locked until `tool_execution_end` closes it. */
    fun submitQuestion(toolCallId: String) {
        val current = _state.value
        val pending = current.questions.firstOrNull { it.toolCallId == toolCallId } ?: return
        val form = current.askForms[toolCallId] ?: return
        if (form.sending) return
        // Several questions may go with some left blank; a lone blank question would be a decline.
        if (pending.questions.size == 1 && !AskUserQuestion.allAnswered(pending.questions, form.drafts)) return
        sendQuestionCommand(toolCallId, AskUserQuestion.answerCommand(toolCallId, pending.questions, form))
    }

    /** Decline: the model is told the user declined to answer. */
    fun declineQuestion(toolCallId: String) {
        if (_state.value.askForms[toolCallId]?.sending == true) return
        sendQuestionCommand(toolCallId, AskUserQuestion.cancelCommand(toolCallId))
    }

    private fun sendQuestionCommand(toolCallId: String, command: JsonObject) {
        val id = _state.value.sessionId ?: return
        updateAskForm(toolCallId) { it.copy(sending = true, error = null) }
        viewModelScope.launch {
            try {
                api.command(id, command)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The server refused it and the question is still open: unlock the form.
                updateAskForm(toolCallId) { it.copy(sending = false, error = e.message ?: e.toString()) }
            }
        }
    }

    private fun onQuestionPending(pending: PendingQuestion) {
        _state.update { state ->
            // The wrapper replays the latest update on reconnect: keep the form being filled in.
            val questions = if (state.questions.any { it.toolCallId == pending.toolCallId }) state.questions
            else state.questions + pending
            val forms = if (pending.toolCallId in state.askForms) state.askForms
            else state.askForms + (pending.toolCallId to AskForm.blank(pending))
            state.copy(questions = questions, askForms = forms)
        }
    }

    /**
     * Web: handleNavigate + onEditContent. The SDK moves the leaf to [targetEntryId], or to its
     * parent for a user message, so the next prompt branches from there; [draft], when given,
     * replaces the composer content.
     */
    fun editFromHere(targetEntryId: String, draft: String?) = navigate(targetEntryId) {
        if (draft != null) _state.update { it.copy(editDraft = draft) }
    }

    /** /tree: continue from another branch (web: BranchNavigator onLeafChange). */
    fun selectBranch(entryId: String) {
        if (entryId == _state.value.leafId) {
            _state.update { it.copy(notice = "Already at this point") }
            return
        }
        navigate(entryId) { _state.update { it.copy(notice = "Navigated to selected point") } }
    }

    private fun navigate(targetEntryId: String, onNavigated: () -> Unit) {
        val current = _state.value
        val id = current.sessionId ?: return
        if (current.running || current.commandPending) return
        _state.update { it.copy(commandPending = true) }
        viewModelScope.launch {
            runCatchingApi {
                val result = api.command(id, buildJsonObject {
                    put("type", "navigate_tree")
                    put("targetId", targetEntryId)
                }).asObj()
                if (result?.bool("cancelled") == true) {
                    _state.update { it.copy(notice = "Navigation cancelled") }
                } else {
                    refreshSession(id)
                    reconcile(id) // context usage follows the branch
                    onNavigated()
                }
            }
            _state.update { it.copy(commandPending = false) }
        }
    }

    /** Web: loadSlashCommands. Commands come from the runtime, so a new chat gets an idle one (ensure_session). */
    fun loadSlashCommands() {
        _state.update { it.copy(slashCommandsLoading = true) }
        viewModelScope.launch {
            val id = try {
                ensureSession()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            fetchSlashCommands(id)
        }
    }

    /** Refetched each time the palette opens, so skill toggles show up; failures leave skills unannotated. */
    fun loadSkillDormancy() {
        val cwd = _state.value.cwd
        if (cwd.isBlank()) return
        _state.update { it.copy(skillDormancy = emptyMap()) }
        viewModelScope.launch {
            val dormancy = try {
                api.get("/api/skills?cwd=${PiApi.encode(cwd)}").asObj()?.arr("skills").orEmpty()
                    .mapNotNull { element ->
                        val skill = element as? JsonObject ?: return@mapNotNull null
                        val name = skill.str("name") ?: return@mapNotNull null
                        name to (skill.bool("disableModelInvocation") == true)
                    }
                    .toMap()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                emptyMap()
            }
            _state.update { it.copy(skillDormancy = dormancy) }
        }
    }

    /**
     * Web: handleBuiltinSlashCommand. Returns false when [text] is not a built-in
     * this client runs, so the caller sends it as a prompt (extension, prompt and
     * skill commands run on the server). [onSettled] reports whether it succeeded.
     */
    fun runBuiltinCommand(text: String, onSettled: (succeeded: Boolean) -> Unit): Boolean {
        val current = _state.value
        val command = builtinSlashCommand(text) ?: return false
        // Images make it a prompt; while running, only streaming-safe built-ins run here.
        if (current.attachments.isNotEmpty() || current.files.isNotEmpty() ||
            (current.running && !command.availableWhileStreaming)
        ) return false
        if (current.commandPending) return true
        val args = text.trim().substringAfter("/${command.name}").trim()
        _state.update { it.copy(commandPending = true) }
        viewModelScope.launch {
            var message: String? = null
            var failure: String? = null
            try {
                val id = ensureSession()
                message = when (command.name) {
                    "compact" -> compact(id, args)
                    "reload" -> reload(id)
                    "name" -> nameSession(id, args)
                    "session" -> openSessionStats(id)
                    "copy" -> copyLastAssistantText(id)
                    "clone" -> cloneSession(id)
                    "tree" -> openTree(id)
                    else -> throw IllegalStateException("/${command.name} is not supported")
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failure = e.message ?: e.toString()
            }
            _state.update {
                it.copy(
                    commandPending = false,
                    commandStatus = null,
                    error = failure ?: it.error,
                    notice = message ?: it.notice,
                )
            }
            onSettled(failure == null)
        }
        return true
    }

    fun clearError() = _state.update { it.copy(error = null) }
    fun clearNotice() = _state.update { it.copy(notice = null) }

    /** The screen scrolled to [ChatUiState.jumpTo]. */
    fun jumpHandled() = _state.update { it.copy(jumpTo = null) }
    fun consumeRestoredDraft() = _state.update { it.copy(restoredDraft = null) }
    fun consumeEditDraft() = _state.update { it.copy(editDraft = null) }
    fun showNotice(message: String) = _state.update { it.copy(notice = message) }
    fun consumeStatsRequest() = _state.update { it.copy(openStats = false) }
    fun consumeTreeRequest() = _state.update { it.copy(openTree = false) }
    fun consumeClipboard() = _state.update { it.copy(clipboard = null) }
    fun consumeOpenSession() = _state.update { it.copy(openSession = null) }

    // endregion

    // region slash commands

    private suspend fun nameSession(id: String, name: String): String {
        if (name.isEmpty()) throw IllegalArgumentException("Usage: /name <name>")
        api.command(id, buildJsonObject {
            put("type", "set_session_name")
            put("name", name)
        })
        refreshSession(id)
        return "Session renamed to $name"
    }

    private suspend fun compact(id: String, instructions: String): String {
        _state.update { it.copy(commandStatus = "Compacting context…", compactResult = null) }
        val result = api.command(id, buildJsonObject {
            put("type", "compact")
            if (instructions.isNotEmpty()) put("customInstructions", instructions)
        }).asObj()
        showCompactResult(result, "manual")
        refreshSession(id)
        reconcile(id) // context usage dropped
        return "Compacted context"
    }

    private suspend fun reload(id: String): String {
        api.command(id, buildJsonObject { put("type", "reload") })
        refreshSession(id)
        loadModels()
        fetchSlashCommands(id)
        return "Reloaded session resources"
    }

    /** Web: /session opens the stats panel; here that is the context indicator's details. */
    private suspend fun openSessionStats(id: String): String? {
        val stats = api.command(id, buildJsonObject { put("type", "get_session_stats") }).asObj()
        _state.update { state ->
            val usage = stats?.obj("contextUsage")
            state.copy(
                stats = stats?.let { parseStats(it, it.long("totalActiveMs")) } ?: state.stats,
                contextPercent = usage?.double("percent") ?: state.contextPercent,
                contextTokens = usage?.long("tokens") ?: state.contextTokens,
                contextWindow = usage?.long("contextWindow") ?: state.contextWindow,
                openStats = true,
            )
        }
        return null // the panel is the feedback, as on the web
    }

    private suspend fun copyLastAssistantText(id: String): String? {
        val text = api.command(id, buildJsonObject { put("type", "get_last_assistant_text") })
            .asObj()?.str("text").orEmpty()
        if (text.isEmpty()) throw IllegalStateException("No assistant message to copy")
        _state.update { it.copy(clipboard = text) }
        // Android 13+ confirms clipboard writes itself; a second confirmation is discouraged.
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) null else "Copied last assistant message"
    }

    /** /tree: the branch sheet, over a freshly loaded tree. */
    private suspend fun openTree(id: String): String? {
        refreshSession(id)
        _state.update { it.copy(openTree = true) }
        return null // the sheet is the feedback
    }

    /** Clones up to the current leaf, then switches to the copy. */
    private suspend fun cloneSession(id: String): String? {
        if (_state.value.running) throw IllegalStateException("Cannot clone while the session is running")
        val result = api.command(id, buildJsonObject { put("type", "clone") }).asObj()
        val newId = result?.str("newSessionId")
        if (result?.bool("cancelled") == true || newId == null) {
            throw IllegalStateException("Cannot clone an empty or unsaved session")
        }
        // The notice travels with the switch: this screen is replaced right away.
        _state.update { it.copy(openSession = OpenSession(newId, it.cwd, "Cloned current session branch")) }
        return null
    }

    private suspend fun fetchSlashCommands(id: String?) {
        _state.update { it.copy(slashCommandsLoading = true) }
        val commands = try {
            id?.let { api.command(it, buildJsonObject { put("type", "get_commands") }).asObj() }
                ?.arr("commands").orEmpty()
                .mapNotNull(::slashCommandOf)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList() // as on the web: the palette falls back to the built-ins
        }
        _state.update { it.copy(slashCommands = commands, slashCommandsLoading = false) }
    }

    /** Web: readCompactResult plus the result line above the composer, cleared after 6 s. */
    private fun showCompactResult(result: JsonObject?, reason: String) {
        result ?: return
        val before = result.double("tokensBefore")?.toLong() ?: return
        val after = result.double("estimatedTokensAfter")?.toLong() ?: return
        val label = if (reason.isNotEmpty() && reason != "manual") reason.replaceFirstChar { it.uppercaseChar() } else "Compacted"
        val text = "$label ${tokenCount(before)} -> ${tokenCount(after)} tokens (${tokenCount(maxOf(0, before - after))} saved)"
        compactResultJob?.cancel()
        _state.update { it.copy(compactResult = text) }
        compactResultJob = viewModelScope.launch {
            delay(6_000)
            _state.update { it.copy(compactResult = null) }
        }
    }

    /** Web: ChatInput's formatTokenCount. */
    private fun tokenCount(tokens: Long): String = when {
        tokens >= 1_000_000 -> String.format(Locale.US, "%.1fM", tokens / 1_000_000.0)
        tokens >= 1_000 -> "${(tokens / 1_000.0).roundToLong()}k"
        else -> tokens.toString()
    }

    private fun slashCommandOf(element: JsonElement): SlashCommand? {
        val json = element as? JsonObject ?: return null
        val name = json.str("name") ?: return null
        val source = when (json.str("source")) {
            "extension" -> SlashSource.Extension
            "prompt" -> SlashSource.Prompt
            "skill" -> SlashSource.Skill
            else -> return null
        }
        return SlashCommand(name, json.str("description").orEmpty(), source)
    }

    // endregion

    // region loading

    /** The palette and a send can both need a runtime for a new chat: create it once. */
    private suspend fun ensureSession(): String = sessionMutex.withLock {
        _state.value.sessionId ?: createSession()
    }

    private suspend fun createSession(): String {
        val current = _state.value
        val body = api.post("/api/agent/new", buildJsonObject {
            put("cwd", current.cwd)
            put("type", "ensure_session")
            putJsonArray("toolNames") { DEFAULT_TOOLS.forEach { add(it) } }
            current.model?.let {
                put("provider", it.provider)
                put("modelId", it.modelId)
            }
            current.thinkingLevel?.let { put("thinkingLevel", it) }
        }).asObj()
        val id = body?.str("sessionId") ?: throw IOException("Server did not return a session id")
        _state.update { state ->
            state.copy(
                sessionId = id,
                model = body.obj("model")?.let { modelRef(it, "modelId") } ?: state.model,
                thinkingLevel = body.str("thinkingLevel") ?: state.thinkingLevel,
            )
        }
        return id
    }

    /** [holdLoading]: the loading row stays up, for [locate] to take it down once it has paged. */
    private suspend fun refreshSession(id: String, holdLoading: Boolean = false) {
        val localAtRequest = messages
        try {
            val body = api.get("/api/sessions/${PiApi.encode(id)}?deferThinking=1&deferMedia=1").asObj() ?: return
            val context = body.obj("context")
            val info = body.obj("info")
            // File-based context usage (same semantics as the live value): lets
            // the indicator show on cold sessions. Applied as a full snapshot —
            // a null `tokens` (post-compaction) must clear a stale value. A
            // later reconcile() with live state overrides it while the agent
            // is loaded.
            val contextUsage = body.obj("contextUsage")
            val fresh = context?.let(::parseContext).orEmpty()
            // A snapshot generated before local appends (optimistic bubble, SSE-
            // delivered messages) must not wipe them: the GET response and the SSE
            // events are unordered on the wire, and pi persists a message only
            // after emitting its message_end.
            val older = Messages.olderThanSnapshot(fresh, localAtRequest)
            messages = older + Messages.mergeSnapshot(fresh, localAtRequest, messages)
            // With older pages kept, the oldest loaded entry and "Load earlier" stay theirs.
            if (older.isEmpty()) oldestEntryId = context?.str("oldestEntryId")
            _state.update { state ->
                state.copy(
                    loading = holdLoading,
                    hasMore = if (older.isEmpty()) context?.bool("hasMore") == true else state.hasMore,
                    cwd = info?.str("cwd") ?: state.cwd,
                    title = info?.let { titleOf(it) } ?: state.title,
                    model = context?.obj("model")?.let { modelRef(it, "modelId") } ?: state.model,
                    thinkingLevel = context?.str("thinkingLevel") ?: state.thinkingLevel,
                    stats = body.obj("stats")?.let { parseStats(it, body.long("totalActiveMs")) } ?: state.stats,
                    tree = SessionTree.parse(body.arr("tree")),
                    leafId = body.str("leafId"),
                    subagentRelation = Subagents.relationOf(info),
                    contextPercent = if (contextUsage != null) contextUsage.double("percent") else state.contextPercent,
                    contextTokens = if (contextUsage != null) contextUsage.long("tokens") else state.contextTokens,
                    contextWindow = if (contextUsage != null) contextUsage.long("contextWindow") else state.contextWindow,
                )
            }
            // A held load shows nothing until [locate] has the history it pages in.
            if (!holdLoading) publishMessages()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(loading = false, error = e.message ?: e.toString()) }
        }
    }

    /**
     * Opens the chat at a session search hit (web: ChatWindow's `searchTarget`). Older pages
     * of [JUMP_PAGE] entries are loaded until [entryId] is among the messages, at most
     * [JUMP_MAX_PAGES] of them, while the screen keeps its loading row, so the list does not
     * show its end first. A message on another branch, or before a compaction, is not in this
     * history: the chat opens at its end and says so.
     */
    private suspend fun locate(id: String, entryId: String) {
        var found = messages.any { it.entryId == entryId }
        var pages = 0
        try {
            while (!found && _state.value.hasMore && pages < JUMP_MAX_PAGES) {
                val before = oldestEntryId ?: break
                val body = api.get(
                    "/api/sessions/${PiApi.encode(id)}/context?before=${PiApi.encode(before)}&tail=$JUMP_PAGE" +
                        "&deferThinking=1&deferMedia=1",
                ).asObj()
                val context = body?.obj("context") ?: break
                val page = parseContext(context)
                messages = page + messages
                oldestEntryId = context.str("oldestEntryId") ?: oldestEntryId
                _state.update { it.copy(hasMore = context.bool("hasMore") == true) }
                pages += 1
                if (page.isEmpty()) break
                found = page.any { it.entryId == entryId }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The pages loaded so far stay; the chat opens at its end.
        }
        // One update: the list composes with its history, the loading row gone and the jump set.
        _state.update {
            it.copy(
                items = messages.mapNotNull(Messages::item),
                toolResults = Messages.toolResults(messages),
                loading = false,
                jumpTo = if (found) entryId else null,
                notice = when {
                    found || it.error != null -> it.notice
                    pages >= JUMP_MAX_PAGES -> "The message found is further back than the app loads"
                    else -> "The message found is not in this branch's history"
                },
            )
        }
    }

    private fun parseStats(stats: JsonObject, activeMs: Long?): SessionStats {
        val tokens = stats.obj("tokens")
        return SessionStats(
            userMessages = stats.int("userMessages") ?: 0,
            assistantMessages = stats.int("assistantMessages") ?: 0,
            toolCalls = stats.int("toolCalls") ?: 0,
            input = tokens?.long("input") ?: 0,
            output = tokens?.long("output") ?: 0,
            cacheRead = tokens?.long("cacheRead") ?: 0,
            cacheWrite = tokens?.long("cacheWrite") ?: 0,
            totalTokens = tokens?.long("total") ?: 0,
            cost = stats.double("cost") ?: 0.0,
            activeMs = activeMs ?: 0,
        )
    }

    private fun parseContext(context: JsonObject): List<LoadedMessage> {
        val entryIds = context.arr("entryIds").strings()
        return context.arr("messages").orEmpty().mapIndexedNotNull { index, element ->
            val json = element as? JsonObject ?: return@mapIndexedNotNull null
            val entryId = entryIds.getOrNull(index)
            LoadedMessage(entryId ?: "m-${localCounter++}", entryId, json)
        }
    }

    private suspend fun loadModels() {
        val cwd = _state.value.cwd
        val path = if (cwd.isBlank()) "/api/models" else "/api/models?cwd=${PiApi.encode(cwd)}"
        runCatchingApi {
            val body = api.get(path).asObj() ?: return@runCatchingApi
            val options = body.arr("modelList").orEmpty().mapNotNull { element ->
                val json = element as? JsonObject ?: return@mapNotNull null
                val provider = json.str("provider") ?: return@mapNotNull null
                val id = json.str("id") ?: return@mapNotNull null
                ModelOption(provider, id, json.str("name") ?: id, json.arr("input")?.strings())
            }
            val levels = body.obj("thinkingLevels")?.mapValues { (_, value) ->
                (value as? kotlinx.serialization.json.JsonArray).strings()
            }.orEmpty()
            val default = body.obj("defaultModel")?.let { modelRef(it, "modelId") }
            _state.update { it.copy(models = options, thinkingLevels = levels, model = it.model ?: default) }
        }
    }

    // endregion

    // region run state

    /**
     * GET /api/agent/[id]: authoritative "is anything running" check. `lite=1` leaves out
     * the system prompt, which the app never shows (tens of KB, several times a minute).
     */
    private suspend fun reconcile(id: String) {
        val body = try {
            api.get("/api/agent/${PiApi.encode(id)}?lite=1").asObj() ?: return
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
        val state = body.obj("state")
        if (state != null) {
            _state.update { current ->
                current.copy(
                    contextPercent = state.obj("contextUsage")?.double("percent") ?: current.contextPercent,
                    contextTokens = state.obj("contextUsage")?.long("tokens") ?: current.contextTokens,
                    contextWindow = state.obj("contextUsage")?.long("contextWindow") ?: current.contextWindow,
                    thinkingLevel = state.str("thinkingLevel") ?: current.thinkingLevel,
                    model = state.obj("model")?.let { modelRef(it, "id") } ?: current.model,
                    queued = state.obj("queuedMessages")?.let {
                        (it.arr("steering").strings() + it.arr("followUp").strings()).map(AttachmentPrefix::display)
                    } ?: current.queued,
                )
            }
        }
        val active = body.bool("running") == true && state != null &&
            (state.bool("isStreaming") == true || state.bool("isPromptRunning") == true ||
                state.bool("isCompacting") == true || state.bool("isBashRunning") == true)
        when {
            active -> {
                if (!_state.value.running) setRunning("Working…") else ensurePoll()
                ensureEvents(id)
            }
            _state.value.running && !recentlySent() -> settle(id)
        }
    }

    private fun recentlySent() = SystemClock.elapsedRealtime() - lastSendAt < 5_000

    private fun setRunning(status: String?) {
        idleCloseJob?.cancel()
        onRunActive()
        _state.update { it.copy(running = true, status = status) }
        ensurePoll()
    }

    private fun ensurePoll() {
        if (suspended || pollJob?.isActive == true) return
        pollJob = viewModelScope.launch {
            while (isActive) {
                delay(STATE_POLL_MS)
                val id = _state.value.sessionId ?: continue
                if (!_state.value.running) break
                reconcile(id)
            }
        }
    }

    private fun markIdle() {
        // An idle run waits on nothing: a question still listed lost its end event.
        _state.update {
            it.copy(running = false, status = null, liveTools = emptyMap(), questions = emptyList(), askForms = emptyMap())
        }
        pollJob?.cancel()
        scheduleIdleClose()
    }

    /** The run is over: drop transient state and reload the authoritative history. */
    private fun settle(id: String) {
        promptPending = false
        optimisticKey = null
        sdkActive = false
        assembler.clear()
        cancelFlush()
        pendingToolUpdates.clear()
        _state.update { it.copy(streaming = null) }
        markIdle()
        viewModelScope.launch {
            refreshSession(id)
            refreshSubagents()
        }
    }

    private fun setStatus(status: String?) = _state.update { if (it.running) it.copy(status = status) else it }

    // endregion

    // region events

    private fun ensureEvents(id: String) {
        idleCloseJob?.cancel()
        if (suspended || eventsJob?.isActive == true) return
        eventsJob = viewModelScope.launch { eventLoop(id) }
    }

    private fun scheduleIdleClose() {
        idleCloseJob?.cancel()
        idleCloseJob = viewModelScope.launch {
            delay(IDLE_CLOSE_MS)
            if (!_state.value.running) {
                eventsJob?.cancel()
                eventsJob = null
            }
        }
    }

    private suspend fun eventLoop(id: String) = coroutineScope {
        val lease = launch {
            while (isActive) {
                delay(LEASE_RENEW_MS)
                if (!connected.value) continue
                try {
                    val body = api.post("/api/agent/${PiApi.encode(id)}/lease", JsonObject(emptyMap())).asObj()
                    if (body?.int("renewed") == 0) streamJob?.cancel() // server lost our stream: reconnect
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                }
            }
        }
        try {
            while (isActive) {
                _state.update { it.copy(link = if (everConnected) LinkState.Reconnecting else LinkState.Connecting) }
                var fatal: String? = null
                streamJob = launch {
                    try {
                        api.events(id).collect { event ->
                            if (event.type == "startup_error") fatal = event.str("errorMessage") ?: "Agent failed to start"
                            onEvent(id, event)
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: ApiException) {
                        if (e.status == 401 || e.status == 403 || e.status == 404) fatal = e.message
                    } catch (_: Exception) {
                        // network drop or half-open connection: retry below
                    }
                }
                streamJob?.join()
                connected.value = false
                fatal?.let { message ->
                    _state.update { it.copy(error = message) }
                    if (_state.value.running) settle(id)
                    return@coroutineScope
                }
                reconnectAttempt++
                _state.update { it.copy(link = LinkState.Reconnecting) }
                delay(minOf(1_000L * reconnectAttempt, 8_000L))
            }
        } finally {
            lease.cancel()
            connected.value = false
            _state.update { it.copy(link = LinkState.Idle) }
        }
    }

    private fun onEvent(id: String, event: JsonObject) {
        when (event.type) {
            "connected" -> {
                val reconnect = everConnected
                everConnected = true
                reconnectAttempt = 0
                connected.value = true
                _state.update { it.copy(link = LinkState.Live) }
                assembler.clear()
                publishStreaming()
                if (event.bool("isStreaming") == true) {
                    sdkActive = true
                    setRunning("Working…")
                }
                if (reconnect) {
                    // Events may have been lost while disconnected: re-check server state.
                    // No history reload here (web parity): a snapshot generated
                    // before a just-sent prompt's user message is persisted could
                    // wipe the delivered message. Turn-boundary reloads recover.
                    viewModelScope.launch { reconcile(id) }
                    refreshSubagents()
                }
            }
            "agent_start" -> {
                sdkActive = true
                assembler.clear()
                publishStreaming()
                setRunning("Waiting for model…")
            }
            "message_start" -> {
                val message = event.obj("message") ?: return
                if (message.str("role") == "assistant") {
                    assembler.start(message)
                    scheduleFlush()
                    setStatus("Responding…")
                }
            }
            "message_update" -> {
                val delta = event.obj("assistantMessageEvent") ?: return
                if (assembler.apply(delta)) {
                    scheduleFlush()
                    val kind = delta.type.orEmpty()
                    setStatus(
                        when {
                            kind.startsWith("thinking") -> "Thinking…"
                            kind.startsWith("toolcall") -> "Preparing tool call…"
                            else -> "Responding…"
                        },
                    )
                }
            }
            "message_end" -> {
                val message = event.obj("message")
                onMessageEnd(message)
                // The completed turn's usage is recorded: refresh the context
                // indicator now instead of waiting for the next 15s poll.
                if (message?.str("role") == "assistant") viewModelScope.launch { reconcile(id) }
            }
            "tool_execution_start" -> {
                val toolId = event.str("toolCallId") ?: return
                val name = event.str("toolName").orEmpty()
                _state.update { it.copy(liveTools = it.liveTools + (toolId to LiveTool(toolId, name, ""))) }
                setStatus("Running $name…")
                // An Agent tool call dispatches a subagent: refresh the bar.
                if (name == "Agent") refreshSubagents()
            }
            "tool_execution_update" -> {
                val toolId = event.str("toolCallId") ?: return
                if (event.str("toolName") == AskUserQuestion.TOOL_NAME) {
                    AskUserQuestion.parsePending(toolId, event.obj("partialResult")?.obj("details"))?.let(::onQuestionPending)
                }
                // Coalesced like token deltas: a verbose bash command emits hundreds of updates per second.
                pendingToolUpdates[toolId] = event
                scheduleFlush()
            }
            "tool_execution_end" -> {
                val toolId = event.str("toolCallId") ?: return
                val toolName = event.str("toolName") ?: _state.value.liveTools[toolId]?.name
                pendingToolUpdates.remove(toolId)
                _state.update {
                    it.copy(
                        liveTools = it.liveTools - toolId,
                        questions = it.questions.filterNot { question -> question.toolCallId == toolId },
                        askForms = it.askForms - toolId,
                    )
                }
                if (_state.value.liveTools.isEmpty()) setStatus("Waiting for model…")
                // The tool result is appended to the context: estimate grew.
                viewModelScope.launch { reconcile(id) }
                // An Agent tool call finishing means a subagent settled: refresh the bar.
                if (toolName == "Agent") refreshSubagents()
            }
            "agent_end" -> viewModelScope.launch { refreshSession(id) } // not final: retries/queues may follow
            "agent_settled" -> {
                sdkActive = false
                if (!promptPending) settle(id)
            }
            "prompt_done" -> {
                promptPending = false
                if (!sdkActive) settle(id) else viewModelScope.launch { refreshSession(id) }
            }
            "prompt_error" -> _state.update { it.copy(error = event.str("errorMessage") ?: "Prompt failed") }
            "extension_error" -> _state.update { it.copy(error = "Extension error: ${event.str("error")}") }
            "queue_update" -> _state.update {
                it.copy(
                    queued = (event.arr("steering").strings() + event.arr("followUp").strings())
                        .map(AttachmentPrefix::display),
                )
            }
            "auto_retry_start" -> setStatus(
                "Retrying (${event.int("attempt") ?: "?"}/${event.int("maxAttempts") ?: "?"}): ${event.str("errorMessage").orEmpty()}",
            )
            "auto_retry_end" -> setStatus("Waiting for model…")
            "compaction_start", "auto_compaction_start" -> {
                _state.update { it.copy(compactResult = null) }
                setStatus("Compacting context…")
            }
            "compaction_end", "auto_compaction_end" -> {
                val error = event.str("errorMessage")
                if (error != null) {
                    _state.update { it.copy(error = "Compaction failed: $error") }
                } else if (event.bool("aborted") != true) {
                    showCompactResult(event.obj("result"), event.str("reason") ?: "auto")
                    viewModelScope.launch {
                        refreshSession(id)
                        reconcile(id) // context shrank; the indicator reads null until the next usage
                    }
                }
                setStatus("Waiting for model…")
            }
            "extension_ui_request" -> onExtensionRequest(event)
            "extension_ui_closed" -> _state.update {
                if (it.dialog?.id == event.str("id")) it.copy(dialog = null) else it
            }
            "session_info_changed" -> event.str("name")?.let { name -> _state.update { it.copy(title = name) } }
            "thinking_level_changed" -> event.str("level")?.let { level -> _state.update { it.copy(thinkingLevel = level) } }
            "startup_error" -> Unit // handled by the event loop
        }
    }

    private fun onMessageEnd(message: JsonObject?) {
        message ?: return
        val loaded = LoadedMessage("live-${localCounter++}", null, message)
        when (message.str("role")) {
            "user" -> {
                // Identity-based, like the web client: extensions may rewrite the
                // delivered text (e.g. the timestamp prefix), so matching the
                // optimistic bubble by text would never succeed. Replace the
                // still-adjacent optimistic bubble; later same-text deliveries
                // (steering/follow-up) append as normal.
                val last = messages.lastOrNull()
                if (last != null && last.key == optimisticKey) {
                    optimisticKey = null
                    messages = messages.dropLast(1) + loaded
                } else {
                    messages = messages + loaded
                }
            }
            "assistant" -> {
                assembler.clear()
                cancelFlush()
                messages = messages + loaded
                _state.update { it.copy(streaming = null) }
                setStatus("Waiting for model…")
            }
            else -> messages = messages + loaded
        }
        publishMessages()
    }

    private fun onExtensionRequest(event: JsonObject) {
        val id = event.str("id") ?: return
        when (val method = event.str("method")) {
            "select", "confirm", "input", "editor" -> _state.update {
                it.copy(
                    dialog = ExtensionDialog(
                        id = id,
                        method = method,
                        title = event.str("title").orEmpty(),
                        message = event.str("message"),
                        options = event.arr("options").strings(),
                        prefill = event.str("prefill"),
                        placeholder = event.str("placeholder"),
                        expiresAt = event.long("expiresAt"),
                    ),
                )
            }
            "notify" -> _state.update { it.copy(notice = event.str("message")) }
            "setTitle" -> event.str("title")?.let { title -> _state.update { it.copy(title = title) } }
            else -> Unit // status/widget/custom panels: not in this client yet
        }
    }

    // endregion

    // region publishing

    /**
     * Coalesces token deltas into at most [STREAM_FLUSH_MS]-spaced UI updates. The
     * timer exists only while a delta is waiting: no periodic wakeups when idle.
     */
    private fun scheduleFlush() {
        if (flushJob?.isActive == true) return
        flushJob = viewModelScope.launch {
            delay(STREAM_FLUSH_MS)
            flushJob = null
            publishToolUpdates()
            publishStreaming()
        }
    }

    private fun cancelFlush() {
        flushJob?.cancel()
        flushJob = null
    }

    private fun publishToolUpdates() {
        if (pendingToolUpdates.isEmpty()) return
        val updates = pendingToolUpdates.toMap()
        pendingToolUpdates.clear()
        _state.update { state ->
            var tools = state.liveTools
            for ((toolId, event) in updates) {
                val tool = tools[toolId] ?: LiveTool(toolId, event.str("toolName").orEmpty(), "")
                tools = tools + (toolId to tool.copy(output = Messages.contentText(event.obj("partialResult")?.get("content"))))
            }
            state.copy(liveTools = tools)
        }
    }

    private fun publishStreaming() {
        val streaming = if (assembler.active) {
            ChatItem.Assistant("streaming", null, assembler.blocks(), null, null, streaming = true)
        } else null
        _state.update { it.copy(streaming = streaming) }
    }

    private fun publishMessages() {
        val items = messages.mapNotNull(Messages::item)
        val results = Messages.toolResults(messages)
        _state.update { it.copy(items = items, toolResults = results) }
    }

    // endregion

    private suspend fun runCatchingApi(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(error = e.message ?: e.toString()) }
        }
    }

    private fun modelRef(json: JsonObject, idKey: String): ModelRef? {
        val provider = json.str("provider") ?: return null
        val id = json.str(idKey) ?: return null
        return ModelRef(provider, id)
    }

    private fun JsonObjectBuilder.putImage(image: ImagePayload) {
        put("type", "image")
        put("data", image.data)
        put("mimeType", image.mimeType)
    }

    // GET /api/sessions/[id] hands the whole first message: an attachment prefix gives way to the text after it.
    private fun titleOf(info: JsonObject): String =
        info.str("name")?.takeIf { it.isNotBlank() }
            ?: info.str("firstMessage")?.takeUnless { it == "(no messages)" }
                ?.let { SlashDisplay.display(AttachmentPrefix.display(it)) }
            ?: "New session"
}
