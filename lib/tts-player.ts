"use client";

/**
 * The Listen bar's engine (the Android client's `TtsPlayer`): one `<audio>`
 * element, a queue of chunks asked for ahead of it, play/pause, a speed that
 * needs no re-synthesis, and one message at a time.
 *
 * A message is spoken in chunks, each asked of `/api/tts` while the previous
 * one plays (lib/tts-settings.ts, `speechChunkLength`), so a long reply's
 * first audio is one chunk's wait rather than the whole message's synthesis.
 * Each chunk's object URL is revoked when it ends, so a long message never
 * sits in memory at once.
 *
 * `unlock()` runs inside the click that starts playback: a page may start
 * audio only from a gesture (iOS most strictly), and the elements swapped in
 * later have none to offer. The one shared element plays a silent clip there
 * and is reused after.
 */

import {
  speechChunkLength,
  speechSpeed,
  SPEECH_CHUNK_RAMP,
  SPEECH_FIRST_CHUNK_CHARS,
  SPEECH_MAX_CHUNK_CHARS,
} from "./tts-settings";
import { speechPreview, sanitizeForSpeech } from "./tts-text";

/**
 * 80 ms of silence at 8 kHz (640 samples, 1324 bytes): enough for the element to
 * count as user-started. Sizes in the header are real — a payload trimmed under a
 * header still claiming 1280 bytes is what a decoder stricter than Chromium's
 * refuses, and this clip exists for iOS/WebKit.
 */
const SILENT_WAV = "data:audio/wav;base64,UklGRiQFAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";

/** A play() interrupted by pause()/stop(): the WHATWG pause steps reject the pending play with it. */
function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * The one chunk asked for ahead of the playing one — and only one, because a speech
 * server's queue is a stack: measured against the operator's Kokoro, three requests sent
 * in the same tick came back in the reverse order, so the chunk the player needed first
 * arrived last and its word waited 34.8 s instead of 5.8. One request in flight cannot be
 * overtaken, and the server's 3.42× real time keeps the queue ahead of the reader on its
 * own (lib/tts-settings.ts, `SPEECH_CHUNK_RAMP`).
 */
const AHEAD = 1;

export type SpeechState =
  | { status: "idle" }
  /** The first chunk is on its way: the bar shows a spinner. */
  | { status: "loading"; key: string; title: string; speed: number }
  | { status: "playing"; key: string; title: string; speed: number; paused: boolean };

/**
 * What one message's footer needs to offer Listen, kept as one object so
 * memoized messages take it unchanged (components/MessageView.tsx): absent
 * while no speech server is configured, which hides the action.
 */
export interface ListenAction {
  /** The message being read, by its rendering key (lib/message-keys.ts); null when none is. */
  activeKey: string | null;
  /** The message whose first audio is still on its way. */
  loadingKey: string | null;
  /** Whether the active message is paused. */
  paused: boolean;
  /** Reads a message read aloud (or pauses/resumes it when it is the one playing). */
  onListen: (key: string, markdown: string) => void;
}

/**
 * What a message could not be read with, as a code the page translates rather
 * than an English sentence (`AppShell` turns it into the notice): the route's
 * reasons (`app/api/tts/route.ts` says which status the speech server answered,
 * or that it was unreachable) and the player's own. Nothing a browser does not
 * already have belongs in it — never the address, never the text — so the
 * numeric `upstream` status is the route's own line with nothing else attached.
 */
export type SpeechFailure =
  | { code: "upstream"; status: number }
  | { code: "unreachable" | "playback" | "unlock" | "empty" | "generic" };

/**
 * One chunk's audio: what came back, or why it did not. `failure` is null where
 * the route said nothing usable, so the player's generic line covers it.
 */
export type SpeechAudio = Blob | { failure: SpeechFailure | null } | null;

export interface SpeechPlayerOptions {
  /** One chunk's audio, its refusal's failure, or null when the request went nowhere. */
  fetchAudio: (text: string, signal: AbortSignal) => Promise<SpeechAudio>;
  /** A message could not be read, and why, for a notice. */
  onError: (failure: SpeechFailure) => void;
  /** The bar's state changed (not progress: the bar reads `currentProgress` on its own frame). */
  onChange: (state: SpeechState) => void;
}

/** One chunk's object URL, and why it is missing when it is. */
interface Chunk {
  url: string | null;
  failure: SpeechFailure | null;
}

/** What a fetched chunk became: a reason comes instead of audio, never beside it. */
function readChunk(audio: SpeechAudio): Chunk {
  if (audio && "failure" in audio) return { url: null, failure: audio.failure };
  return { url: audio ? URL.createObjectURL(audio) : null, failure: null };
}

interface Piece {
  text: string;
  /** Its first character's place in the message, for the progress bar. */
  offset: number;
}

/**
 * Splits a sanitized message into the chunks its requests ask for: a short first one, so
 * the first word waits that chunk's synthesis rather than the message's, then each chunk
 * no bigger than `SPEECH_CHUNK_RAMP` × everything spoken before it — the synthesis of the
 * next chunk has to fit in the audio still in hand, since it is asked for only when the
 * previous one lands (one request in flight, `AHEAD`).
 */
export function speechPieces(text: string): Piece[] {
  const pieces: Piece[] = [];
  let rest = text;
  let offset = 0;
  let spoken = 0;
  while (rest.length > 0) {
    const ceiling = pieces.length === 0
      ? SPEECH_FIRST_CHUNK_CHARS
      : Math.min(SPEECH_MAX_CHUNK_CHARS, Math.floor(SPEECH_CHUNK_RAMP * spoken));
    const length = speechChunkLength(rest, ceiling);
    const chunk = rest.slice(0, length);
    if (chunk.trim()) pieces.push({ text: chunk, offset });
    offset += length;
    spoken += length;
    rest = rest.slice(length);
  }
  return pieces;
}

export class SpeechPlayer {
  private audio: HTMLAudioElement | null = null;
  private state: SpeechState = { status: "idle" };
  private progress = 0;
  private speed = 1;
  private generation = 0;
  private controller: AbortController | null = null;
  private pieces: Piece[] = [];
  private total = 0;
  private title = "";
  /** Each chunk's object URL, once asked for, and the reason it is missing when it is. */
  private chunks = new Map<number, Promise<Chunk>>();
  /** Every URL created this play, so one is revoked exactly once; `stop()` empties it. */
  private released = new Set<string>();
  /** Ends the chunk being awaited when the bar closes under it. */
  private finishChunk: (() => void) | null = null;
  private frame: number | null = null;
  /** Re-arms the frame after a pause: `tick()` stores it, `toggle()`'s resume runs it. */
  private resumeTicking: (() => void) | null = null;
  /** The silent clip was refused: the next play() reports `unlock` rather than a plain block. */
  private unlockFailed = false;

  constructor(private readonly options: SpeechPlayerOptions) {}

  get current(): SpeechState {
    return this.state;
  }

  get currentProgress(): number {
    return this.progress;
  }

  get currentSpeed(): number {
    return this.speed;
  }

  /** Must run inside a click, before the first `play()` of the page. */
  unlock(): void {
    const audio = this.element();
    audio.muted = true;
    audio.src = SILENT_WAV;
    void audio.play().catch((error: unknown) => {
      // Not reported here: the clip is a gesture, not a message, and a later
      // play() has its own failure. Recorded so a refusal there can say which
      // stage broke (a clip the decoder refused leaves the element unstarted).
      if (!isAbort(error)) this.unlockFailed = true;
    }).finally(() => {
      // Only the silent clip is ever cleared: the element belongs to a chunk once
      // one is playing, and its audio must never be paused or unset from here.
      audio.muted = false;
      if (audio.src !== SILENT_WAV) return;
      audio.pause();
      audio.removeAttribute("src");
    });
  }

  /** Reads a message aloud; whatever played before stops at once. Pressing it again pauses or resumes. */
  play(key: string, markdown: string): void {
    if (this.state.status !== "idle" && this.state.key === key) {
      this.toggle();
      return;
    }
    const text = sanitizeForSpeech(markdown);
    if (!text) {
      this.options.onError({ code: "empty" });
      return;
    }
    this.stop();
    const generation = this.generation;
    this.controller = new AbortController();
    this.pieces = speechPieces(text);
    this.total = Math.max(1, text.length);
    this.title = speechPreview(text);
    this.chunks = new Map();
    this.setProgress(0);
    this.ahead(0);
    this.setState({ status: "loading", key, title: this.title, speed: this.speed });
    void this.run(key, generation);
  }

  /** The bar's play/pause button. */
  toggle(): void {
    if (this.state.status !== "playing") return;
    const audio = this.element();
    if (audio.paused) {
      void audio.play().catch((error: unknown) => {
        // A pause that beat this resume rejects it: not a block, and nothing to report.
        if (isAbort(error)) return;
        this.fail(this.playbackFailure());
      });
      this.setState({ ...this.state, paused: false });
      // Pausing stopped the frame; without one the bar's clock stays at the pause
      // point though the audio moves. Re-arm it from the live time, not from
      // `tick()` — that resets progress to the chunk's start.
      this.resumeTicking?.();
    } else {
      audio.pause();
      this.setState({ ...this.state, paused: true });
      this.stopTicking();
    }
  }

  /** Applies a speed to the audio already playing and to every chunk after it. */
  setSpeed(value: number): void {
    this.speed = speechSpeed(value);
    if (this.audio) this.audio.playbackRate = this.speed;
    if (this.state.status !== "idle") this.setState({ ...this.state, speed: this.speed });
  }

  /** Ends the bar: the request in flight is aborted and every chunk's URL released. */
  stop(): void {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
    this.finishChunk?.();
    this.finishChunk = null;
    this.stopTicking();
    for (const pending of this.chunks.values()) {
      void pending.then((chunk) => { if (chunk.url) this.releaseUrl(chunk.url); });
    }
    this.chunks = new Map();
    this.pieces = [];
    // Every URL this play made has had its release registered above; the set is
    // per-play, so dropping it here cannot double-revoke anything (a revoke of a
    // revoked URL is a spec no-op).
    this.released.clear();
    this.resumeTicking = null;
    // A fresh message gets the gesture's benefit of the doubt: the clip's result
    // only explains the first play() after it.
    this.unlockFailed = false;
    const audio = this.audio;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    this.setProgress(0);
    this.setState({ status: "idle" });
  }

  /** Revokes a chunk's URL once, however many paths reach it (its end and a bar closing together). */
  private releaseUrl(url: string): void {
    if (this.released.has(url)) return;
    this.released.add(url);
    URL.revokeObjectURL(url);
  }

  private element(): HTMLAudioElement {
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.preload = "auto";
    }
    return this.audio;
  }

  /** The chunk at `index`, asked for once; the next `AHEAD` after it start here too. */
  private chunkAt(index: number): Promise<Chunk> {
    const cached = this.chunks.get(index);
    if (cached) return cached;
    const piece = this.pieces[index];
    const controller = this.controller;
    const pending = piece && controller
      ? this.options.fetchAudio(piece.text, controller.signal)
        .then(readChunk)
        .catch(() => ({ url: null, failure: null }))
      : Promise.resolve({ url: null, failure: null });
    this.chunks.set(index, pending);
    return pending;
  }

  private ahead(from: number): void {
    for (let index = from; index < from + AHEAD; index++) {
      if (index < this.pieces.length) void this.chunkAt(index);
    }
  }

  private async run(key: string, generation: number): Promise<void> {
    for (let index = 0; index < this.pieces.length; index++) {
      const chunk = await this.chunkAt(index);
      if (generation !== this.generation) {
        if (chunk.url) this.releaseUrl(chunk.url);
        return;
      }
      if (!chunk.url) {
        // Whatever the route said the speech server did: the generic line only when it said nothing.
        this.fail(chunk.failure ?? { code: "generic" });
        return;
      }
      this.ahead(index + 1);
      const played = await this.playUrl(chunk.url, index, key, generation);
      // Its audio is done with, so its URL goes now; a stop that already released it finds
      // nothing to do. A loop from a replaced message must not delete the new message's
      // entry at the same index: keyed by index, that would drop a prefetched chunk.
      if (generation === this.generation) this.chunks.delete(index);
      this.releaseUrl(chunk.url);
      if (!played || generation !== this.generation) return;
    }
    if (generation === this.generation) this.stop();
  }

  /** Plays one chunk's URL; resolves false when it failed or the bar closed under it. */
  private playUrl(url: string, index: number, key: string, generation: number): Promise<boolean> {
    return new Promise((resolve) => {
      const audio = this.element();
      const finish = (outcome: boolean | "error") => {
        audio.removeEventListener("ended", onEnd);
        audio.removeEventListener("error", onError);
        if (this.finishChunk === finishSelf) this.finishChunk = null;
        // The chunk is behind the reader whether it ended or not: the bar never stalls mid-message.
        if (outcome === true) this.setProgress((this.pieces[index + 1]?.offset ?? this.total) / this.total);
        if (outcome === "error" && generation === this.generation) this.fail({ code: "generic" });
        resolve(outcome === true && generation === this.generation);
      };
      const finishSelf = () => finish(false);
      const onEnd = () => finish(true);
      // A 200 the browser cannot decode: the chunk is broken, so the bar ends with a
      // notice rather than staying "playing" over silence with its URLs held.
      const onError = () => finish("error");
      audio.addEventListener("ended", onEnd);
      audio.addEventListener("error", onError);
      this.finishChunk = finishSelf;
      audio.src = url;
      audio.playbackRate = this.speed;
      this.setState({ status: "playing", key, title: this.title, speed: this.speed, paused: false });
      this.tick(index, generation);
      void audio.play().catch((error: unknown) => {
        // The user paused (or the bar closed) while this play was still pending: the
        // browser rejects it with AbortError. That is not a failure, and finishing the
        // chunk as "not played" would abandon the message instead of leaving it paused.
        if (isAbort(error)) return;
        if (this.finishChunk === finishSelf) this.fail(this.playbackFailure());
        else finish(false);
      });
    });
  }

  /**
   * Moves the bar's progress with the audio, between this chunk's start and its end.
   * Stores `resumeTicking` so a pause's `stopTicking()` can be undone without the
   * start-of-chunk reset below.
   */
  private tick(index: number, generation: number): void {
    const piece = this.pieces[index];
    const from = piece ? piece.offset : 0;
    const to = this.pieces[index + 1]?.offset ?? this.total;
    this.setProgress(from / this.total);
    const step = () => {
      const audio = this.audio;
      // Left paused, the frame chain dies here; `resumeTicking` restarts it on resume.
      if (!audio || generation !== this.generation || audio.paused) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        const fraction = Math.min(1, audio.currentTime / audio.duration);
        this.setProgress((from + (to - from) * fraction) / this.total);
      }
      this.frame = requestAnimationFrame(step);
    };
    this.resumeTicking = () => {
      if (generation !== this.generation) return;
      this.stopTicking();
      this.frame = requestAnimationFrame(step);
    };
    this.stopTicking();
    this.frame = requestAnimationFrame(step);
  }

  private stopTicking(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  /** Why a play() the browser refused failed: the clip it was unlocked with, or playback. */
  private playbackFailure(): SpeechFailure {
    return { code: this.unlockFailed ? "unlock" : "playback" };
  }

  private setProgress(progress: number): void {
    // Kept, never emitted: the bar draws it from its own animation frame, so a
    // 60 fps reading does not re-render the page.
    this.progress = progress;
  }

  private setState(state: SpeechState): void {
    this.state = state;
    this.options.onChange(state);
  }

  private fail(failure: SpeechFailure): void {
    this.stop();
    this.options.onError(failure);
  }
}
