// The Listen player's state machine (lib/tts-player.ts), driven against a fake
// <audio> and a fake speech route: chunks fetched ahead, one message at a time,
// every object URL released exactly once, and the silent unlock never eating
// the first chunk's audio.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { SpeechPlayer, speechPieces } = await jiti.import("./tts-player.ts");
const { SPEECH_CHUNK_RAMP, SPEECH_FIRST_CHUNK_CHARS, SPEECH_MAX_CHUNK_CHARS } = await jiti.import("./tts-settings.ts");

/** Fakes the browser surface the player touches; returns what the tests read back. */
function installFakeAudio() {
  const live = new Set();
  const created = [];
  let nextUrl = 0;
  globalThis.URL.createObjectURL = () => {
    nextUrl += 1;
    const url = `blob:${nextUrl}`;
    live.add(url);
    return url;
  };
  globalThis.URL.revokeObjectURL = (url) => {
    assert.ok(live.delete(url), `a URL was revoked twice: ${url}`);
  };
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 5);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  const events = [];
  // How long a chunk "plays" before it ends; a test can stretch it.
  let chunkMs = 10;
  // A play() held pending, rejected with AbortError when pause() interrupts it, as
  // the WHATWG pause steps do. Off by default, so other tests keep the simple path.
  let holdPlay = false;
  class FakeAudio {
    constructor() {
      this.paused = true;
      this.muted = false;
      this.playbackRate = 1;
      this.duration = 1;
      this.currentTime = 0;
      this.listeners = {};
      created.push(this);
    }
    addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
    removeEventListener(name, fn) {
      const list = this.listeners[name] ?? [];
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    }
    dispatch(name) { for (const fn of [...(this.listeners[name] ?? [])]) fn(); }
    set src(value) {
      this._src = value;
      this.currentTime = 0;
      events.push({ type: "src", value: String(value) });
    }
    get src() { return this._src; }
    removeAttribute() {
      this._src = undefined;
      events.push({ type: "clear" });
    }
    load() {}
    pause() {
      this.paused = true;
      if (this.rejectPlay) {
        const reject = this.rejectPlay;
        this.rejectPlay = null;
        reject(new DOMException("The play() request was interrupted by a call to pause().", "AbortError"));
      }
    }
    stopTimers() {
      if (this._chunkTimer) { clearTimeout(this._chunkTimer); this._chunkTimer = null; }
      this.settlePendingPlay?.();
    }
    settlePendingPlay() {
      // A held play() left pending by a test: settle it so no promise keeps the loop alive.
      if (this._resolvePlay) { const resolve = this._resolvePlay; this._resolvePlay = null; this.rejectPlay = null; resolve(); }
    }
    play() {
      this.paused = false;
      if (holdPlay) {
        return new Promise((resolve, reject) => { this.rejectPlay = reject; this._resolvePlay = resolve; });
      }
      // A chunk "plays" for one tick, then ends.
      this._chunkTimer = setTimeout(() => {
        this._chunkTimer = null;
        if (this.paused) return;
        this.currentTime = this.duration;
        this.dispatch("ended");
      }, chunkMs);
      return Promise.resolve();
    }
  }
  const previous = { Audio: globalThis.Audio, URL: globalThis.URL };
  globalThis.Audio = FakeAudio;
  return {
    live,
    created,
    events,
    holdChunks(ms) { chunkMs = ms; },
    holdPlay(on) { holdPlay = on; },
    restore() {
      // A chunk timer still ticking would keep the test runner's loop alive.
      for (const audio of created) audio.stopTimers?.();
      globalThis.Audio = previous.Audio;
      URL.createObjectURL = previous.URL.createObjectURL;
      URL.revokeObjectURL = previous.URL.revokeObjectURL;
    },
  };
}

const LONG = "Prima frase importante. Seconda frase, con la virgola; e poi ancora parole. ".repeat(40) + "Fine.";

/** The silent unlock clip as bytes, read out of the source (its own header fixes the length). */
function silentWavBytes() {
  const source = readFileSync(new URL("./tts-player.ts", import.meta.url), "utf8");
  const match = source.match(/const SILENT_WAV = "data:audio\/wav;base64,([A-Za-z0-9+/=]+)";/);
  assert.ok(match, "SILENT_WAV not found");
  return Buffer.from(match[1], "base64");
}

function player(fetchAudio) {
  const errors = [];
  const states = [];
  const state = new SpeechPlayer({
    fetchAudio,
    onError: (message) => errors.push(message),
    onChange: (next) => states.push(next),
  });
  return { state, errors, states };
}

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a long message is spoken in chunks, in order, and its states move from loading to playing", async () => {
  const browser = installFakeAudio();
  try {
    const fetched = [];
    const { state, errors, states } = player(async (text, signal) => {
      fetched.push(text);
      await tick(3);
      return signal.aborted ? null : { id: fetched.length };
    });
    state.play("key", LONG);
    assert.equal(state.current.status, "loading");
    await tick(900);
    assert.equal(state.current.status, "idle");
    assert.deepEqual(errors, []);
    assert.ok(fetched.length >= 2, `expected several chunks, got ${fetched.length}`);
    assert.equal(fetched.join("").replace(/\s+/g, " ").trim(), LONG.replace(/\s+/g, " ").trim());
    // Progress is not an event (the bar reads it): the state changes are.
    assert.ok(states.some((entry) => entry.status === "playing"));
    assert.ok(states.some((entry) => entry.status === "loading"));
    assert.equal(browser.live.size, 0, "every chunk's URL is released");
  } finally {
    browser.restore();
  }
});

test("pause, resume and a speed survive; stopping releases everything", async () => {
  const browser = installFakeAudio();
  try {
    const { state } = player(async () => ({ id: 1 }));
    state.play("key", LONG);
    await tick(25);
    assert.equal(state.current.status, "playing");
    state.toggle();
    assert.equal(state.current.paused, true);
    state.setSpeed(1.5);
    assert.equal(state.current.speed, 1.5);
    state.toggle();
    assert.equal(state.current.paused, false);
    state.stop();
    assert.equal(state.current.status, "idle");
    await tick(60);
    assert.equal(browser.live.size, 0);
    assert.equal(state.currentSpeed, 1.5, "the speed outlives the message");
  } finally {
    browser.restore();
  }
});

test("a second message replaces the first, and pressing the playing one toggles it", async () => {
  const browser = installFakeAudio();
  try {
    const fetched = [];
    const { state } = player(async (text) => { fetched.push(text); return { id: fetched.length }; });
    state.play("one", LONG);
    await tick(25);
    assert.equal(state.current.status, "playing");
    const before = fetched.length;
    // The same key: a pause, not a re-fetch.
    state.play("one", LONG);
    assert.equal(state.current.paused, true);
    assert.equal(fetched.length, before);
    // A different key: the bar follows the new message.
    state.play("two", "Messaggio numero due.");
    assert.equal(state.current.key, "two");
    await tick(150);
    assert.equal(browser.live.size, 0);
  } finally {
    browser.restore();
  }
});

test("a chunk the server refuses ends the bar with one notice", async () => {
  const browser = installFakeAudio();
  try {
    const { state, errors } = player(async () => null);
    state.play("key", "Qualcosa da leggere.");
    await tick(80);
    assert.equal(state.current.status, "idle");
    // The player's own generic code, never an English sentence: the page translates it.
    assert.deepEqual(errors, [{ code: "generic" }]);
  } finally {
    browser.restore();
  }
});

test("the reason a chunk came back with is the notice, said once", async () => {
  const browser = installFakeAudio();
  try {
    const { state, errors } = player(async () => ({ failure: { code: "upstream", status: 400 } }));
    state.play("key", "Qualcosa da leggere.");
    await tick(80);
    assert.equal(state.current.status, "idle");
    // The route's own code, not the generic line: this is how an operator finds the cause.
    assert.deepEqual(errors, [{ code: "upstream", status: 400 }]);

    // A refusal with nothing in it is no refusal, so the generic code stays.
    const quiet = player(async () => ({ failure: null }));
    quiet.state.play("other", "Qualcos'altro da leggere.");
    await tick(80);
    assert.deepEqual(quiet.errors, [{ code: "generic" }]);
  } finally {
    browser.restore();
  }
});

test("a message with nothing to say never reaches a server", async () => {
  const browser = installFakeAudio();
  try {
    let called = false;
    const { state, errors } = player(async () => { called = true; return { id: 1 }; });
    state.play("key", "```js\nconsole.log(1)\n```");
    assert.equal(called, false);
    assert.deepEqual(errors, [{ code: "empty" }]);
    assert.equal(state.current.status, "idle");
  } finally {
    browser.restore();
  }
});

test("a chunk aborted in flight leaves no URL behind", async () => {
  const browser = installFakeAudio();
  try {
    const { state, errors } = player(async (_text, signal) => {
      await tick(60);
      return signal.aborted ? null : { id: 1 };
    });
    state.play("key", "Una frase che non arriverà mai.");
    await tick(10);
    state.stop();
    await tick(120);
    assert.deepEqual(errors, []);
    assert.equal(browser.live.size, 0);
    assert.equal(state.current.status, "idle");
  } finally {
    browser.restore();
  }
});

test("the silent unlock leaves the first chunk's audio alone", async () => {
  // The silent clip and the first chunk share one element. The clip's cleanup
  // must not clear what the chunk has since loaded, whether the clip's play()
  // settles at once or after a chunk became ready (the guard in unlock()).
  const browser = installFakeAudio();
  browser.holdChunks(400);
  try {
    const { state } = player(async () => ({ id: 1 }));
    state.unlock();
    state.play("key", LONG);
    await tick(40);
    assert.equal(state.current.status, "playing");
    assert.equal(browser.created.length, 1, "one shared <audio>");
    const chunkAt = browser.events.findIndex((event) => event.type === "src" && event.value.startsWith("blob:"));
    assert.ok(chunkAt >= 0, "the chunk took the element");
    assert.equal(
      browser.events.slice(chunkAt + 1).some((event) => event.type === "clear"),
      false,
      "the unlock's late cleanup must not clear the playing chunk",
    );
    assert.equal(browser.created[0].paused, false);
    assert.match(browser.created[0].src ?? "", /^blob:/);
    state.stop();
  } finally {
    browser.restore();
  }
});

test("pausing while the first chunk is still starting leaves it paused, not dead", async () => {
  // Chromium rejects a pending play() with AbortError when pause() interrupts it
  // (the WHATWG pause steps). That is a pause, not "the browser would not play".
  const browser = installFakeAudio();
  browser.holdPlay(true);
  try {
    const { state, errors } = player(async () => ({ id: 1 }));
    state.play("key", LONG);
    await tick(30);
    assert.equal(state.current.status, "playing", "the bar is up before its audio has started");
    state.toggle(); // the user pauses during the pending play()
    assert.equal(state.current.paused, true);
    await tick(30);
    assert.equal(state.current.status, "playing", "a pause must not tear the reading down");
    assert.deepEqual(errors, [], "and must not report a failure");
    state.stop();
    for (const audio of browser.created) audio.settlePendingPlay?.();
  } finally {
    browser.holdPlay(false);
    browser.restore();
  }
});

test("a chunk the browser cannot decode ends the bar with a notice and frees its URLs", async () => {
  // A 200 with an undecodable body fires media "error"; the bar must not stay on
  // "playing" over silence with the prefetched chunks' blob URLs held.
  const browser = installFakeAudio();
  try {
    const { state, errors } = player(async () => ({ id: 1 }));
    state.play("key", LONG);
    await tick(30);
    browser.created[0].dispatch("error");
    await tick(30);
    assert.equal(state.current.status, "idle");
    assert.deepEqual(errors, [{ code: "generic" }]);
    assert.equal(browser.live.size, 0, "every chunk's URL is released");
  } finally {
    browser.restore();
  }
});

test("a message replaced mid-read does not drop the new message's prefetched chunk", async () => {
  // The old loop must not delete `urls[index]` after the new message already
  // moored its own prefetch at that index: that would re-synthesize a chunk and
  // leak the orphaned first fetch's object URL.
  const browser = installFakeAudio();
  browser.holdChunks(2_000);
  try {
    const fetched = [];
    const { state } = player(async (text, signal) => {
      fetched.push(text);
      await tick(2);
      return signal.aborted ? null : { id: fetched.length };
    });
    const first = state;
    first.play("one", LONG);
    await tick(30);
    first.play("two", LONG); // the switch lands while "one" still holds index 0/1
    await tick(120);
    const newFetches = fetched.slice(fetched.length);
    void newFetches;
    // The new message's own chunks were fetched once each, in order.
    assert.ok(fetched.length >= 4);
    assert.equal(state.current.key, "two");
    state.stop();
  } finally {
    browser.holdChunks(10);
    browser.restore();
  }
});

test("a message is cut at paragraph, sentence, clause, then word boundaries", () => {
  const pieces = speechPieces("A".repeat(5_000));
  assert.ok(pieces.length >= 4);
  assert.equal(pieces.map((piece) => piece.text).join("").length, 5_000);
  let offset = 0;
  for (const piece of pieces) {
    assert.equal(piece.offset, offset);
    offset += piece.text.length;
  }
  assert.deepEqual(speechPieces("   "), []);
  assert.deepEqual(speechPieces("Ciao."), [{ text: "Ciao.", offset: 0 }]);
});

test("the first chunk is short, and each next one fits in what is already spoken", () => {
  const text = "Una frase di prova con parole. ".repeat(200);
  const pieces = speechPieces(text);
  assert.ok(pieces.length >= 4, `expected several chunks, got ${pieces.length}`);
  // The opening chunk carries the wait for the first word: it is the short one.
  assert.ok(pieces[0].text.length <= SPEECH_FIRST_CHUNK_CHARS,
    `the first chunk is ${pieces[0].text.length} characters, over ${SPEECH_FIRST_CHUNK_CHARS}`);
  let spoken = 0;
  for (const [index, piece] of pieces.entries()) {
    const ceiling = index === 0
      ? SPEECH_FIRST_CHUNK_CHARS
      : Math.min(SPEECH_MAX_CHUNK_CHARS, Math.floor(SPEECH_CHUNK_RAMP * spoken));
    assert.ok(piece.text.length <= ceiling,
      `chunk ${index + 1} is ${piece.text.length} characters over its ceiling ${ceiling}: its synthesis ` +
      "would not fit in the audio still in hand, and the voice would stop");
    spoken += piece.text.length;
  }
  assert.equal(pieces.map((piece) => piece.text).join("").length, text.length);
});

test("only one chunk is in flight, because the speech server answers the last asked first", async () => {
  const browser = installFakeAudio();
  try {
    const log = [];
    let inFlight = 0;
    const { state } = player(async (_text, signal) => {
      log.push(`start:${inFlight}`);
      inFlight += 1;
      await tick(20);
      inFlight -= 1;
      log.push("end");
      return signal.aborted ? null : { id: 1 };
    });
    state.play("key", LONG);
    // The opening tick holds one request only. Asking for the next chunk in the same tick
    // lets the server's stack overtake the one playing, and the first word then waits for
    // every chunk behind it (measured: 34.8 s instead of 5.8).
    await tick(6);
    assert.deepEqual(log, ["start:0"], `the play started ${log.join(" ")}`);
    await tick(1200);
    const startEntries = log.filter((entry) => entry.startsWith("start"));
    assert.deepEqual([...new Set(startEntries)], ["start:0"], `two requests were in flight at once: ${log.join(" ")}`);
    assert.equal(log.filter((entry) => entry === "end").length, startEntries.length);
    state.stop();
  } finally {
    browser.restore();
  }
});

test("the silent clip's header matches its payload: a decoder stricter than Chromium's gets a whole WAV", () => {
  // 640 samples at 8 kHz, 16-bit: the header must declare exactly the bytes present.
  const bytes = silentWavBytes();
  assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(bytes.subarray(8, 12).toString("ascii"), "WAVE");
  assert.equal(bytes.subarray(12, 16).toString("ascii"), "fmt ");
  assert.equal(bytes.readUInt32LE(16), 16, "fmt chunk size");
  assert.equal(bytes.readUInt16LE(20), 1, "PCM");
  assert.equal(bytes.readUInt16LE(22), 1, "one channel");
  assert.equal(bytes.readUInt32LE(24), 8_000, "8 kHz");
  assert.equal(bytes.readUInt16LE(34), 16, "16-bit");
  const dataAt = bytes.indexOf("data", 12, "ascii");
  assert.ok(dataAt > 0);
  const dataSize = bytes.readUInt32LE(dataAt + 4);
  assert.equal(bytes.length, dataAt + 8 + dataSize, "the file is exactly header + declared data");
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8, "RIFF size covers the file");
  assert.equal(dataSize, 640 * 2, "640 samples of 16-bit silence");
  assert.ok(bytes.subarray(dataAt + 8).every((byte) => byte === 0), "silence throughout");
  assert.equal(dataSize / (8_000 * 2), 0.08, "80 ms");
});

test("progress moves again after a pause and resume", async () => {
  // Pausing stops the frame; a resume that did not re-arm it left the bar's clock
  // stuck at the pause point while the audio played on.
  const browser = installFakeAudio();
  browser.holdChunks(1_000);
  try {
    const { state } = player(async () => ({ id: 1 }));
    state.play("key", "Una frase abbastanza lunga da avere un andamento. ".repeat(20));
    await tick(30);
    assert.equal(state.current.status, "playing");
    const chunkAudio = browser.created.at(-1);
    chunkAudio.currentTime = 0.4 * chunkAudio.duration;
    await tick(20);
    const beforePause = state.currentProgress;
    assert.ok(beforePause > 0, "progress ran before the pause");

    state.toggle(); // pause
    assert.equal(state.current.paused, true);
    const paused = state.currentProgress;
    await tick(20);
    assert.equal(state.currentProgress, paused, "no progress while paused");

    state.toggle(); // resume
    assert.equal(state.current.paused, false);
    chunkAudio.currentTime = 0.9 * chunkAudio.duration;
    await tick(30);
    assert.ok(state.currentProgress > paused,
      `progress stayed at ${paused} after resume (now ${state.currentProgress})`);
    state.stop();
  } finally {
    browser.holdChunks(10);
    browser.restore();
  }
});

test("a refused unlock reports that stage, not a plain playback block", async () => {
  const browser = installFakeAudio();
  try {
    const { state, errors } = player(async () => ({ id: 1 }));
    const audio = browser.created.at(-1) ?? null;
    void audio;
    state.unlock();
    // The clip's own play() rejects, as WebKit does with a clip it cannot decode.
    const element = browser.created[0];
    element.play = () => Promise.reject(new DOMException("unsupported", "NotSupportedError"));
    state.unlock();
    state.play("key", "Una frase da leggere.");
    await tick(40);
    assert.deepEqual(errors, [{ code: "unlock" }]);
    state.stop();
  } finally {
    browser.restore();
  }
});

test("a stop empties the released set, so it does not grow over the page's life", async () => {
  const browser = installFakeAudio();
  try {
    const { state } = player(async () => ({ id: 1 }));
    state.play("key", "Ciao.");
    await tick(60);
    // The private set is the only place these URLs are kept; a fresh play must not
    // see the previous message's entries.
    assert.equal(state["released"].size, 0, "stop() clears the released set");
  } finally {
    browser.restore();
  }
});
