# Pi Web - Development Notes

## Quick Start

```bash
npm run dev   # port 30141
```

Typecheck: `node_modules/.bin/tsc --noEmit` · Lint: `npm run lint`

**Never run `next build` during dev**: it pollutes `.next/` and breaks `npm run dev`.

### Dev server troubleshooting

- First run `lsof -nP -iTCP:30141 -sTCP:LISTEN` and reuse a healthy Pi Web process. A second `next dev` on another port is no workaround: both contend for `.next/dev/lock`.
- A browser-only `Module ... factory is not available` overlay usually means that tab has a stale Turbopack/HMR graph, not a broken server or source. Use the browser's explicit reload, then compare the server log and a direct HTTP/API request.
- Restart only when the failure reproduces from a fresh page and the server-side checks fail too: stop that exact dev process gracefully, move `.next` into a `mktemp -d` backup, restart with `npm run dev`.
- Never fall back to `next dev --webpack`: the dev graph can fail on `undici` imports such as `node:console`. Development uses Turbopack.
- `next dev` may append a generated `BEGIN:nextjs-agent-rules` block to `AGENTS.md`. It is tooling output: check `git status` and keep it out of unrelated commits.

### Upgrading pi

The published pi-web ships no lockfile, so its dependencies resolve afresh on install, and pi up to 1.2.0 linked its own packages with `^` ranges. Install every `@earendil-works/*` package the tree holds, the SDK's own dependencies included (`pi-codemode`, `pi-mcp`, `pi-telemetry`, …), with `npm install --save-exact`, so npm reuses those exact versions for the SDK's ranges. `lib/pi-packages.test.mjs` fails on any pi package that is not pinned that way.

---

## Architecture

- **Browsing** (read-only, no AgentSession): `GET /api/sessions` lists `~/.pi/agent/sessions/`; `GET /api/sessions/[id]` reads the `.jsonl` through SDK `SessionManager` helpers and `lib/session-reader.ts`, or an open wrapper's in-memory `SessionManager`. `GET /api/agent/running` snapshots the running ids.
- **Sending**: `POST /api/agent/[id]` → `startRpcSession()` (`lib/rpc-manager.ts`) creates the AgentSession in-process (`createAgentSessionFromServices()`); `session.send(cmd)` → `session.prompt()`.
- **Events**: `GET /api/agent/[id]/events` streams SSE `data: {...}` from `session.onEvent()`, fed by `session.subscribe()`.
- **Product scope**: a light web wrapper around pi, not an IDE or a platform of its own. Before adding a feature, check the out-of-scope list in [CONTRIBUTING.md](CONTRIBUTING.md).
- **Extension compatibility (principle)**: extensions written for the pi CLI must behave the same here. Fix display problems in the web client; never add pi-web-only options or fields to the extension API (`ctx.ui.*` options, `extension_ui_request`). pi's TUI (`node_modules/@earendil-works/pi-tui`) is the reference for what an extension asking for something means.

## UI Copy

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

## Bug Fixes

Fix a bug at its cause, reasoning from first principles and established best practice. Do not patch over the symptom.

---

## File Map

Each route's methods and parameters, and the files the topic notes rely on; code not
mapped here is found by name (`ls lib components hooks`) and through those notes' file
lists.

```
app/
  manifest.webmanifest/route.ts  GET the PWA manifest (upstream moved app/manifest.ts into this route at v0.15.0)
app/api/
  sessions/route.ts                GET list all sessions (?perProject=&project=&offset=&recentHours=&ids=&firstMessageChars= trim the response per project window — fork additions, Android client)
  sessions/[id]/route.ts           GET/PATCH/DELETE a session
  sessions/[id]/context/route.ts   GET ?leafId=&tail=&before= a page of a leaf's context (tail defaults to 50; before pages upward; leafId defaults to pi's leaf, named in the reply)
  sessions/[id]/export/route.ts    GET exported HTML
  sessions/[id]/fork/route.ts      POST copy the session's current branch into a new session, or { side: true } a side chat (never starts an AgentSession)
  sessions/delete/route.ts         POST { ids } delete sessions and their subagents (a project's Delete all sessions); running ones kept
  sessions/stats/route.ts          POST { ids } each session's tokens, cost, tool calls, active time (the agent switcher's rows)
  sessions/[id]/state/route.ts     GET live wrapper state while running
  sessions/ui-state/route.ts       GET/POST sidebar pins, archive, project order and names, read times (set, restore, pin-project, add-projects, move-project, rename-project, read)
  sessions/[id]/subagents/route.ts GET a session's subagent runs (fork addition, Android client)
  sessions/[id]/attachments/route.ts POST multipart documents into <agentDir>/pi-web-attachments/<id>/ (fork addition, Android client — `lib/session-attachments.ts`)
  sessions/find/route.ts           GET ?q=&project=&sort=recent|relevance&limit= every session searched with pi's /resume rules, hit snippets (fork addition, Android client — `lib/session-find.ts`)
  edit-preview/route.ts            POST the pending diff of an edit/write tool call (fork addition — `lib/edit-preview.ts`)
  sessions/[id]/auto-name/route.ts POST generate a session title
  sessions/search/route.ts         GET session search
  agent/new/route.ts               POST { cwd, type: prompt|ensure_session (start only), message?, toolNames?, provider?, modelId?, thinkingLevel? }
  agent/[id]/route.ts              GET state (?lite=1 drops systemPrompt — fork addition, Android client; `?systemPrompt=0` is upstream's own form, #1306) | POST any command
  agent/[id]/events/route.ts       GET SSE stream (?toolUpdates=tail cuts tool progress to the output's tail — fork addition, Android client)
  agent/[id]/lease/route.ts        POST reset the selected session's idle timer (with or without its stream; never starts one); reply: running, awaitingInput, subagentsActive
  agent/running/route.ts           GET running + awaiting-input session ids, sidebar pins/archive revision, the server's clock
  agent/running/events/route.ts    GET SSE of running + waiting session ids, pushed on change (fork addition, Android client — `lib/run-status-stream.ts`)
  agent/debug/route.ts             GET ?session= the Debug panel's read-only snapshot: wrappers, streams, subagents, MCP, terminals, file watches
  auth/api-key/[provider]/route.ts POST/DELETE stored provider API key
  auth/login/[provider]/route.ts   GET OAuth/device-code SSE | POST manual code
  auth/logout/[provider]/route.ts  POST OAuth logout
  auth/providers/route.ts          GET OAuth and API-key provider lists
  cwd/validate/route.ts            POST validate/select a cwd
  cwd/browse/route.ts              GET browse any readable directory for the cwd picker | POST create child directory
  default-cwd/route.ts             POST create ~/pi-cwd/YYYYMMDD (local date)
  home/route.ts                    GET user home directory
  open-in-explorer/route.ts        GET availability | POST open a cwd in the OS file manager (loopback only)
  files/[...path]/route.ts         GET ?type=list|read|download|meta|preview|watch | POST ?type=upload|upload-check|allow-link
  file-index/route.ts              GET file list for @-mentions
  git/status/route.ts              GET changed files for a cwd
  git/diff/route.ts                GET diff of one changed file
  worktrees/route.ts               GET/POST/DELETE git worktrees
  terminal/route.ts                POST create a terminal session
  terminal/[id]/route.ts           GET { id, cwd } (404 once closed; stream at [id]/events) | POST input/resize | DELETE kill
  mcp/route.ts                     GET [?cwd=] Settings › MCP overview, files only | POST add/enable/disable/remove/undo/set-enabled/set-exposure/set-in-project/sign-out
  mcp/test/route.ts                POST { scope, name, cwd? } test one server once (entry read from its file)
  mcp/sign-in/route.ts             POST { scope, name, cwd? } start or join an OAuth sign-in
  mcp/sign-in/[flowId]/route.ts    GET flow state (polled) | POST { redirectUrl } | DELETE cancel
  project-trust/route.ts           GET trust status + project .pi/mcp.json servers (files only) | POST trust, rebuild the cwd's wrappers
  tools/settings/route.ts          GET/PUT defaultTools switches: PowerShell (Windows), built-in tools one by one (#1611), Code mode automatic/always; codemode.mode, codemode.inlineBudget
  cache-miss-notices/route.ts      GET/PUT pi's global showCacheMissNotices (Settings › General)
  models/route.ts                  GET ?cwd= { models, modelList, defaultModel, … }
  models/enabled/route.ts          GET/PUT enabledModels switches
  models/default/route.ts          PUT default model / reasoning level for new sessions
  models/refresh/route.ts          POST fetch provider catalogs from pi.dev on demand
  models-config/route.ts           GET/PUT ~/.pi/agent/models.json
  models-config/catalog/route.ts   GET models.dev pricing presets
  models-config/discover/route.ts  POST fetch a configured provider's upstream model list
  models-config/test/route.ts      POST test a configured model/provider
  plugins/route.ts                 GET/POST package plugin management
  plugins/check/route.ts           POST check plugin package updates
  skills/route.ts                  GET/PATCH loaded skills, disable-model-invocation
  skills/content/route.ts          GET one loaded skill's bounded Markdown source, or ?document= a Markdown file in its folder
  skills/install/route.ts          POST install skills via npx skills add
  skills/search/route.ts           POST skills.sh search
  subagents/settings/route.ts      GET/PUT built-in subagent switch and maxConcurrent
  ask-user/settings/route.ts       GET/PUT the native ask_user_question switch (fork addition — `lib/ask-user-settings.ts`)
  tts/route.ts                     GET whether the Listen speech server is configured | POST { text } one chunk's audio, fetched server-side and streamed back (fork addition — `lib/tts-settings.ts`)
  tts/settings/route.ts            GET/PUT the Listen speech server, model, voice and rewrite switch (Settings › General)
  web-auth/route.ts                GET status | POST login | DELETE logout (browser password)
  provider-usage/query/route.ts    POST provider usage quotas
  push/config/route.ts             GET VAPID public key
  push/subscribe/route.ts          POST register a push subscription
  app-update/route.ts              GET current vs latest published pi-web version

lib/
  agent-client.ts           typed fetch helper for /api/agent commands
  missing-cwd.ts            client-safe `reason: "cwd-missing"` refusal of a folder that no longer exists: error class, body fields, parsing
  debug-types.ts            client-safe shapes of the Debug panel: GET /api/agent/debug and the page's own snapshot
  debug-snapshot.ts         buildDebugSnapshot(): the debug route's synchronous field reads, each source guarded
  stream-client.ts          an event stream's reported address and "Chrome · macOS" label, for the Debug panel's connected pages and SSE titles only
  page-stream-registry.ts   open terminal and file-watch streams with their page (`?holder=`) and client, for the Debug panel's connected pages
  page-debug.ts             client: the page's id (`?holder=` of its streams), EventSources, visibility history, protocol and running-poll record (Debug panel)
  file-watch-registry.ts    open ?type=watch streams, counted on globalThis for the Debug panel
  startup-issues.ts         client-safe: what pi's TUI prints as a session starts (extension load errors and conflicts, warnings, session_start errors), as notices; the page shows each id once
  rpc-manager.ts            AgentSessionWrapper, registry, startRpcSession
  session-liveness.ts       session providers and 90 s leases: acquire, renew, hasActiveProvider
  session-reader.ts         SessionManager wrappers, path cache, buildSessionContext adapter
  session-list-scanner.ts   session-list metadata cache: incremental rescan, header fallback, checkSessionMembership for files written outside pi-web (reached from getSessionListVersion, so the fork's SSE and paging see it)
  session-search.ts         literal search of session files: 500 files, 30 hits, 3 s budget (side chats searchable too, #1689)
  session-search-hit.ts     client-safe: where a side chat's search hit opens — the parent's chat with the hit's tab (#1689)
  session-fork.ts           forkSessionBranch(): the sidebar's Fork, a leaf-branch copy on a fresh SessionManager named after its source, typed refusals; createSideSession(): the same copy as a side chat
  side-session.ts           a side chat's metadata entry, allowed tools, hidden boundary message, own entries for usage
  side-chat-client.ts       client: ask the fork route for a side chat, refusals as translated notices
  session-family.ts         one family's shape over the session list: relation kinds, isHiddenRelation (subagent or side), listSessionFamilies, the Agents badge
  session-tool-selection.ts readSessionToolSelection(): the parent's tool pin read over the whole file, so the side chat's copy carries it
  session-fork-name.ts      client-safe Fork naming: source title + " · " + 4 hex; splitting the suffix off for the row and toast
  session-delete.ts         deleteSessions(): session files with their subagents, re-parenting what stays, wrapper shutdown, pins/archive cleanup
  session-tree.ts           sidebar row model: pinned section, project groups and their order, archived predicate, virtual rows, drop targets
  session-ui-state.ts       pi-web-session-state.json (pins, archive, project order and names, read times): lock, atomic write, revision, corrupt backup
  atomic-file.ts            atomic write at 0600 through a temp file then rename, caller makes the dir
  session-ui-state-shared.ts client-safe types and rules of that state: request parsing, apply, undo snapshot
  unread-markers.ts         client-safe: this browser's unread markers dated on the server's clock, cleared by shared reads (readAt), the server-clock estimate
  user-attention.ts         client: whether someone is at the page (visible, focused, an input within 2 min; no pointer moves), and when that starts again
  sidebar-prefs.ts          per-browser sidebar tab, group expand choices, archive folds, pinned-section collapse, files-section fold, changed files as list or tree, folders found outside git
  browser-flag.ts           a per-browser localStorage flag, off unless saved on, never throws (minimap preview lock, Agents strip lock)
  agent-strip-lock.ts       the Agents strip's lock choice: the locked strip also shows on a parent holding subagents or side chats (#1681)
  minimap-preview-lock.ts   the minimap's preview lock choice over browser-flag (ChatMinimap remounts per session)
  sidebar-actions.ts        session row menu entries, a project group's name entries and rename request, fork refusal messages, delete-all requests
  session-links.ts          same-instance links: a session's (?session=<id>), a fresh composer's (?cwd=<dir>); the plain-click rule the sidebar keeps in the page
  new-session-context.ts    client-safe: what the project/worktree pickers show (project, worktrees, project list), lag-safe contextForCwd, the directory a group's + and Open in new tab use
  project-groups.ts         recent projects and their activity for the sidebar's project groups
  project-identity.ts       projectIdentityKey(): the grouping key for a path, win32 case-folded
  workspace-memory.ts       last open session per workspace in localStorage, keyed by project id
  panel-tab-order.ts        the panel's tab order (#1511): orderPanelTabs and movePanelTab behind the draggable tabs
  extension-dialog-fit.ts   a dialog's fitted width from the code blocks and tables that scroll sideways (#947) — the fork applies it inside the inline card, see docs/agents/chat-ui.md
  font-preferences.ts       Settings › General font family and weight choices, per browser (var(--font-ui) / --font-mono)
  chat-phase-label.ts       the running agent's phase label shown in the composer
  stream-token-rate.ts      where a reply's tokens/s measurement starts, kept across remounts
  turn-written-files.ts     the files a turn wrote, for the composer's written-files row
  message-display.ts        message grouping and thinking-preview rules shared by the chat and its tests
  turn-views.ts             final assistant message split into answer and process, cached copies
  notice-text.ts            extension notices split into prose and block-character art (#755)
  chat-scroll-position.ts   where the chat sits on load and when new messages arrive
  terminal-input.ts         terminal key and bracketed-paste encoding
  terminal-manager.ts       node-pty registry: create, write, resize, kill, bounded replay
  terminal-theme.ts         the terminal panel's own dark/light choice, beside the app theme
  ansi.ts                   ANSI escapes stripped from custom panel lines and tool output
  bash-output.ts            bash output file of a tool result: no-follow read under the temp root
  file-upload-client.ts     uploadFiles() with the conflict strategies of POST /api/files ?type=upload, shared by the explorer and chat drops
  normalize.ts              normalizeToolCalls(): file-format vs our toolCall field names
  message-keys.ts           client-safe React keys of chat messages: a run's messages keep theirs when the file is read again
  message-signatures.ts     provider thinking/text signatures stripped from the copies the browser reads
  idle-message-read.ts      reads for messages an extension sends while idle: one at a time after the reads under way; a tail read's entries after the window
  types.ts                  shared TypeScript types
  pi-types.ts               local structural types for pi SDK objects
  pi-sdk-internals.ts       loader for SDK modules the package does not export (MCP connection, config, OAuth)
  tool-presets.ts           PRESET_NONE/READ_ONLY/DEFAULT/FULL + getPresetFromTools()
  tool-preset-preference.ts browser-persisted default preset for fresh sessions
  tool-fields.ts            a tool call's arguments as flat rows: all of them or no table
  builtin-extensions.ts     codemode / tool-search / mcp built-ins, sandbox self-test, -builtin: switches
  codemode-settings.ts      Code mode automatic/always (+codemode in global defaultTools), codemode.mode and inlineBudget; project overrides
  codemode-view.ts          display helpers for codemode cards
  global-settings-file.ts   locked read-modify-write of global settings.json (SettingsManager's lock)
  regular-file.ts           readRegularFileText(): non-blocking read of a regular file only, optional size cap
  default-preferences.ts    write defaultModel/defaultThinkingLevel; detect project shadowing
  deferred-provider-models.ts models of providers an extension registers only at session_start, re-added to listings
  enabled-models.ts         pure minimal-edit engine for the enabledModels pattern list
  enabled-models-runtime.ts SDK adapter for enabledModels: pattern resolution, provider kinds, settings IO
  model-context.ts          client-safe: managed models' contextWindow overrides in the models.json draft, the Save check
  model-image-limits.ts     client-safe: a custom model's inputLimits.images.resize.maxBytes in the draft, the Save check
  model-provider-check.ts   client-safe: Save refuses a models.json provider entry pi rejects on its own (Add provider's empty stub, oauth without a Base URL)
  subagent-settings.ts      read/write ~/.pi/agent/agents/settings.json
  test-provider-env.mjs     test-only: strip and restore every provider credential pi reads (an ambient ANTHROPIC_AUTH_TOKEN makes anthropic available and fills the model lists)
  file-access.ts            allowed file roots for /api/files and worktrees
  linked-directory.ts       directory links leading outside the allowed roots + the allow-link check
  file-paths.ts             client/server path encoding helpers
  file-version.ts           a watched file's size+mtime version: viewers skip reloading an unchanged file on reconnect
  html-sandbox-polyfill.ts  in-memory localStorage/sessionStorage shim injected into the sandboxed HTML preview's srcDoc
  delimited-table.ts        client-safe CSV/TSV parsing (RFC 4180, delimiter detection, file line per record) and table layout
  file-tree-visibility.ts   which entries the file tree lists (git check-ignore, name-list fallback)
  file-tree-expansion.ts    the file tree's open directories per cwd: page-memory LRU of 20 folders
  display-path.ts           display-only ~ / ./ path shortening for settings panels
  default-cwd.ts            dated ~/pi-cwd/YYYYMMDD path for "Use default directory"
  worktree.ts               project/worktree resolution and git worktree operations
  draft-store.ts            local draft persistence
  extension-ui-queue.ts     FIFO queues for extension dialogs and custom panels, by request id; isBlockingExtensionUiRequest() (which method a run waits on)
  extension-ui-theme.ts     the pi Theme extension panels, widgets and statuses get: pi's system theme for a terminal reporting no colors (ANSI palette), plain text until it loads
  favicon-badge.ts          the tab's favicon badge: awaiting and unread counts drawn over the stock icon
  done-chime.ts             one completion chime per browser (#1690): the localStorage claim the reply's page and the sidebar polls consult
  session-stats-format.ts   client-safe compact counts, costs and active durations of the stats toolbar and agent switcher
  turn-duration.ts          getTurnDurationMs() / formatTurnDuration(): a finished turn's length from its anchor to its last response's end, on pi's timestamps
  tool-clock.ts             client-safe: a tool card's time before its result message: live elapsed from the start event (a replay's elapsedMs), then pi's durationMs
  transcript-notices.ts     client-safe: showCacheMissNotices notices on chat messages, TUI number formats, a fold's cache-miss sum
  transcript-notices-server.ts the notices derived from session entries (cache-stats port), live ones for message_end, the setting
  markdown.ts               shared markdown helpers
  markdown-blocks.ts        splitMarkdownBlocks(): where a streaming reply may be cut into blocks parsed apart
  highlight-queue.ts        code fences past a task's highlight budget get their colors in idle slices
  prism-languages.ts        loadPrismLanguages(): every Prism language in a chunk of its own, loaded when a highlighter first needs it
  gfm-autolink-email-loader.cjs  bundler loader: remark-gfm's email regex without a lookbehind literal
  node-cli.ts               locate bundled npm-cli.js / npx-cli.js to spawn npm/npx without a shell (Windows)
  npx.ts                    npx runner for skill install
  plugin-updates.ts         npm view update checks for /api/plugins/check
  jsonc.ts                  JSON with comments and trailing commas (models.json is read through it)
  shell-words.ts            split a pasted command line into words without a shell; refuses | && ; redirects $(…)
  key-serializer.ts         serializeByKey(): one globalThis promise chain per key
  stacked-dialog.ts         Escape and focus handling for Settings and dialogs stacked above it
  project-trust.ts          project trust status and decisions; fresh-folder trust-and-write
  mcp-host.ts               per-session MCP host: registers mcp.json servers before prompts, reports status
  mcp-transport.ts          MCP transport factory; stdio gets a sanitized env, never PI_WEB_PASSWORD
  project-command-env.ts    the scrubbed command environment (ADR 0001): agent bash/powershell tools, MCP stdio children and npx children
  mcp-command.ts            client-safe: who owns /mcp (built-in or another extension)
  mcp-read-only-policy.ts   read-only sessions block MCP tools without readOnlyHint (nested calls too)
  mcp-config-key.ts         canonicalJson() and mcpConfigKey(), the per-process HMAC statuses are keyed by
  mcp-config-values.ts      client-safe: the values pi resolves and the PI_WEB_PASSWORD rule
  mcp-config-read.ts        Settings › MCP reads of both mcp.json files; nothing resolved or run
  mcp-config-file.ts        the mcp.json writer: SDK editor's bytes, lock, atomic write, typed refusals
  mcp-override.ts           project `.pi/mcp.json` entries that override a global server: the SDK's isOverride() and loader refusals, `enabled`/`exposure` changes only
  mcp-json-error.ts         JSON.parse error messages that never quote the source
  mcp-undo.ts               removed mcp.json entries kept 60 s for undo; only a token reaches the browser
  mcp-status.ts             last known connection state per mcp.json entry (tests and sessions)
  mcp-test.ts               Settings › MCP Test: one bounded, masked SDK connection (sign-in reuses its steps)
  mcp-entry-request.ts      route checks before connecting one mcp.json entry (Test, sign-in); guards /api/mcp and /api/project-trust share
  mcp-sign-in.ts            Settings › MCP OAuth sign-in flows (as pi mcp login), polled by id
  mcp-sign-out.ts           OAuth store keys (name + URL); guard barring token writes by runs started before a sign-out
  mcp-secrets.ts            pure secret classification and masking for MCP config values
  mcp-add.ts                POST /api/mcp add's checks before it writes
  mcp-import.ts             pure paste importer (+ mcp-import-core/json/cli/links.ts)
  mcp-server-display.ts     client-safe display helpers for McpServerInfo (hidden-character escapes, labels)
  mcp-tool-display.ts       server/tool label of an mcp__ call from its result details, never the name

components/
  AppShell.tsx             layout, URL state, tab management
  SessionSidebar.tsx       toolbar row (Sessions | Files tabs, or the Pi Web brand with the files below them; new, search): tree, archive, menus, toast; files section (resizable, foldable; one header row with the file keys and changed-files count, the picker's row) or tab (picker boxes + file buttons), FileExplorer
  PiWebTitle.tsx           the sidebar's "Pi Web" brand (files below the sessions only): a click scrambles it into the versions
  SessionTree.tsx          virtualized rows of the session tree and the archive view
  SidebarMenu.tsx          sidebar popup menu (bottom sheet on phones), portaled to body: filter field, item secondary actions, the files tab's classic look
  ProjectWorktreePicker.tsx project and worktree boxes + menus: the files' (one row below the sessions, stacked in the tab) and the new-session bar's
  NewSessionContextBar.tsx the picker in its own row under the brand, right above the empty new-session composer; moves go through the sidebar
  WorktreeCreateForm.tsx   "New worktree…" form, a SidebarMenu body
  SidebarToast.tsx         sidebar one-line toast: archive Undo/View, failed saves
  SidebarIcons.tsx         sidebar stroke icons
  ChatWindow.tsx           chat composition + completion sound
  ChatInput.tsx            input bar + model/thinking/tools/compact controls
  MessageView.tsx          one message (user/assistant/toolCall/toolResult)
  CodemodeToolView.tsx     codemode card: the tool calls its script made
  BranchNavigator.tsx      in-session branch switcher
  ChatMinimap.tsx          scroll minimap beside the message list
  SpeechBar.tsx            the Listen bar: play/pause, the message's first words, speed, close
  SpeechSettingsSection.tsx Settings › General's Text to speech: the server, model, voice, rewrite switch
  AppNotice.tsx            the page's one-line bottom notice (a speech failure outside any chat)
  AgentMiniStrip.tsx       one-row Agents strip above a chat whose family holds subagents or side chats (#1681): chips like the switcher's rows
  LockToggle.tsx           the padlock button: the minimap's preview lock and the Agents strip's lock
  MarkdownBody.tsx         markdown renderer
  SvgBlock.tsx             a ```svg fence: preview only as an <img> data URL, source toggle, zoom, download (MermaidBlock's pieces)
  ModelsConfig.tsx         Settings › Models: models.json editor
  EnabledModelsSection.tsx model switches inside ModelsConfig (enabledModels)
  ModelContextWindow.tsx   a managed model row's context-window field (blank: no override)
  OAuthPastePanel.tsx      paste box for a sign-in's redirected address or code (Models, MCP)
  ProjectTrustDialog.tsx   trust confirmation listing the project's MCP servers
  AgentsConfig.tsx         built-in subagent toggle + agent profile editor
  SessionChatPanel.tsx     right-panel tab of a subagent or side chat: a ChatWindow for that session
  side-tab-state.ts        a root's side tabs in sessionStorage (#1512): append, restore against the session list
  DebugPanel.tsx           Debug top panel (toolbar, left of the stats): page and server state, its own tick and poll, error boundary
  debug-panel-state.ts     pure helpers of DebugPanel: formatting, server clock, poller, issues, session grouping, poll samples
  PluginsConfig.tsx        Settings › Plugins: installed package plugins
  SkillsConfig.tsx         Settings › Skills: loaded, search, install
  McpConfig.tsx            Settings › MCP: servers, switches, exposure, remove/undo, Test, sign-in, Code mode, trust
  mcp-config-helpers.ts    pure helpers and requests for McpConfig
  McpSignIn.tsx            a server's Sign-in row in Settings › MCP
  mcp-sign-in-helpers.ts   pure helpers and requests for McpSignIn
  McpAddServer.tsx         Settings › MCP add pane: paste, preview, values, name, scope
  mcp-add-helpers.ts       pure helpers and the add request for McpAddServer
  FileExplorer.tsx         file tree in the sidebar
  FileIcons.tsx            file icon helpers
  FileViewer.tsx           file content in a tab
  DelimitedTable.tsx       a CSV/TSV file's Preview: virtualized table, gutter of file lines
  TabBar.tsx               file panel tab bar (file, terminal and subagent tabs)
  TranscriptNotices.tsx    a message's cache and cost notice lines, the fold header's cache-miss text
  AskUserQuestionDialog.tsx the native ask_user_question's dialog in the composer slot: tabs, multiple choice, previews, notes (fork addition)
  AskUserQuestionCard.tsx  an answered ask_user_question call in the message list (fork addition)

lib/ (fork-only additions)
  run-status-stream.ts     SSE of running + waiting session ids behind /api/agent/running/events (Android client)
  agent-state-lite.ts      ?lite=1 trimming of GET /api/agent/[id] (leaves out systemPrompt)
  session-list-page.ts     per-project paging and trimming of the session list (?perProject=, ?recentHours=, ?ids=, ?firstMessageChars=)
  cold-context.ts          reading a session's context when no wrapper is running
  session-find.ts          pi's /resume matcher loaded from the SDK, the text it searches, project scope, sort, cap and hit location behind /api/sessions/find
  word-diff.ts             word-level diff of edit tool results (ProposedChangesPreview)
  edit-preview.ts          the fork's server-side pending-diff computation behind /api/edit-preview (upstream v0.16.0's browser-side lib/edit-preview.ts content was dropped at the merge)
  tool-display.ts          toolSummaryLine() / getToolArgsView(): the tool header's one-line summary and its argument view
  ask-user-question.ts     client-safe: the native ask_user_question's arguments, validation, answers and the model's text (rpiv-compatible)
  ask-user-extension.ts    the native ask_user_question tool: inline extension, open questions per session, rpiv suppression
  ask-user-settings.ts     ~/.pi/agent/pi-web-ask-user.json: the native ask_user_question switch, off unless enabled
  tts-settings.ts          client-safe: the speech server's settings shape, address normalization and endpoint, the request body, chunk sizes, speeds, and parseSpeechFailure()
  tts-settings-file.ts     ~/.pi/agent/pi-web-tts.json: locked read-modify-write of the speech server settings
  tts-text.ts              client-safe: sanitizeForSpeech() (TtsText.kt ported, no lookbehind) and speechPreview() for the bar
  tts-player.ts            the Listen engine: one <audio>, chunk queue, play/pause/speed, progress, failure codes
  session-attachments.ts   a prompt's documents saved under <agentDir>/pi-web-attachments/<session id>/, deleted with the session (Android client)
  attachment-prefix.ts     client-safe: the "Attachments from the user" prompt prefix, built and split; the list row strips it

hooks/
  useAgentSession.ts       messages, streaming, SSE, fork/navigate, reconciliation; built-in slash commands (/session, bare /mcp)
  useStreamingSelector.ts  one value of the streaming store (lib/streaming-message.ts): a chunk re-renders only its subscribers
  useAudio.ts              completion sound + AudioContext unlock
  useSpeechPlayer.ts       the page's Listen player (one message at a time, the bar's state)
  useSpeechSettings.ts     whether a speech server is configured, shared by every chat
  useDragDrop.ts           chat drop zone: dropped files, folders marked
  useFilesPlacement.ts     per-browser choice: the desktop sidebar's file browser below the sessions or in its own tab
  useGroupDrag.ts          dragging a sidebar project group: mouse threshold, touch/pen long-press, auto-scroll, drop
  useHorizontalStrip.ts    a one-row strip the wheel scrolls sideways, bringing the current chip into view (TabBar, the Agents strip)
  useIsMobile.ts           responsive breakpoint
  usePageHidden.ts         HIDDEN_PAGE_GRACE_MS; true once the page has been hidden that long (file watches pause)
  useSessionUiState.ts     sidebar pins, archive, project order: optimistic writes in order, refetch on revision change
  useSidebarMotion.ts      the sidebar's fold and archive-view motion: phase, end fallback, reduced motion, what shows meanwhile
  useKeyboardShortcuts.ts  Esc stops the running agent unless a field or nearer handler took it; Ctrl+Alt+N
  useResizablePanel.ts     drag/keyboard panel size kept per key; persistClamp: false never saves a short window's clamp
  usePrismLanguages.ts     true once the Prism languages are loaded; starts the load for a highlighter
  useTheme.ts              theme state
  useTerminalTheme.ts      the terminal's own dark/light choice (localStorage), apart from the app theme

docs/adr/                      architecture records (0007: side chats are a Fork copy with a boundary entry)

Dockerfile · compose.yaml · .dockerignore · .env.example   container image and compose setup, how to run
                                                          them in docs/docker.md

android/
  Native Kotlin + Jetpack Compose client (standalone, talks to the same HTTP + SSE API)
  README.md           source of truth for the app — features, build, install
```

---

## Topic Notes

Design decisions and traps live in `docs/agents/`, one note per area. Read every note whose files a change touches before making it. Add new notes to the area's file, not here.

- [sessions.md](docs/agents/sessions.md): AgentSession lifecycle and shutdown, fork vs in-session branching, the sidebar's on-disk Fork, session file rewrites, toolCall normalization, a run's message keys across the file read, SSE reconnect and tool events, a tool card's flat arguments as rows, transcript system / usage / context-edit entries, running-state polling, custom-message collapsing, streamed chunks re-rendering only the reply, streaming markdown block by block, hand-written anchors in rendered Markdown landing after the sanitizer's id prefix, Windows drive-letter Markdown links becoming `file:///` before sanitizing, user messages' raw HTML shown as text, ```svg fences previewed only as an `<img>`, display math's Copy button, long thinking rendered in pieces, a finished turn's duration, history caches (tool-result images, subagent runs, session views) and deferred code highlighting with Prism languages loaded on demand, a patch shown in one column or two, the session sidebar (toolbar row and its brand, project groups, their order and display names, pins, archive, new-session project adoption, the files below the sessions or in a tab), the project/worktree bar above a fresh composer (the header: brand, then the bar) and what it carries across the remount, exported HTML, the extension status bar and its `command:` buttons, extension UI colors (pi's palette theme, the page's light/dark ANSI palette), cache and cost notices (`showCacheMissNotices`), the read-only Debug panel (connections, server state, sessions the server holds). Files: `lib/rpc-manager.ts`, `lib/startup-issues.ts`, `lib/session-reader.ts`, `lib/session-fork*.ts`, `lib/session-delete.ts`, `lib/normalize.ts`, `lib/message-keys.ts`, `lib/message-signatures.ts`, `lib/idle-message-read.ts`, `lib/session-tree.ts`, `lib/session-ui-state*.ts`, `lib/unread-markers.ts`, `lib/user-attention.ts`, `lib/sidebar-prefs.ts`, `lib/sidebar-actions.ts`, `lib/session-links.ts`, `lib/session-search*.ts`, `lib/favicon-badge.ts`, `lib/new-session-context.ts`, `hooks/useAgentSession.ts`, `hooks/useSessionUiState.ts`, `hooks/useSidebarMotion.ts`, `hooks/useGroupDrag.ts`, `hooks/useFilesPlacement.ts`, `hooks/useResizablePanel.ts`, `app/api/agent/**`, `app/api/sessions/**`, `components/SessionSidebar.tsx`, `components/PiWebTitle.tsx`, `components/SessionTree.tsx`, `components/SidebarMenu.tsx`, `components/SidebarToast.tsx`, `components/SidebarIcons.tsx`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/WorktreeCreateForm.tsx`, `handleNewSession`, `handleSelectSession` and the bar's handlers in `components/AppShell.tsx`, `components/BranchNavigator.tsx`, `components/MessageView.tsx`, `lib/message-display.ts`, `lib/patch.ts`, `components/FileViewer.tsx`, `components/MarkdownBody.tsx`, `lib/markdown.ts`, `lib/markdown-blocks.ts`, `lib/streaming-message.ts`, `hooks/useStreamingSelector.ts`, `lib/turn-duration.ts`, `lib/tool-clock.ts`, `components/MermaidBlock.tsx`, `components/SvgBlock.tsx`, `lib/highlight-queue.ts`, `lib/prism-languages.ts`, `hooks/usePrismLanguages.ts`, `lib/session-view-cache.ts`, `components/CodemodeToolView.tsx`, `components/ExtensionStatusBar.tsx`, `components/ExtensionWidgets.tsx`, `lib/extension-ui-theme.ts`, `components/AnsiText.tsx`, `lib/transcript-notices*.ts`, `components/TranscriptNotices.tsx`, `app/api/cache-miss-notices/**`, `lib/tool-fields.ts`, `lib/debug-*.ts`, `lib/stream-client.ts`, `lib/page-stream-registry.ts`, `lib/page-debug.ts`, `lib/file-watch-registry.ts`, `components/DebugPanel.tsx`, `components/debug-panel-state.ts`.
- [tools.md](docs/agents/tools.md): tool presets and Chat only, exact system prompts, tool exposure, the codemode / tool-search / mcp built-ins, the read-only MCP policy, the Code mode and PowerShell `defaultTools` switches, the native `ask_user_question`. Files: `lib/tool-presets.ts`, `lib/tool-preset-preference.ts`, `lib/chat-only.ts`, `lib/exact-system-prompt.ts`, `lib/builtin-extensions.ts`, `lib/mcp-read-only-policy.ts`, `lib/codemode-settings.ts`, `lib/powershell-settings.ts`, `lib/global-settings-file.ts`, `app/api/agent/new/route.ts`, `app/api/tools/settings/route.ts`, tool selection in `lib/rpc-manager.ts`, `lib/ask-user-*.ts`, `components/AskUserQuestion*.tsx`, `app/api/ask-user/**`.
- [mcp-runtime.md](docs/agents/mcp-runtime.md): the per-session MCP host (when servers register and connect, reported states, trust read on every sync, idle release); `/mcp` in the composer. Files: `lib/mcp-host.ts`, `lib/mcp-transport.ts`, `lib/mcp-status.ts`, `lib/mcp-command.ts`, `lib/mcp-config-key.ts`, MCP wiring in `lib/rpc-manager.ts` and `lib/builtin-extensions.ts`, `/mcp` handling in `hooks/useAgentSession.ts`.
- [mcp-settings.md](docs/agents/mcp-settings.md): Settings › MCP reads without running anything, masking, the trust dialog's server list, row states, notices, Code mode choice, trust from Settings, Escape stacking, every `mcp.json` write and undo. Files: `app/api/mcp/route.ts`, `app/api/project-trust/route.ts`, `lib/mcp-config-read.ts`, `lib/mcp-config-file.ts`, `lib/mcp-override.ts`, `lib/mcp-undo.ts`, `lib/mcp-secrets.ts`, `lib/mcp-server-display.ts`, `lib/mcp-json-error.ts`, `lib/project-trust.ts`, `lib/regular-file.ts`, `lib/stacked-dialog.ts`, `lib/settings-navigation.ts`, `components/McpConfig.tsx`, `components/mcp-config-helpers.ts`, `components/ProjectTrustDialog.tsx`, `components/SettingsPanel.tsx`.
- [mcp-test-sign-in.md](docs/agents/mcp-test-sign-in.md): Settings › MCP Test (route checks, bounded connection, `!command` queue, redaction, status store) and OAuth sign-in / sign-out. Files: `app/api/mcp/test/**`, `app/api/mcp/sign-in/**`, `lib/mcp-test.ts`, `lib/mcp-entry-request.ts`, `lib/mcp-status.ts`, `lib/mcp-sign-in.ts`, `lib/mcp-sign-out.ts`, `components/McpSignIn.tsx`, `components/mcp-sign-in-helpers.ts`, `components/OAuthPastePanel.tsx`.
- [mcp-add.md](docs/agents/mcp-add.md): Settings › MCP add (paste re-parsed on the server, host-variable confirmation, literal secrets kept global, fresh-folder trust, the add pane) and the paste importer's escaping and grammars. Files: `lib/mcp-add.ts`, `lib/mcp-import*.ts`, `lib/shell-words.ts`, fresh-folder trust in `lib/project-trust.ts`, `components/McpAddServer.tsx`, `components/mcp-add-helpers.ts`, the `add` action of `app/api/mcp/route.ts`.
- [models.md](docs/agents/models.md): default model and reasoning level, providers registered at session_start, mid-run reasoning changes, remote provider catalogs, `enabledModels` scoping and minimal edits, managed models' context-window overrides, provider auth listing and credentials, the extension-loaded runtime those routes share. Files: `app/api/models/**`, `app/api/models-config/**`, `app/api/auth/**`, `lib/model-runtime.ts`, `lib/default-preferences.ts`, `lib/model-scope.ts`, `lib/enabled-models*.ts`, `lib/model-context.ts`, `lib/model-image-limits.ts`, `lib/model-provider-check.ts`, `lib/model-catalog-refresh.ts`, `lib/deferred-provider-models.ts`, `lib/provider-listing*.ts`, `components/ModelsConfig.tsx`, `components/EnabledModelsSection.tsx`, `components/ModelContextWindow.tsx`, `components/ModelSelector.tsx`, `components/SelectorRow.tsx`.
- [files-and-access.md](docs/agents/files-and-access.md): worktrees and project grouping, the directory picker's typed path, the file access allow-list (the `/api/files` security boundary), file tree visibility and its open directories per folder, uploads and chat file drops, the sandboxed HTML preview's storage shim, the source view's languages by extension, the CSV/TSV table view, web password throttling. Files: `app/api/files/**`, `app/api/cwd/**`, `app/api/worktrees/**`, `app/api/file-index/**`, `app/api/web-auth/**`, `proxy.ts`, `lib/path-security.ts`, `lib/file-access.ts`, `lib/linked-directory.ts`, `lib/session-file-references*.ts`, `lib/file-tree-visibility.ts`, `lib/file-tree-expansion.ts`, `lib/file-upload-client.ts`, `lib/file-version.ts`, `lib/html-sandbox-polyfill.ts`, `lib/worktree.ts`, `lib/paths.ts`, `lib/auth-throttle.ts`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/FileExplorer.tsx`, `lib/delimited-table.ts`, `components/DelimitedTable.tsx`, the table branch of `components/FileViewer.tsx`, `hooks/useDragDrop.ts`, `components/DirectoryPicker.tsx`.
- [settings-ui.md](docs/agents/settings-ui.md): General's sidebar file-browser choice, Plugins and Skills routes, sidebar group switches, the shared `SettingsUi` blocks every settings panel and add pane uses. Files: `app/api/plugins/**`, `app/api/skills/**`, `lib/skills-service.ts`, `components/SettingsUi.tsx`, `components/settings-ui-helpers.ts`, `components/SkillsConfig.tsx`, `components/PluginsConfig.tsx`, `hooks/useFilesPlacement.ts`; also before adding a settings section or add pane.
- [side-sessions.md](docs/agents/side-sessions.md): side chats (ADR 0007): the Fork copy with a `pi-web:side` entry inside the bounded head read, the `side` relation kind and family fold, the parent's session minus tools (an allow-list of exactly its tools), the hidden boundary message and where each provider's request puts the tool change, `/side`, the tab shared with subagents, usage that skips inherited entries. Files: `lib/side-session.ts`, `lib/session-fork.ts`, `lib/session-family.ts`, `lib/session-delete.ts`, `lib/session-reader.ts`, side handling in `lib/rpc-manager.ts`, `app/api/sessions/[id]/fork/route.ts`, `app/api/sessions/stats/route.ts`, `components/SessionChatPanel.tsx`, `components/TabBar.tsx`, `components/AgentSessionPanel.tsx`, `components/ChatInput.tsx`, `hooks/useAgentSession.ts`, `lib/side-chat-client.ts`, side handling in `components/AppShell.tsx`.
- [subagents.md](docs/agents/subagents.md): the built-in subagent setting, profiles and their files, run status, completion notifications, the subagent tab, the Agents strip. Files: `lib/subagent*.ts`, `app/api/subagents/**`, `components/AgentsConfig.tsx`, `components/SessionChatPanel.tsx`, `components/AgentMiniStrip.tsx`, `lib/agent-strip-lock.ts`, `components/LockToggle.tsx`.
- [client-platform.md](docs/agents/client-platform.md): the global shortcuts (Ctrl+Alt+N on macOS's dead-key Option+N and Windows AltGr, Esc stacking), mobile software keyboard and viewport height, the terminal's shell (PowerShell first on Windows), the terminal's extra keys, its own dark/light theme and its font size following the chat's, completion sound, the launcher opening the browser only after the first page is served. Files: `hooks/useKeyboardShortcuts.ts`, `hooks/useViewportHeight.ts`, `hooks/useAudio.ts`, `lib/done-chime.ts`, `terminalShell()` in `lib/terminal-manager.ts`, `components/TerminalExtraKeys.tsx`, `lib/terminal-extra-keys.ts`, `lib/terminal-theme.ts`, `hooks/useTerminalTheme.ts`, `terminalFontSize()` in `hooks/useChatAppearance.ts`, the keyboard-open CSS, `bin/browser-opener.js`, the browser opening in `bin/pi-web.js`.
- [android.md](docs/agents/android.md): the native Android client and the fork-only server routes it depends on (`/api/agent/running/events`, `?lite=1`, `?toolUpdates=tail`, the paged session list, `/api/sessions/[id]/subagents`, `/api/sessions/find`, `/api/sessions/[id]/attachments`), its inline extension dialog and the composer's attachments (camera, gallery, documents and their prompt prefix). Files: `android/`, `lib/run-status-stream.ts`, `lib/agent-state-lite.ts`, `lib/session-list-page.ts`, `lib/session-find.ts`, `lib/session-attachments.ts`, `lib/attachment-prefix.ts`, `app/api/agent/running/events/route.ts`, `app/api/sessions/[id]/subagents/route.ts`, `app/api/sessions/find/route.ts`, `app/api/sessions/[id]/attachments/route.ts`.
- [speech.md](docs/agents/speech.md): reading a message aloud (the Android client's TTS in the web): the one speech server in `pi-web-tts.json` and its `/api/tts` routes (fetched server-side, streamed back), `sanitizeForSpeech()` (the Android sanitizer ported, no lookbehind), the page's one player and its chunking, the bar, the Listen action on a final message. Files: `lib/tts-settings*.ts`, `lib/tts-text.ts`, `lib/tts-player.ts`, `app/api/tts/**`, `hooks/useSpeechPlayer.ts`, `hooks/useSpeechSettings.ts`, `components/SpeechBar.tsx`, `components/SpeechSettingsSection.tsx`, `components/AppNotice.tsx`, the `speech` prop of `components/ChatWindow.tsx` and `components/SessionChatPanel.tsx`, the Listen footer in `components/MessageView.tsx`; also before adding anything to the player or the message footer.
- [chat-ui.md](docs/agents/chat-ui.md): fork UI deviations — the extension dialog rendered inline in the composer slot, the user bubble and tool header geometry, the word-diff and pending-diff previews, the tool summary line, and the memoized markdown body. Files: `components/ChatWindow.tsx`, `components/MessageView.tsx`, `components/MarkdownBody.tsx`, `lib/word-diff.ts`, `lib/edit-preview.ts`, `lib/tool-display.ts`, `app/api/edit-preview/route.ts`.

---

## Pending cleanups

- **A failed `git worktree add` leaves an empty `<repo>-worktrees` beside the repo**: `lib/worktree.ts`
  makes `baseDir` after `getRepoRoot` succeeded but before the `git worktree add` that may fail, so
  the mkdir belongs next to that call (`getRepoRoot` failing already leaves nothing behind). Both the
  subagent runtime and the sidebar's worktrees go through `addWorktree`, so it is out of a subagent
  change's scope to move it.
- **`components/SystemPromptPanel.tsx` is dead here**: the fork's header cleanup left no
  `systemPrompt` state in `AppShell`, so nothing imports it. What mentions it is the file itself,
  `components/AppShell.tools-panel.test.mjs` (to prove the import is gone), this file's entry,
  `docs/agents/chat-ui.md` and the older merge REPORTs — no code.
  It stays because upstream still ships the file and deleting it turns every future merge into a
  modify/delete conflict; its `system.*` keys in `lib/i18n/messages/*` are upstream's too.
- **`.github/` is deleted here, unlike the entry above**: `a8420e7` removed upstream's
  `.github/workflows/ci.yml` (the `checks` and `e2e` jobs), and that file was the directory's only
  entry, so git dropped `.github/` as well. The v0.13.0 merge brought upstream's new
  `.github/workflows/publish.yml` (npm Trusted Publishing) as an added file, and it is removed the
  same way: this fork does not publish from GitHub Actions. Upstream still ships the directory, so
  a merge touching it raises a modify/delete conflict or drops a new workflow in — keep the
  deletion, do not take upstream's copy. No README badge references them. `docs/release.md` does —
  it reads as upstream's release procedure, with `publish.yml` as the mechanism — and v0.15.0 added
  `docs/docker.md`, which says the same for the GHCR images (`:latest` and the major/minor tags
  published by that workflow). Those two docs now describe a pipeline this fork does not ship, so
  anything here is published by hand; keep the deletion, and expect the docs to keep pointing at the
  missing workflow. The four READMEs claim the same now: `README.md` and `docs/README.{zh-CN,ja,ru}.md`
  each say every release publishes an image to `ghcr.io/agegr/pi-web` (the English line predates the
  range; the translated three took it from upstream at #1680 in v0.17.0), so those sentences point at
  the missing workflow too. (`demo-pages.yml` had already been dropped with `demo/`; at v0.15.0 upstream
  edited `publish.yml` (`2bf9c6e5`: one Release workflow per tag) and `demo-pages.yml`, and added
  then removed `container.yml` in the same range, so each edit came as a modify/delete conflict and
  both files were dropped again.)
- **`app/settings.css` was never retuned to the fork's tokens**: it still carries 16 hardcoded
  `#ef4444` rules (upstream's v0.12.2 Settings changes added one to the 15 the fork left), plus seven
  `#d97706` and three `#16a34a` hardcodings beside them. Only
  `.skill-instructions-status.is-error` moved to `var(--danger)` at the v0.12.0 merge, because it
  sat beside inline `var(--danger)` uses in the same component. Retuning the rest is a separate
  choice — `app/settings.css` has no test asserting token forms.
- **`ChatWindow`'s notice shelf still paints success as `#10b981`**: the error and warning lines
  beside it read `var(--danger)` / `var(--warning)`, while the success line kept upstream's literal.
  Pre-existing (the fork retuned two of three); noticed at the v0.15.0 merge.
- **pi strips a `mcp.json` BOM, pi-web does not**: pi's MCP config loader calls `stripBom()` before
  parsing — 1.5 keeps it at `dist/extensions/mcp/config.js`, where this entry was written against
  1.4's `dist/mcp/config.js` — while `lib/mcp-config-read.ts` and `lib/mcp-config-file.ts` still `JSON.parse` the
  raw bytes. A `mcp.json` saved with a byte-order mark therefore loads in the CLI and is refused by
  Settings › MCP, with the parse error naming nothing useful. Matching pi means stripping the BOM
  in both readers (found while auditing the 1.2.0 → 1.4.0 SDK jump for the v0.13.0 merge).
- **`toolInputPreview()` in `lib/tool-fields.ts` is dead here**: upstream #1535/#1620 grew it for
  the collapsed header preview, but this fork's card reads `toolSummaryLine()`
  (`lib/tool-display.ts`, see docs/agents/chat-ui.md), and nothing in production imports
  `toolInputPreview` — only its test does. It stays because upstream ships the file; deleting an
  export turns every future merge of `lib/tool-fields.ts` into a conflict, as with
  `SystemPromptPanel` above.
- **FileViewer keeps two hardcoded-colour classes**: the diff view's added-row background is still
  `rgba(0,200,80,0.12)` while its removed-row sibling reads `color-mix(… var(--danger) 14% …)` (so
  the light theme never gets the green tint), and `VideoViewer` still paints `#4ade80` for the
  watching state and `#f87171` for its error line while the Image/Audio/Document viewers were
  retuned. Same class as the `app/settings.css` entry; the v0.16.0 merge only retuned lines it
  newly wrote around these (#1594, #1592).
---

## Old Safari (iOS 16.2)

- `/` renders entirely on the client, so one script chunk the browser cannot parse is a blank page. Next 16 targets Safari 16.4+; the `browserslist` in `package.json` lowers Safari and iOS to 16.2 so SWC turns class `static {}` blocks into private static fields. That covers Next's client runtime; other node_modules keep their syntax unless listed in `transpilePackages` (mermaid and `@mermaid-js/parser` are, for their lazy diagram chunks). Keep the other browserslist entries at Next's defaults.
- Never write a RegExp lookbehind (`(?<=`, `(?<!`) in client code: SWC cannot downlevel it and Safari parses it only from 16.4. `lib/markdown.ts` emulates its leading lookbehinds with `replaceNotPrecededBy()`. A lookbehind built at runtime (`new RegExp("(?<=…)")` in `try`) fails only when run; that is how `lib/gfm-autolink-email-loader.cjs` fixes `mdast-util-gfm-autolink-literal`'s email regex. The loader is registered for webpack and Turbopack in `next.config.ts` and fails the build if that regex changes upstream.

## Pi Session File Format

Location: `~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"/abs/path/to/parent.jsonl"}
{"type":"model_change","id":"<8hex>","parentId":null,"provider":"zenmux","modelId":"claude-sonnet-4-6","timestamp":"..."}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"user","content":"..."}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"assistant","content":[...],...}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"toolResult","toolCallId":"...","content":[...]}}
{"type":"compaction","id":"<8hex>","parentId":"<8hex>","summary":"...","firstKeptEntryId":"<8hex>","tokensBefore":N}
{"type":"session_info","id":"...","parentId":"...","name":"user-defined name"}
```

`SessionContext.entryIds[]` parallels `messages[]`: each displayed message's `.jsonl` entry id, used for fork and navigate_tree.

## CSS Variables (`app/globals.css`)

```
--bg --bg-panel --bg-hover --bg-selected --border
--text --text-muted --text-dim
--accent --user-bg --tool-bg
--font-mono
```

Fork UI-refresh tokens live beside them: `--radius-sm` (7) `--radius-md` (9) `--radius-lg` (12)
`--radius-xl` (14), `--shadow-sm` `--shadow-md` `--shadow-lg` (theme-aware), `--ease`, `--danger`,
`--success`, `--warning` (amber, defined in both themes), `--chat-content-max-width`,
`--chat-font-size-offset`. Upstream v0.15.0 brings `--top-bar-height` (36px, 44px under
`(max-width: 640px), (pointer: coarse)`): the sidebar header and the chat's top bar read as one bar
through that token — see [client-platform.md](docs/agents/client-platform.md).

The sidebar keeps its own stylesheets — `app/sidebar.css` (tabs, project groups, session rows, files
tab) and `app/sidebar-menu.css` (row and group menus, mobile sheets, undo toast). Upstream wrote them
with hardcoded colours and radii; this fork retuned them to the tokens above (colours, shadows,
radii, one 150 ms `--ease` transition on rows). `components/SessionTree.test.mjs`,
`components/SidebarMenu.test.mjs`, `components/SessionSidebar.test.mjs` and
`components/ProjectWorktreePicker.test.mjs` assert those token forms.


<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
