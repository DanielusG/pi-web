// The shapes behind the Listen action (lib/tts-settings.ts): the address the
// panel saves, the request body, the speeds the bar offers, and where a
// message is cut into requests.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  EMPTY_SPEECH_SETTINGS,
  SPEECH_MAX_CHUNK_CHARS,
  formatSpeechSpeed,
  normalizeSpeechUrl,
  parseSpeechFailure,
  parseSpeechSettings,
  readSpeechSettingsDraft,
  speechChunkLength,
  speechEndpoint,
  speechRequestBody,
  speechSpeed,
} = await jiti.import("./tts-settings.ts");

test("an address is normalized like the Android client's normalizeTtsUrl", () => {
  const value = (raw) => {
    const result = normalizeSpeechUrl(raw);
    return result.ok ? result.value : result.reason;
  };
  assert.equal(value(""), "");
  assert.equal(value("192.168.1.11:8880"), "http://192.168.1.11:8880");
  assert.equal(value("http://192.168.1.11:8880/"), "http://192.168.1.11:8880");
  assert.equal(value("  https://api.example/v1  "), "https://api.example/v1");
  assert.equal(value("file:///etc/passwd"), "unsupported-scheme");
  assert.equal(value("ftp://host/x"), "unsupported-scheme");
  assert.equal(value("not a url"), "invalid");
  assert.equal(value("http://user:pass@host"), "invalid");
  assert.equal(value("https://"), "invalid");
  assert.equal(value("http://intranet"), "invalid", "a one-word host is not a server address");
  assert.equal(value("localhost:8880"), "http://localhost:8880");
  assert.equal(value(42), "invalid");
});

test("the endpoint is /v1/audio/speech whatever a saved address stops at", () => {
  assert.equal(speechEndpoint(""), "");
  assert.equal(speechEndpoint("http://h:8880"), "http://h:8880/v1/audio/speech");
  assert.equal(speechEndpoint("http://h:8880/"), "http://h:8880/v1/audio/speech");
  assert.equal(speechEndpoint("http://h:8880/v1"), "http://h:8880/v1/audio/speech");
  assert.equal(speechEndpoint("http://h:8880/v1/audio/speech"), "http://h:8880/v1/audio/speech");
});

test("a query or fragment on the address keeps working, and the path is appended to the pathname", () => {
  // String concatenation put /v1/audio/speech after the query, where the server
  // never saw it (and into the fragment, where nothing is sent at all).
  assert.equal(speechEndpoint("http://speech.lan:8880?key=abc"), "http://speech.lan:8880/v1/audio/speech?key=abc");
  assert.equal(speechEndpoint("http://speech.lan:8880/#frag"), "http://speech.lan:8880/v1/audio/speech#frag");
  assert.equal(speechEndpoint("http://speech.lan:8880/v1/audio/speech?k=1"), "http://speech.lan:8880/v1/audio/speech?k=1");
  assert.equal(speechEndpoint("http://speech.lan:8880/v1/?k=1"), "http://speech.lan:8880/v1/audio/speech?k=1");
});

test("a stored file is read leniently and a refused address reads as off", () => {
  assert.deepEqual(parseSpeechSettings(null), EMPTY_SPEECH_SETTINGS);
  assert.deepEqual(parseSpeechSettings([1, 2]), EMPTY_SPEECH_SETTINGS);
  assert.deepEqual(parseSpeechSettings({ url: "file:///x", model: "m" }), { ...EMPTY_SPEECH_SETTINGS, model: "m" });
  assert.deepEqual(parseSpeechSettings({ url: "kokoro.lan:1", model: " k ", voice: 7, preProcess: "yes", extra: 1 }), {
    url: "http://kokoro.lan:1", model: "k", voice: "", preProcess: false,
  });
  assert.deepEqual(parseSpeechSettings({ url: "host:1" }).url, "", "a one-word host reads as off");
  assert.deepEqual(parseSpeechSettings({ url: "host.lan:1", model: "m".repeat(400) }).model.length, 200);
});

test("the panel's draft is checked before it is saved", () => {
  assert.deepEqual(readSpeechSettingsDraft({ url: "kokoro.lan:1", model: "k", voice: "v", preProcess: true }), {
    ok: true, settings: { url: "http://kokoro.lan:1", model: "k", voice: "v", preProcess: true },
  });
  assert.deepEqual(readSpeechSettingsDraft({ url: "file:///x", model: "", voice: "", preProcess: false }), {
    ok: false, reason: "unsupported-scheme",
  });
});

test("the request body omits blanks and asks for the Android client's streamed wav, as it does", () => {
  assert.deepEqual(speechRequestBody({ ...EMPTY_SPEECH_SETTINGS, url: "http://h" }, "ciao"), {
    input: "ciao", response_format: "wav_stream", stream: true,
  });
  assert.deepEqual(speechRequestBody({ url: "http://h", model: "kokoro", voice: "if_sara", preProcess: true }, "ciao"), {
    input: "ciao", response_format: "wav_stream", stream: true, model: "kokoro", voice: "if_sara", pre_process_prompt: true,
  });
});

test("the bar offers the Android client's speeds and labels them plainly", () => {
  assert.deepEqual([0.5, 1, 1.2, 1.5, 1.7, 2].map(speechSpeed), [0.5, 1, 1.2, 1.5, 1.7, 2]);
  for (const odd of [0, 3, Number.NaN, "1.2.3", null, undefined, "1.5"]) assert.equal(speechSpeed(odd), odd === "1.5" ? 1.5 : 1);
  assert.equal(formatSpeechSpeed(1), "1×");
  assert.equal(formatSpeechSpeed(1.2), "1.2×");
  assert.equal(formatSpeechSpeed(0.5), "0.5×");
});

test("a reply is cut at the deepest break before the chunk size", () => {
  const text = "Prima frase. Seconda frase, con una virgola; e poi ancora parole parole parole parole.";
  // A sentence mark outranks the comma, which outranks a space.
  assert.equal(text.slice(0, speechChunkLength(text, 40)), "Prima frase. Seconda frase, ");
  assert.equal(speechChunkLength(text, 1_000), text.length);
  // Nothing to break at: cut at the size exactly.
  assert.equal(speechChunkLength("x".repeat(300), 100), 100);
  // A break in the first half is too early: a space wins instead.
  const awkward = `${"a".repeat(55)}. ${"b".repeat(500)}`;
  assert.ok(speechChunkLength(awkward, 60) >= 55);
});

test("every chunk is non-empty and the whole message is spoken once", () => {
  const text = "Una frase. ".repeat(500).trim();
  let rest = text;
  const chunks = [];
  while (rest.length > 0) {
    const length = speechChunkLength(rest, SPEECH_MAX_CHUNK_CHARS);
    chunks.push(rest.slice(0, length));
    rest = rest.slice(length);
  }
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every((chunk) => chunk.trim().length > 0));
});

test("a route failure is read as a code, and anything unknown reads as none", () => {
  // The page keys its localized notice on this; a shape this build does not know
  // falls back to the player's generic line instead of an English sentence.
  assert.deepEqual(parseSpeechFailure({ code: "upstream", status: 400 }), { code: "upstream", status: 400 });
  for (const code of ["unreachable", "playback", "unlock", "empty", "generic"]) {
    assert.deepEqual(parseSpeechFailure({ code }), { code });
  }
  for (const value of [
    null, undefined, "unreachable", 400, [], {},
    { code: "upstream" },
    { code: "upstream", status: "400" },
    { code: "upstream", status: 99 },
    { code: "upstream", status: 600 },
    { code: "upstream", status: 400.5 },
    { code: "nonsense" },
  ]) {
    assert.equal(parseSpeechFailure(value), null, JSON.stringify(value));
  }
});
