# Android client and its fork-only server routes

The native client (`android/`, Kotlin + Jetpack Compose) is a fork addition: a standalone app that
talks to the same HTTP + SSE API. Its **Text to speech ("Listen")** has a web counterpart sharing
its sanitizer and its `/v1/audio/speech` request — see [speech.md](speech.md); the Android side
keeps the native bits the web has no equivalent for (Media3 `MediaSessionService`, background and
screen-off playback, audio focus). `android/README.md` is the source of truth for its features, build
and install steps. The web client is unchanged by these routes — every fork-only parameter is
opt-in, so an older server simply ignores it and a newer one behaves as before without them.

## Running-state stream (`lib/run-status-stream.ts`)
- `GET /api/agent/running/events` sends the poll's shared fields — `sessionListVersion`,
  `runningSessionIds`, `completionNotificationSuppressedSessionIds` — with `waitingSessionIds` in
  place of `awaitingInputSessionIds`, on connect, then again **only when it changes**, detected by
  an in-memory check once a second. The poll's `serverNow`, `sessionUiStateRevision` and
  `subagentsActiveSessionIds` are not in the snapshot. The app does not poll; the web client keeps
  its own 2.5 s polling of `/api/agent/running`.
- Since the v0.11.1 merge the field comes from upstream's `getAwaitingInputRpcSessionIds()` (the name
  stays for installed APKs): a session counts only while its run is **live** and a dialog is open —
  select/confirm/input/editor, a `custom` overlay not yet closed, or a pending native
  `ask_user_question` (`hasOpenQuestion`, `lib/ask-user-extension.ts`). The fork's own
  `BLOCKING_DIALOG_METHODS` list was dropped, so two things changed at once:
  - `custom` overlays count now. The app cannot show or settle one (`ChatViewModel.kt` reads only
    select/confirm/input/editor), yet `RunWatcherService` still notifies for them — accepted on
    purpose: the notification only says "Waiting for your input." (`Notifications.kt`) — the app
    cannot settle such an overlay, and opening the chat shows nothing for it.
  - `isAwaitingInput()` gates on `isRunning()` where the fork's `getWaitingRpcSessionIds()` used
    `isAlive()`, so **any** dialog parked on an alive-but-idle wrapper (not just `custom`) drops out
    of the set, and the app cancels the notification for it. Upstream's own
    `lib/rpc-manager-extension-ui.test.mjs` asserts this; `app/api/agent/running-events-route.test.mjs`
    pins the field name to upstream's producer.
- The app refuses to start against a server without this route, so keep it when merging upstream.
- `RunStatus.snapshot` has three collectors: the session list, `RunWatcherService`, and the chat's
  subagent bar. The chat subscribes only while its bar has an **active** row
  (`ChatViewModel.watchRunState`, gated with `distinctUntilChanged` + `collectLatest`), so a bar of
  finished runs does not hold the stream open and the server's 1 s in-memory check with it. One
  connection still serves all of them: a second collector is no second request.

## Per-request trimming for runs
- `GET /api/agent/[id]?lite=1` (`lib/agent-state-lite.ts`) leaves out `systemPrompt`: it carries
  every context file (43 KB on this repository), the app never shows it, and it reconciles around
  every turn.
- `GET /api/agent/[id]/events?toolUpdates=tail` (`ClientAgentEventOptions` in
  `lib/agent-event-wire.ts`) cuts the text of each `tool_execution_update` to its last 16 lines,
  8000 characters at most: bash resends its whole accumulated output with every update (3.7 MB for
  one verbose command). `tool_execution_end` is never tailed and carries only `toolCallId`,
  `toolName`, `isError` and `durationMs` — the complete result reaches the app as the tool result
  message that follows, which is what keeps its tool rows correct.
  The tail is applied inside upstream's `toClientToolExecutionEvent()` after the nested-call drop,
  the codemode cap and the coalescing, so upstream's slimming rules and the tail compose.
- Upstream's own wire slimming (v0.12.0, #1176) sends a non-assistant `message_start` as
  `{ type, message: { role } }` only — an image `read` used to go out twice, once in the start
  snapshot and again in `message_end`. The app is unaffected: `ChatViewModel` opens the streaming
  assembler only when `message.role == "assistant"`, and an assistant start still carries the
  whole snapshot. `lib/agent-event-wire.test.mjs` pins both forms next to the fork's tail tests.

## Material 3 in this app (`compose-bom 2025.10.01`)
- `OutlinedTextField(singleLine = true)` constrains the typed value only: a long placeholder still
  wraps and makes the field two lines tall. Keep placeholders short and give the placeholder `Text`
  its style — this version has no `placeholderTextStyle` argument.
- `ModalBottomSheet` has no `skipPartiallyExpanded` argument: pass
  `sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)`. A sheet whose footer
  must stay above the keyboard needs the list weighted (`weight(1f, fill = false)` so it shrinks to
  its rows when few match), not a fixed `heightIn` — a fixed height gets clipped once the keyboard
  takes its space.

## Chat size (`ScaledUi` in `ui/theme/Theme.kt`)
Settings › "Chat size" (DataStore key still `chat_font_scale`, 0.5–1.5) scales the whole chat
screen: `MainActivity` wraps `ChatScreen` in `ScaledUi(scale)`, which provides a `LocalDensity`
with `density × scale`, so every dp and sp inside shrinks together. Write chat sizes as plain
dp/sp; never multiply them by the scale. sp→dp is delegated to the display density, so Android 14's
nonlinear font scaling still applies.
- `Dialog`, `ModalBottomSheet`, `DropdownMenu` and `Popup` compose in a window of their own, which
  provides the display density again. Wrap their content in `KeepUiScale` (it reads `LocalUiScale`,
  which does cross into the window). What is set on the component itself — shape, container
  padding, `Modifier.width` — stays at display size, so a fixed menu width goes on a `Box` inside.
- `LocalConfiguration.screenWidthDp/HeightDp` are display dp and no longer match the scaled dp:
  read `screenSizeDp()`.
- At 150 % the screen is about 274 dp wide: rows that must fit one line (the message footer) are
  `FlowRow`s.

## Session list paging (`lib/session-list-page.ts`)
A response of ~7 MB on a machine with 2 000 sessions, most of it first messages.
- `GET /api/sessions?perProject=N` answers with `projects` (key, root, total, most recent activity,
  and a window of N top-level sessions each; subagent runs are left out) instead of `sessions`.
  `project=<key>&offset=K` pages one project.
- Every project comes back in one response, only the session windows are cut — so the app's
  new-session sheet lists `projects` roots with its own filter (`SessionsScreen.kt`) and needs no
  extra request. `recentCwds` was dropped at the v0.11.1 merge: no installed APK read it any more.
- `recentHours=H` stops each first window at the sessions active in the last H hours (server clock)
  and adds their count as `recent`, which the app shows by default. Projects with `recent: 0` still
  come back, with an empty window, and the app folds them under "Older projects".
- `ids=a,b` keeps only those sessions (notification titles). `firstMessageChars=N` shortens first
  messages after collapsing a skill expansion to its `/skill:` command — but since v0.12.0 upstream
  pre-cuts every catalog row's first message to **500 code units** in `catalogFirstMessage()`
  (`lib/session-reader.ts`, called from `mapScannedSession` and by `lib/rpc-manager.ts`) *before* the fork's
  trim runs, so `N` above 500 cannot recover text the catalog dropped. The app asks 200 for windows
  and 80 for notification titles, so nothing is lost today; raising a request past 500 needs
  upstream's cut lifted first. `app/api/sessions/detail-route-fork.test.mjs` pins the ceiling.
- The app treats a response without `projects` as an outdated server.

## New-session folder browser (`ui/sessions/FolderBrowser*.kt`)
A folder that is no project yet is picked on the new-session sheet's second page ("Other
folder"), which browses the server through upstream's own `/api/cwd/browse` — the route the web's
`components/DirectoryPicker.tsx` uses; nothing fork-only is involved, so a merge that changes the
route's shape (`path`, `parentPath`, `directories`, `drives` on a Windows server asked for no
path) changes the app too. `FolderBrowserTest` pins the parsing and the breadcrumb.
- **The commit point is "Start here"**, as the web's "Select this folder": it posts the folder on
  screen to `/api/cwd/validate`, which also calls `allowFileRoot()` — a cwd that skipped it would
  not open in the files screen. "New folder" opens the created folder rather than choosing it,
  as on the web. While the path field is open both are disabled, the web's `hasUncommittedPath`
  rule: the folder on screen is not the one typed, and a refused path stays in the field with the
  reason under the list. The field uses the URI keyboard (`/` on its first layer).
- **The breadcrumb is built in the app** (`FolderBrowser.crumbs`) from the path alone: the route
  answers only the immediate `parentPath`. On a Windows server it starts at "Drives" (the route
  without `path`), then the drive; a UNC `\\server\share` is its own root.
- **Dot folders are folded** under "Show N hidden folders": the route lists them, sorted first
  by Node's `localeCompare`, and in a home directory they pushed the real folders off the first
  screen. The web picker lists everything; this is the app's deviation.
- **The state lives in `SessionsViewModel.folders`**, so the next "Other folder" opens where the
  last one was left (fetched again; the server's home when that folder is gone), the way the web
  starts its picker from the last custom path. Memory only, unlike the web's localStorage: a
  restarted app opens at the home again. The sheet's own `browsing` flag is
  `rememberSaveable`, so a reopened sheet starts on the projects page.
- **Back inside the sheet** goes through a `BackHandler` composed inside `ModalBottomSheet`'s
  content: it closes the path or new-folder field first, then returns to the projects page;
  only Back on the projects page dismisses the sheet.

## Composer attachments (`lib/session-attachments.ts`, `lib/attachment-prefix.ts`)
The composer's paperclip offers three sources: **Take photo** (the camera app through
`TakePicture`, writing into the FileProvider's `cache/camera/`), **Photo gallery** (the system
photo picker) and **Document** (`OpenMultipleDocuments`, any type). Photos stay prompt images on
the existing path (`ImageAttachments`: compression, EXIF, limits). Documents take the fork route
`POST /api/sessions/[id]/attachments`, and the prompt only names them.
- **Where they land:** `<agentDir>/pi-web-attachments/<session id>/<6 hex>_<safe name>` (admin's
  choice, 2026-11-09): beside pi's sessions and the other `pi-web-*` files, out of the project and
  its git tree, and not in `/tmp`, which is a tmpfs on the admin's machine (gone at reboot, so old
  chats would name missing files). The 6 hex are `randomUUID()`'s first characters, drawn again
  when taken (`wx`); the safe name keeps letters, digits, `.`, `_`, `-`. Folder 0700, files 0600.
  The route answers for a live wrapper too: a chat's first send runs `ensure_session` and uploads
  before pi has written the session file.
- **The prompt prefix** is a contract on both sides — `lib/attachment-prefix.ts` and
  `data/AttachmentPrefix.kt` build and split the same text, and `AttachmentPrefixTest` and
  `lib/attachment-prefix.test.mjs` pin the same expected string:
  `Attachments from the user (you should probably read them; Pi saved them in <dir>):`, one
  `- <path> (original name: <name>)` line per file, then `\n\n---\n\n` and what the user typed (no
  separator when they typed nothing). A name's control characters become spaces, so a line
  stays a line.
- **What reads it back:** the app's user bubble shows a chip per file (tap: the file viewer
  with `?sessionId=`, which reads a path outside the roots because the user message names it —
  [files-and-access.md](files-and-access.md)) and the text after the prefix; copy and Edit from
  here use that text. `catalogFirstMessage()` — upstream's cut carrying the fork's prefix-strip —
  strips the prefix (the list row shows the
  typed text, or the file names for files alone; without it 500 code units of paths filled the
  row's budget), and so does the app's chat title, which `GET /api/sessions/[id]` hands whole.
  The web bubble still shows the raw prefix: rendering it there is a later step.
- **An extension may put text before the prefix.** pi stores the prompt after the extensions'
  `input` handlers, and the admin's timestamp extension puts a `⏱` timestamp in front of every
  prompt, so a split anchored at the start found nothing and the bubble showed the raw list.
  Both sides look for the header anywhere (its first occurrence) and keep what precedes it as
  the *lead*, shown before the typed text in the bubble, the list row and the title, as such a
  message reads without attachments.
- **Upload at send time**, after `ensure_session`: a document picked in a chat with no session
  yet has nowhere to go, and nothing is left on the server for a draft dropped unsent. The app
  keeps a private copy in `cache/attachments/` from pick to delivery, so a failed send puts the
  files back in the composer after the picker's read grant has lapsed; copies a killed process
  left go after a day. A failure before the prompt is sent is always a rejection (text and files
  come back); the already-uploaded copies of a failed send stay until the session is deleted.
- **Deleted with the session:** `deleteSessions()` removes each deleted id's folder (best
  effort, after the files). A Fork copies the parent's messages, so a fork of a deleted session
  names files that are gone.
- **A slash command with attachments is a prompt**, as with images, and the prefix in front
  keeps pi from expanding `/skill:` or a prompt template in it.
- **The composer's dropdowns open once the keyboard is down** (`rememberAfterKeyboard`, the
  paperclip and the thinking chip). A dropdown is a focusable popup: opened over the keyboard,
  it takes focus from the text field, the keyboard closes while the menu shows, and the menu
  jumps down with the composer. A non-focusable popup keeps the keyboard but lets the tap that
  dismisses it through to what lies below (it opened a bubble's image), so the tap hides the
  keyboard and the menu opens when the IME inset reaches 0 (about 300 ms; 1 s at most).

## Voice dictation (`data/AsrClient.kt`)
Long-press the send button to dictate against the Nemotron streaming ASR server (`start`, then
`audio` frames, then `stop`; the server flushes and answers `done`). Two ordering rules are
load-bearing — both were learned from the same failure:
- **The microphone opens on the server's `ready`, never before.** OkHttp flushes frames enqueued
during the handshake right before `onOpen` runs (`RealWebSocket.initReaderAndWriter` then the
listener), so a mic opened at `start()` put an `audio` frame on the wire before our own `start`.
The server answers that with a fatal `No active session. Send 'start' first.`, which the client
surfaces and closes on — dictation died before the first syllable. Routing over NetBird (higher
handshake latency than loopback, so the first 100 ms block always landed in that window) made it
reproducible: 19 of 25 phone sessions in the journal died that way, none of 58 loopback ones.
- **`cancel()` sends no `stop`** when `ready` never arrived: a `stop` with no session is the same
out-of-order message. Once `ready` came, `cancel()` delegates to `stop()`, so a release that
arrives late still keeps the flushed transcript.

The composer's red halo reads `state.dictating`, which `ChatViewModel.startDictation` sets in
`onReady` — so the halo means "the server accepts audio, speak now", not "a finger is down".
A release before `ready` runs `onVoiceCancel` → `cancelDictation()`, which drops socket and mic
with nothing recorded.

## Session search (`lib/session-find.ts`)
`GET /api/sessions/find?q=&project=&sort=recent|relevance&limit=` searches every session the way
pi's `/resume` selector does; the app's list has a search mode on top of it
(`ui/sessions/SessionSearch*.kt`). The web sidebar keeps upstream's literal
`/api/sessions/search`.
- **pi's matcher, not a copy.** `parseSearchQuery` / `matchSession` live in the SDK's
  `dist/modes/interactive/components/session-selector-search.js`, which the package does not
  export; it is imported by file URL from the SDK pi-web resolves (as `lib/pi-sdk-internals.ts`
  does for MCP). A query means what it means in the TUI and follows pi's changes (1.5 already
  replaced 1.2's fuzzy-over-everything with tiers: name, then exact text, then scattered letters of
  the name or cwd only). An upgrade that moves or renames the module turns the route into a 503
  with the reason; `lib/session-find.test.mjs` pins the exports and compares the order with pi's own
  `filterAndSortSessions` over `SessionManager.listAll()` of the same files.
- **The text** is what pi's `SessionManager` puts in `allMessagesText`: the user and assistant
  text blocks of every entry of the file (all branches, no thinking, tool calls or tool
  results), blocks and messages joined with a space; the test compares the two. The name comes
  from the catalogue. Side chats are left out (each copies its parent's text); subagent runs are
  searched and labelled `subagent · <profile>` in the app.
- **Sort:** `relevance` is the default, because the TUI's default Threaded sort ranks by score
  as soon as there is a query; `recent` keeps the catalogue's newest-first order and stops
  reading after `limit + 1` hits. `limit` is 50 by default, 200 at most; `hasMore` says there
  are others. The app pages 50 at a time up to 200, then says to refine the query.
- **Cost:** files are read 8 at a time with a 10 s budget (`truncated` with `scanned` / `total`
  when it runs out). The extracted text stays in a process-wide cache of 32 M characters, keyed
  by path, size and mtime, so typing a longer query does not reread every file; on 76 fixture
  sessions a cold search took ~0.5 s and a warm one ~20 ms.
- **`re:` runs the user's pattern on the server's event loop.** JavaScript has no regex
  timeout, so a catastrophic pattern over a long transcript stalls pi-web until it finishes.
  Accepted: only someone who can already use the server can search, as the TUI runs the same
  pattern on the user's own machine; the query is capped at 200 characters. An invalid pattern is
  `queryError` with pi's message, and nothing matches, as in the TUI.
- **Where the hit is** is pi-web's own addition: the first message block where a phrase, a
  literal word or the regex occurs, in query order (`snippet`: entry id, block index, 80
  characters each side), and the hit in the name (`nameMatch`). A word pi matched only as
  scattered letters has no snippet, and neither do hits pi found in the session's id or cwd or a
  phrase spanning message boundaries — `locatorPatterns()` searches the name and each message
  block's own text only. The app marks the title instead of repeating a snippet that
  is the title (an unnamed session's first message).
- **Opening at the hit** (web: ChatWindow's `searchTarget`, which loads one extra page of 200 and
  then gives up): the chat route takes `entry`, and `ChatViewModel.locate()` keeps the loading row
  up while it pages `context?before=&tail=200` until the entry is a message of the list (a message's
  item key is its entry id), at most 10 pages. It then publishes the list, the end of loading and
  `jumpTo` in one update; `ChatScreen` hands the index to `BottomFollow.jumpTo()`, which detaches
  the follow (or it would pull the list back to its end) and scrolls, and the row is marked with
  the muted fill for about 2.5 s. Not found (another branch, before a compaction, further back than
  10 pages) opens at the end with a notice. The jump scrolls to the message's top, not to the text
  block inside it.
- **A reload keeps the older pages** (`Messages.olderThanSnapshot`): `refreshSession` replaced the
  list with the branch's last 50 entries, so coming back to the screen (`onForeground` reloads) cut
  away a jump's pages, and "Load earlier"'s, with the message on screen. When the snapshot's first
  entry is already loaded, everything before it is one of its ancestors and stays, with the old
  `oldestEntryId` and `hasMore`; a snapshot starting elsewhere (a compaction summary, another
  branch) keeps nothing, as before.
- **In the app** the search lives in `SessionsViewModel` (`SessionSearch`), so Back from a result's
  chat finds it as it was left; Back from the search closes and forgets it. The project chip lists
  the paged list's projects (its `key` is the route's `project`), the sort switch is the file
  viewer's segmented control, the hint line is the TUI's own words, reordered
  (`"phrase" exact · re:<pattern> regex` against the TUI's `re:<pattern> regex · "phrase" exact`),
  and the mark is the muted fill, never the accent.

## Subagent runs
`GET /api/sessions/[id]/subagents` lists a session's subagent runs for the app's session view.

On the client the bar above the composer (`SubagentBar` in `ui/chat/ChatScreen.kt`) starts **closed**
and never expands itself when a run starts — `rememberSaveable { mutableStateOf(false) }`, so the
header's toggle survives Back from a child's chat and a new session entry starts closed again. The
web opens `AgentSessionPanel` from a button, so closed-by-default is parity: do not "restore" the
old always-expanded bar when merging upstream. The header carries the count, `N running` and
`N waiting`, which is what makes a collapsed bar enough.

A row whose run is parked on a blocking extension dialog — the permission gate asks in the child's
own chat, which the row opens on tap — shows the orange dot and `waiting` where it would say the
accent dot and `running` (`Subagents.isWaiting` / `Subagents.statusLabel`, `t.warning`, like a
waiting row in the session list). Nothing is fetched for it: the set is the same `waitingSessionIds`
the notifications use, `getAwaitingInputRpcSessionIds()` of `lib/rpc-manager.ts`, and a subagent's
wrapper is registered under its **own** session id (`registerRpcWrapper`, from the subagent
controller's `registerSession`), so the child's dialog lands in the server-wide set. Only an active
row can turn orange — that set is a subset of the running wrappers, so a stale id on a finished row
keeps its done icon. `Subagents.order` puts a waiting row above the running ones (newest first
within each group), and the header counts a parked run as waiting rather than running, so its words
match the rows' words.

## Extension dialog mirrors the fork's web layout
The app renders the extension dialog **inline in the composer slot**, replacing the input bar — not
upstream's non-blocking overlay (`android/app/src/main/java/app/pimobile/ui/chat/ChatScreen.kt`).
See [chat-ui.md](chat-ui.md). Do not "fix" either side back to the upstream overlay when merging.

## Native `ask_user_question` dialog
The app answers pi-web's own `ask_user_question` (see [tools.md](tools.md)). It has its own
dialog, not the extension dialog's generic select and input requests.
- **Pending:** the questions come from the call's `tool_execution_update`:
  `details: { kind: "pi-web-ask-user-pending", questions }`. `ChatViewModel` keeps
  `questions` (oldest first) and an `AskForm` per tool call id. The wrapper replays the latest
  update on reconnect, so going to the background clears only the list and the forms survive.
  `tool_execution_end` removes both. An idle run (`markIdle`) clears both.
- **Answering:** `answer_question` goes through `api.command`. A refusal (non-2xx) unlocks the form
  and shows the server's message. Success keeps the form locked ("Sending…") until the end event
  closes it. `data/AskUserQuestion.kt` builds the command. On a single-choice question own text
  replaces the option, because the server takes exactly one of the two. Questions left blank are
  left out of it (the model reads them as `unanswered:`), so Submit works with gaps when there are
  several questions; a lone question still needs its answer, as on the web.
- **Placement:** the dialog takes the composer slot before an extension dialog
  (`ChatScreen.kt` bottom bar).
- **Back collapses the dialog to its pill.** It does not decline: a phone's Back gesture is too
  easy to make by accident with a half-filled questionnaire. The web declines on Esc, as its
  extension dialog does.
- **Monochrome, like the rest of the app** (admin's call after the first version used the accent
  for chips, tabs, radio buttons and chosen rows). The tabs are the files screen's `TabLabel` (a
  label over a 2 dp line in `text`), headers are neutral mono chips (`muted` fill), a chosen row
  takes `muted` with a `borderStrong` line and a filled `primary` mark (circle or box) instead of
  Material's `RadioButton`/`Checkbox`. Only the collapsed pill keeps the accent dot and border,
  because the extension dialog's pill has them.
- **Previews:** single-choice only, for the chosen row (the first option before a choice; no hover
  on a phone); a row without one shows "No preview available", never another option's. A preview with a code fence goes through `Markdown`; plain
  text goes through `CodeBlock` and keeps its spacing, scrolling sideways for ASCII mockups.
- **History:** a finished call with questionnaire `details` renders as `AskUserSummaryCard`.
  Results without them (a refused call's `error`, a Stop) keep the generic tool card.
- `AskUserQuestionTest` pins the contract on the JVM.

## Tests
## Semantics since v0.12.2
- Provider signature fields (`thinkingSignature`, `textSignature`, `thoughtSignature`) are stripped
  from what reaches the client (`lib/message-signatures.ts`, on the SSE wire, in `lib/session-reader.ts`
  and `lib/project-tree.ts`). A Kotlin model that read them optionally keeps working; nothing sends
  them again.
- The fork-only contracts are untouched by this range: `?lite=1`, `?toolUpdates=tail`, the paged
  session list, `/api/agent/running/events`, `/api/sessions/[id]/subagents`, and `waitingSessionIds`
  still meaning "awaiting an extension answer".
- `POST /api/sessions/stats` and `GET /api/cache-miss-notices` are the web UI's own (the agent
  switcher's totals and the transcript notices). The app reads neither; its usage numbers stay on
  the context pages it already fetches.

`android/` has its own Gradle test task (105 at the v0.9.3 baseline, grown since — about 200 `@Test`
methods now). Run it after changing a
route contract the app depends on.
