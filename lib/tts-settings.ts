/**
 * The "Listen" settings of the speech server pi-web reads a message aloud
 * with (the Android client's Settings › Text to speech, server side): an
 * OpenAI-compatible audio server, addressed like one (`POST /v1/audio/speech`
 * with `stream: true`), which the machine running pi-web reaches. The values
 * live in `<agentDir>/pi-web-tts.json`, beside the other pi-web settings files,
 * as one object whose keys this build does not know are kept; no URL means
 * the feature is off and no Listen action shows. Client-safe: the panel and
 * the request builder share the shapes and checks here, and nothing in this
 * module touches the network.
 */

import type { SpeechFailure } from "./tts-player";

/** The file in the agent directory, not the browser: one speech server serves every page. */
export function ttsSettingsFileName(): string {
  return "pi-web-tts.json";
}

/**
 * The OpenAI-compatible speech endpoint a configured base or full URL means.
 * Built from the parsed URL, not by string concatenation: a base with a query
 * (`?key=abc`) or a fragment keeps them, and the path is appended to the
 * pathname rather than after the query, where a server would never see it.
 */
export function speechEndpoint(rawUrl: string): string {
  const normalized = rawUrl.trim().replace(/\/+$/, "");
  if (!normalized) return "";
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return "";
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  const appended = /\/v1\/audio\/speech$/.test(path) ? path
    : /\/v1$/.test(path) ? `${path}/audio/speech`
      : `${path}/v1/audio/speech`;
  // `new URL` with a path keeps search and hash as they were.
  return new URL(`${parsed.origin}${appended}${parsed.search}${parsed.hash}`).href;
}

/** What a Listen request says besides its endpoint; blank fields ask for the server's default. */
export interface SpeechSettings {
  /** The base URL or full endpoint; empty means the feature is off. */
  url: string;
  /** The model id, blank for the server's default. */
  model: string;
  /** The voice id, blank for the server's default. */
  voice: string;
  /** Send `pre_process_prompt: true` so the server rewrites the text before speaking (omnivoice). */
  preProcess: boolean;
}

export const EMPTY_SPEECH_SETTINGS: SpeechSettings = { url: "", model: "", voice: "", preProcess: false };

const MAX_URL_LENGTH = 2048;
const MAX_ID_LENGTH = 200;

/** How a stored or entered URL is read, or why it is refused. */
export type SpeechUrlResult =
  | { ok: true; value: string }
  | { ok: false; reason: "invalid" | "unsupported-scheme" };

/**
 * Accepts `192.168.1.11:8880`, `http://host:8880/`, `https://api.example/v1`…
 * as the Android client does, and refuses anything that is not http(s): the
 * server fetches it, so `file:`, `ftp:` and a bare word are not addresses.
 */
export function normalizeSpeechUrl(raw: unknown): SpeechUrlResult {
  if (typeof raw !== "string") return { ok: false, reason: "invalid" };
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return { ok: true, value: "" };
  if (trimmed.length > MAX_URL_LENGTH) return { ok: false, reason: "invalid" };
  // A scheme needs its `//host` to follow it, or `https://` alone would be read as a bare host.
  const candidate = /^[a-z][a-z0-9+.-]*:\/\/./i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false, reason: "unsupported-scheme" };
  // A host is a name with a dot, an IPv6 literal, or loopback: `http://https:` parses as a
  // one-word host, and nothing reaches a speech server there.
  const hostname = parsed.hostname.replace(/\.$/, "");
  const isName = hostname.includes(".") || hostname.includes(":") || hostname === "localhost";
  if (!hostname || !isName) return { ok: false, reason: "invalid" };
  if (parsed.username || parsed.password) return { ok: false, reason: "invalid" };
  return { ok: true, value: candidate };
}

function cleanId(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().slice(0, MAX_ID_LENGTH) : "";
}

/** Reads what a settings file or a panel body says, anything unknown left at its default. */
export function parseSpeechSettings(value: unknown): SpeechSettings {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { ...EMPTY_SPEECH_SETTINGS };
  const record = value as Record<string, unknown>;
  const url = normalizeSpeechUrl(record.url);
  return {
    // A stored URL this build refuses reads as off: Listen stays away rather than failing on every play.
    url: url.ok ? url.value : "",
    model: cleanId(record.model),
    voice: cleanId(record.voice),
    preProcess: record.preProcess === true,
  };
}

/**
 * A panel's draft as settings to save, or what is wrong with it. The panel
 * checks with this before asking the route, so a typed `file:` URL is said
 * in place and the route keeps its own check.
 */
export type SpeechSettingsResult =
  | { ok: true; settings: SpeechSettings }
  | { ok: false; reason: "invalid" | "unsupported-scheme" };

export function readSpeechSettingsDraft(draft: {
  url: string;
  model: string;
  voice: string;
  preProcess: boolean;
}): SpeechSettingsResult {
  const url = normalizeSpeechUrl(draft.url);
  if (!url.ok) return url;
  return {
    ok: true,
    settings: {
      url: url.value,
      model: cleanId(draft.model),
      voice: cleanId(draft.voice),
      preProcess: draft.preProcess === true,
    },
  };
}

export interface SpeechRequestBody {
  model?: string;
  input: string;
  voice?: string;
  pre_process_prompt?: true;
  response_format: "wav_stream";
  stream: true;
}

/**
 * The `POST /v1/audio/speech` body, as the Android client builds it.
 *
 * `wav_stream` is the Android client's own format (`data/TtsClient.kt`), and the
 * one a Kokoro server that ships without ffmpeg still serves: such a server
 * refuses `mp3` outright. Its RIFF header carries placeholder sizes, since the
 * server does not know the length while it writes, and the browser reads the
 * length back from the bytes anyway — Chromium demuxes WAV with FFmpeg, which
 * inferred 7.68 s from a header claiming 0xFFFFFFFF. So the bar's
 * `currentTime / duration` keeps working, and the player's chunks are whole
 * blobs regardless.
 */
export function speechRequestBody(settings: SpeechSettings, input: string): SpeechRequestBody {
  const body: SpeechRequestBody = { input, response_format: "wav_stream", stream: true };
  if (settings.model) body.model = settings.model;
  if (settings.voice) body.voice = settings.voice;
  if (settings.preProcess) body.pre_process_prompt = true;
  return body;
}

/**
 * The route's failure code for a refused chunk, read from its body's `failure`
 * field (`app/api/tts/route.ts`): a code and, for an upstream answer, its status.
 * Anything this build does not recognize reads as null, so the caller's generic
 * line covers it — the check is `readChunk`'s, not a page's.
 */
export function parseSpeechFailure(value: unknown): SpeechFailure | null {
  if (value === null || typeof value !== "object") return null;
  const { code, status } = value as { code?: unknown; status?: unknown };
  if (code === "upstream") {
    return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
      ? { code: "upstream", status }
      : null;
  }
  if (code === "unreachable" || code === "playback" || code === "unlock" || code === "empty" || code === "generic") {
    return { code };
  }
  return null;
}

/**
 * The longest chunk a Listen request asks for from the third chunk on, in
 * characters. Kokoro groups sentences into 175–250 token chunks internally, so this
 * splits only between requests. About 88s of speech per chunk at this server's pace,
 * and well under the route's ceiling.
 */
export const SPEECH_MAX_CHUNK_CHARS = 1_200;

/**
 * The first chunk's ceiling, in characters — deliberately far below the maximum, because
 * the player plays a whole chunk's Blob before it speaks anything (no progressive
 * playback), so the wait for the first word is that chunk's whole synthesis.
 *
 * Measured against the real server: 21.4 ms of synthesis per character and 73.4 ms of
 * speech per character (it synthesizes at 3.42× real time). At 200 the first word lands
 * around 3.6 s (4.2 s at p90) over 1200 of the operator's own messages, the message needs
 * three chunks rather than four, and only 2.6% of first chunks are cut inside a sentence
 * — and always at a space, since the chunker's last resort is a word boundary.
 */
export const SPEECH_FIRST_CHUNK_CHARS = 200;

/**
 * How much the next chunk may grow over everything already spoken: a chunk is asked for
 * when the previous one's audio landed, so its synthesis has to fit in the audio the
 * player still has in hand. The safe boundary is (3.42 − 1) ≈ 2.42× and the worst
 * measured ratio was 3.35, so this stays under it with margin.
 *
 * There is no floor on the grown ceiling on purpose: a floor would break the guarantee —
 * a 60-character first chunk with a 200 floor leaves 1.3 s of audio against 4.3 s of
 * synthesis, and the voice stops. The geometric growth catches up in a few chunks anyway.
 */
export const SPEECH_CHUNK_RAMP = 2;

const SPEECH_SPEEDS = [0.5, 1, 1.2, 1.5, 1.7, 2] as const;

/** The playback speeds the bar offers (the Android client's list); anything else reads as 1x. */
export function speechSpeed(value: unknown): number {
  const speed = typeof value === "number" ? value : Number(value);
  return (SPEECH_SPEEDS as readonly number[]).includes(speed) ? speed : 1;
}

export const SPEECH_SPEED_CHOICES: readonly number[] = SPEECH_SPEEDS;

/** "0.5x", "1x", "1.2x": the label a speed chip shows. */
export function formatSpeechSpeed(speed: number): string {
  return `${speed}×`;
}

/**
 * Where one chunk's speech starts and ends in a text: the deepest break
 * before `max` characters, the sentence mark before the word break. Text that
 * fits is one chunk.
 *
 * A chunk is asked for while the previous one plays, so the wait for a long
 * reply's first audio is one short request's, not the whole message's
 * synthesis: Kokoro synthesizes in about a third of real time, so a chunk the
 * player consumes faster than it arrives never runs ahead of the reader.
 */
export function speechChunkLength(text: string, max: number): number {
  if (text.length <= max) return text.length;
  const window = text.slice(0, max);
  const floor = Math.floor(max / 2);
  for (const pattern of [/\n/g, /[.!?…]["')\]]*\s/g, /[,;:]["')\]]*\s/g, /\s/g]) {
    let last = -1;
    for (const match of window.matchAll(pattern)) last = match.index + match[0].length;
    if (last >= floor) return last;
  }
  return max;
}
