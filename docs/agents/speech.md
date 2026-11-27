# Reading a message aloud ("Listen")

The fork's text-to-speech: a finished assistant message gets a **Listen** action that speaks it
through an OpenAI-compatible speech server — the Android client's feature
(`android/README.md` "Text to speech", `data/TtsPlayer.kt`, `data/TtsText.kt`,
`data/TtsClient.kt`), brought to the web. The words are the Android client's, and so are the
request shape, the speeds and the text sanitizer; the platform underneath is the browser, so the
background/lockscreen half of the Android design (Media3 `MediaSessionService`, audio focus) has no
counterpart here.

## Settings (`lib/tts-settings.ts`, `lib/tts-settings-file.ts`, `app/api/tts/settings`)
- `<agentDir>/pi-web-tts.json`, beside the other pi-web files, written 0600 and atomically; a key a
  newer build may have written survives a save, as in `ask-user-settings.ts`. A file that does not
  parse reads as off **and** is overwritten by the next save: letting the write throw would lock
  Settings out of repairing it, while the lenient read kept reporting "off".
- `url` (base or full endpoint; `speechEndpoint()` appends `/v1/audio/speech` to the *pathname* of
  the parsed URL, keeping a query or fragment where it stands — string concatenation put the path after
  `?key=abc`, where the server never saw it), `model`,
  `voice` (blank asks for the server's default), `preProcess` (`pre_process_prompt: true`, for a
  server that rewrites with its own LLM). No URL turns the feature off: the Listen action is not
  rendered at all.
- `normalizeSpeechUrl()` mirrors the client's `normalizeTtsUrl` (bare `host:port` gets `http://`,
  a trailing slash goes) and refuses anything but http(s), credentials in the URL, and a host with
  no dot that is not `localhost` — `new URL("http://https:")` accepts a one-word host, and nothing
  reaches a speech server there. A stored URL this build refuses reads as off, never as a failing
  Listen.
- A PUT body that is not an object is 400, never read as "everything empty" (which would turn the
  feature off with a 200). A GET answers only `{ configured }`: the chunk sizes
  (`SPEECH_FIRST_CHUNK_CHARS`, `SPEECH_CHUNK_RAMP`, `SPEECH_MAX_CHUNK_CHARS`) are shared constants
  in `lib/tts-settings.ts`, not a server-tunable value.
- The panel is Settings › General's **Text to speech** section (`components/SpeechSettingsSection.tsx`);
  it saves through `/api/tts/settings`, then `refreshSpeechAvailability()` makes the open page's
  chat show the new action without a reload. Settings is server-side, not per browser: every page of
  every device shares the one speech server.

## The request (`app/api/tts/route.ts`)
- `GET` answers `{ configured }`; `POST { text }` fetches
  `POST /v1/audio/speech` with `{ input, response_format: "wav_stream", stream: true, model?, voice?,
  pre_process_prompt? }` and streams the body back unchanged (`audio/*`, `nosniff`, `no-store`).
- **`wav_stream` is the Android client's format, and the one a Kokoro server without ffmpeg still
  serves**: such a server refuses `mp3` outright with a 400, which is what made Listen fail
  end to end. Its RIFF header carries placeholder sizes (the server does not know the length while it
  writes), but the browser reads the length from the bytes: Chromium demuxes WAV with FFmpeg, which
  inferred 7.68 s from a header claiming 0xFFFFFFFF, so the bar's progress and its `ended` work as
  with a whole WAV. `mp3` is smaller over the wire; the speech server is the LAN machine next to
  pi-web's host, so that is not the cost worth paying for.
- **The server fetches, never the browser**: the speech server is the LAN machine next to pi-web's
  host, its address is the operator's setting, and a phone needs no second route to it. It also
  means the page never learns the address. The corollary is that the server must be reachable from
  the machine running pi-web.
- A chunk is at most `MAX_INPUT_CHARS` (8,000); a longer request is 413. The upstream's own error
  body is never echoed (it can carry the address or the text), only its status, **and both clients
  say that status**: the bar reads it off this body (`hooks/useSpeechPlayer.ts`), and the Android
  client throws a typed failure for it (`android/app/src/main/java/app/pimobile/data/TtsErrors.kt`,
  thrown by `media/TtsDataSource.kt`) whose message is the status alone — otherwise Media3 reports
  `ERROR_CODE_IO_UNSPECIFIED` where the server actually answered 400, which is exactly what a
  `response_format` the server does not serve looks like. Android's whole-message request and the
  web's chunking stay different on purpose (Android README "Text to speech"): Media3 plays the
  stream as it arrives, so the web's short first chunk solves a wait Android does not have.
  `redirect: "error"`:
  a 3xx would re-issue the POST to wherever it points, from this machine (the same rule as
  `lib/provider-usage.ts`). The route aborts upstream when the page goes away, and times out at 120 s. `isApiRequestAllowed` and
  `hasJsonContentType` guard it like every other POST.
- No API key: an unauthenticated OpenAI-compatible server is what the Android client talks to. A
  server needing one would need a settings field first.
- **The address comes only from the server's own file**, never from the page's request: the fetch goes
  out from this machine, so a page that could name the URL could make pi-web reach anything it can
  see. A chunk therefore speaks with whatever is configured at the moment it is sent; saving a new
  server mid-read applies from the next chunk, which is the operator's own action while watching.

## The sanitizer (`lib/tts-text.ts`)
- `sanitizeForSpeech()` is `TtsText.kt` ported, and `lib/tts-text.test.mjs` runs that file's own
  cases so the two stay equal. It drops code fences (an unclosed one at the end too) and images,
  keeps link labels, keeps numbered-list steps, and strips every other marker.
- **No RegExp lookbehind** (AGENTS.md, Old Safari: Safari parses it only from 16.4 and this is
  client code): `(?<=\s|^)` becomes `(^|\s)` with the leading space put back from the capture group,
  and `(?<=\S)` in front of a closing marker becomes a trailing `\S` inside the group.
- `speechPreview()` is the bar's title: the flattened text, cut at 60 characters without splitting a
  surrogate pair.

## The player (`lib/tts-player.ts`, `hooks/useSpeechPlayer.ts`)
- **One player, owned by the page** (`AppShell`, beside `useAudio`), not by a chat: the main chat and
  a subagent's/side-chat panel (`SessionChatPanel`) both put Listen on their messages, and one bar
  controls them. `ChatWindow` takes the controller as the `speech` prop; only the main chat renders
  the bar (`!panel`), since a right-panel tab is not the place for one.
- A message is spoken in **chunks**, and the **first one is deliberately short**
  (`speechPieces`: `SPEECH_FIRST_CHUNK_CHARS`, then `SPEECH_CHUNK_RAMP` × everything spoken before,
  up to `SPEECH_MAX_CHUNK_CHARS`). The reason is the buffer below: the player speaks a whole
  chunk's Blob, so the wait for the first word **is** that chunk's whole synthesis. Measured on
  the operator's Kokoro at 21.4 ms of synthesis and 73.4 ms of speech per character (3.42× real
  time), a uniform 1200-character ceiling put the first word at ~21 s (p90 ~25 s) over 1200 real
  messages; 200 brings it to ~3.6 s (p90 ~4.2 s), keeps the median message at three chunks, and
  cuts inside a sentence in 2.6% of cases — at a space, since the chunker's last resort is a word
  boundary. The ramp exists only for the jump out of that short chunk: a chunk is asked when the
  previous one's audio landed, so its synthesis has to fit in the audio still in hand, and
  2 × cumulative sits under the 2.42× boundary (worst measured ratio 3.35). **No floor** on the
  grown ceiling: a floor breaks the guarantee (60-character first chunk + a 200 floor = 1.3 s of
  audio against 4.3 s of synthesis, voice stops), while geometric growth catches up by itself.
- **One request in flight — `AHEAD` is 1, and 2 is a regression.** A speech server's queue is a
  stack: three requests sent in one tick to the operator's server came back in the reverse order,
  so the chunk the player needed first landed last and its word waited 34.8 s instead of 5.8. Two
  prefetches in the same tick therefore cost more than they save; one in flight cannot be
  overtaken, and 3.42× real time keeps the queue ahead of the reader alone (verified: zero
  mid-message stalls over those 1200 messages). This is a property of that server's queue, inferred
  from behaviour, not from its code — a server that synthesizes in parallel would only lose the
  overlap, never the order.
- Each chunk's object URL is revoked when it ends, exactly once (`releaseUrl`), so a long
  message never sits in memory whole. `released` is per play: `stop()` clears it, or the set would
  grow for the page's whole life (benign — a revoke of a revoked URL is a spec no-op — but unbounded).
- One shared `<audio>` element. `unlock()` plays an 80 ms silent WAV (640 samples, 1324 bytes — the
  header's sizes are the payload's, since a decoder stricter than Chromium's refuses a trimmed clip)
  inside the click that starts
  playback (iOS starts a page's audio only from a gesture), then `pause()`s it; the real chunks
  reuse the element, which is why a chunk fetched minutes later still plays without a gesture. Its
  cleanup clears only the silent clip — checked against the element's `src` — so a chunk that
  already took the element is never cleared by it. (A resolved `play()` settles in a microtask, so
  in practice the cleanup always ran first; the check is the element's owner, not timing.)
- **AbortError is a pause, not a block**: the WHATWG pause steps reject a pending
  `play()` with `AbortError`. Pressing Pause while the first chunk is still starting used to
  surface "This browser would not play the audio" and end the reading; `isAbort()` keeps it paused
  and resumable. A media `error` event (a 200 the browser cannot decode) is the opposite: it ends
  the bar with a notice, rather than leaving it "playing" over silence with the prefetched chunks'
  URLs held.
- **The notice names the cause, in the page's language**: neither the route nor the player returns a
  sentence. The route answers a refusal with `{ error, failure }` — the English `error` for logs, the
  `failure` a code (`{ code: "upstream", status }` or `{ code: "unreachable" }`) — and `fetchAudio`
  returns `Blob | { failure } | null`; `lib/tts-player.ts` adds its own codes (`playback`, `unlock`,
  `empty`, `generic`). `components/AppShell.tsx` turns the code into the localized notice
  (`chat.listenFailed` around a `ttsError.*` reason), so a zh page is never handed
  `the speech server answered HTTP 400`. The status is the whole point of a refusal — a server that
  does not serve the format asked for says so with a 400, which nothing else in the page reports.
  `unlock` exists because the silent clip may be what a strict browser refused; without it the later
  `play()` would report a plain playback block and point at the wrong stage.
- A loop from a replaced message only deletes its chunk's `chunks[index]` while it is still the live
  generation: keyed by index, a stale delete dropped the new message's prefetch at that index,
  re-synthesizing a chunk and leaking the orphaned fetch's URL.
- **Progress is not state**: the player keeps `currentProgress`, and the bar draws its line on its own
  animation frame straight into the DOM. Emitting it through React re-rendered the whole `AppShell`
  (sidebar and virtualized tree included) at 60 fps for the whole reading.
- Play/pause is `audio.paused`; speed is `playbackRate` (no re-synthesis, as the Android client) and
  is kept per browser (`pi-speech-speed`), so the next message starts as fast as the last one ended.
  **A pause stops the progress frame and a resume re-arms it** (`resumeTicking`, stored by `tick()`):
  calling `tick()` again would snap progress back to the chunk's start, so the resume restarts the
  frame from the live `currentTime`. A failed chunk or a blocked `play()` ends the bar with a notice.
- `loading` (the first chunk on its way) shows a spinner in the bar and in the message's footer;
  the rest of the time the footer's action reads "Listen", "Pause" while that message is playing
  (the bar's × stops it), and "Play" once it is paused — `listen.paused` is the footer's too, not
  only the bar's — and it stays visible then.

## The bar (`components/SpeechBar.tsx`)
Under the chat's toolbar, above the message list, in the main chat only: play/pause (or a spinner
while synthesizing), the message's first words, a progress line, the speed (0.5–2×, the Android
client's list), and a close that stops the reading. The speed menu takes Escape itself
(`preventDefault` + `stopPropagation`, as `ModelSelector` does) so closing it never reaches the
global shortcut that stops the running agent. It is the fork's own row — the Android bar is
Telegram's floating bubble; the web has the layout for a strip, so it reads as another of the chat's
own rows, like the Agents strip.

## The action (`components/MessageView.tsx`)
- Its key leads with the **session id** (`components/ChatWindow.tsx`: `${session?.id ?? sessionIdRef.current ?? ""}:${keyPrefix}:${messageKey}`).
  A side chat is a Fork copy that keeps its entries' ids, so the parent's message and its copy render
  the same `messageKey`; one player serves both windows, so without the session both footers would
  highlight and a click in the panel would toggle the reading started in the other window. 
- On a finished assistant message with text (`!isStreaming`, text blocks non-empty), beside Copy and
  in the same hover row. **On a touch screen the row is always shown** (`showActions = hovered ||
  isMobile`): there is no hover to reveal it, and the Android footer is always shown too. Absent while no server is configured
  (`hooks/useSpeechSettings.ts` → `GET /api/tts`).
- It reads the same text Copy takes (the joined text blocks), **not** the process group or
  `WrittenFiles`. Its key is `<keyPrefix>:<messageKey>` from `ChatWindow` — the message's rendering
  key with the view's prefix — not the entry id: a message sent this run has no entry id until the
  file is read again. The prefix matters: a final assistant message shows twice (its process part in
  the fold, its answer under it), and one shared key made the answer's press pause the process
  part's reading instead of starting its own.
- `Listen` is one object (`lib/tts-player.ts`'s `ListenAction`) so `MessageView`'s `memo` skips a
  message whose action did not change; `ChatWindow` puts it in the message-list memo's deps and
  gates it on configuration.

## Failure surface
A speech failure that belongs to the page — not a chat's notice shelf, because the panel has no
composer to put one under — shows in `components/AppNotice.tsx`, the page's one-line bottom notice,
localized through `chat.listenFailed` at the point it is set (`AppShell`).
A success is silent: the Android client shows no toast for a message that started playing, and
neither does this.

## Not ported
- **Background and screen-off playback**: the Android client's point of the Media3
  `MediaSessionService` (a lockscreen notification, audio focus paused during a call or dictation).
  The web's `<audio>` stops with the tab; a page hidden or backgrounded keeps it playing only as far
  as the browser allows. Porting it would mean the page keeping its audio element alive across a
  navigation, which this feature deliberately does not (one player per page, its bar in the main
  chat, stopped when its message is replaced).
- **An API key**: the Android client talks to an unauthenticated server; so does this route. A
  server needing one would need a settings field first.
- **A cache**: the Android plan had a `cacheDir/tts/<sha1>` per (text, voice, model); this player
  streams each chunk and revokes its URL when it ends, so a replay refetches. A whole message is a
  few requests and Kokoro runs far faster than real time, so the cache bought speed a LAN does not
  need; it would also have to live client-side (the server would hold audio for every message), and
  a page's blob store is not the place for that.
- **The composer's slim Listen footer**: the Android client gives the message that opened a blocking
  extension dialog a Listen-only footer, because its composer is replaced. The fork's web client keeps
  the composer behind the inline card (`docs/agents/chat-ui.md`), so the message's own footer is still
  there and this needs no counterpart.

## Tests
`lib/tts-text.test.mjs` (the Android cases), `lib/tts-settings.test.mjs` (address, endpoint, body,
speeds, chunking), `app/api/tts/route.test.mjs` (a real local speech server: request shape, streamed
body, refusals, damaged file, unknown keys kept), `components/SpeechListen.test.mjs` (the action's
presence, key, text, active state).
