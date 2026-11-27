// The Listen routes (lib/tts-settings.ts): the settings the panel saves, and
// the speech request the page's bar makes. The speech server is a real local
// one, so the POST really streams a body through the route.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-tts-route-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const speech = await jiti.import("./route.ts");
const settings = await jiti.import("./settings/route.ts");

/** A fake OpenAI-compatible speech server: records the request, answers four bytes. */
let seen = null;
let status = 200;
/** What the fake answers with; a streamed WAV is what `response_format: "wav_stream"` gets. */
let contentType = "audio/wav";
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    seen = { url: request.url, method: request.method, headers: request.headers, body: JSON.parse(body) };
    response.writeHead(status, { "Content-Type": contentType, Connection: "close" });
    response.end(Buffer.from([1, 2, 3, 4]));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

test.after(async () => {
  server.closeAllConnections();
  server.close();
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const headers = (extra = {}) => ({ host: "localhost", "Content-Type": "application/json", ...extra });
const put = (body, extra) => settings.PUT(new Request("http://localhost/api/tts/settings", {
  method: "PUT", headers: headers(extra), body: typeof body === "string" ? body : JSON.stringify(body),
}));
const speak = (body, extra) => speech.POST(new Request("http://localhost/api/tts", {
  method: "POST", headers: headers(extra), body: typeof body === "string" ? body : JSON.stringify(body),
}));

test("an empty settings file means no speech server and no Listen action", async () => {
  assert.deepEqual(await (await settings.GET()).json(), { url: "", model: "", voice: "", preProcess: false });
  assert.deepEqual(await (await speech.GET()).json(), { configured: false });
  assert.equal((await speak({ text: "ciao" })).status, 409);
});

test("a saved server is normalized the way the Android client normalizes it", async () => {
  const saved = await put({ url: "192.168.1.11:8880/", model: " kokoro ", voice: "if_sara" });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { url: "http://192.168.1.11:8880", model: "kokoro", voice: "if_sara", preProcess: false });
  assert.deepEqual(await (await speech.GET()).json(), { configured: true });

  const file = JSON.parse(await readFile(path.join(agentDir, "pi-web-tts.json"), "utf8"));
  assert.equal(file.version, 1);
  assert.equal(file.url, "http://192.168.1.11:8880");

  // A full endpoint, a base with /v1, and a bare host all work; only http(s) is accepted.
  for (const url of ["https://api.example/v1/audio/speech", "https://api.example/v1", "http://10.0.0.2:8000"]) {
    assert.equal((await put({ url })).status, 200, url);
  }
  for (const url of ["file:///etc/passwd", "ftp://host/x", "http://user:pass@host", "not a url"]) {
    assert.equal((await put({ url })).status, 400, url);
  }
  // A refused address never replaced what was saved.
  assert.equal((await (await settings.GET()).json()).url, "http://10.0.0.2:8000");
});

test("the route asks the server for the configured model and streams its audio back", async () => {
  await put({ url: `127.0.0.1:${port}`, model: "kokoro", voice: "if_sara", preProcess: true });
  seen = null;
  const response = await speak({ text: "Ciao mondo" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/wav");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3, 4]);
  assert.equal(seen.headers.accept, "audio/*");
  assert.equal(seen.url, "/v1/audio/speech");
  assert.equal(seen.method, "POST");
  assert.deepEqual(seen.body, {
    input: "Ciao mondo",
    response_format: "wav_stream",
    stream: true,
    model: "kokoro",
    voice: "if_sara",
    pre_process_prompt: true,
  });

  // A full endpoint URL is used as it is, never doubled.
  await put({ url: `http://127.0.0.1:${port}/v1/audio/speech` });
  const endpoint = await speak({ text: "x" });
  assert.equal(endpoint.status, 200, "endpoint status");
  await endpoint.arrayBuffer();
  assert.equal(seen.url, "/v1/audio/speech");
});

test("a type upstream says is not audio is still answered as audio", async () => {
  await put({ url: `127.0.0.1:${port}` });
  contentType = "text/html";
  try {
    const response = await speak({ text: "ciao" });
    assert.equal(response.status, 200);
    // Nothing that could render is ever handed to the page, and the audio still arrives.
    assert.equal(response.headers.get("content-type"), "audio/wav");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3, 4]);
  } finally {
    contentType = "audio/wav";
  }
});

test("an upstream failure is reported without echoing its body", async () => {
  status = 500;
  const response = await speak({ text: "ciao" });
  assert.equal(response.status, 502);
  const body = await response.json();
  // A message for logs and the page's localized line's key, never the upstream text.
  assert.equal(typeof body.error, "string");
  assert.doesNotMatch(body.error, /Ciao/);
  assert.deepEqual(body.failure, { code: "upstream", status: 500 });
  status = 200;
});

test("an unreachable server is reported as such", async () => {
  await put({ url: "127.0.0.1:1" });
  const response = await speak({ text: "ciao" });
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.failure.code, "unreachable");
});

test("the page cannot name the server: an address in the body is ignored", async () => {
  await put({ url: `127.0.0.1:${port}` });
  // Naming a dead address everywhere a request could: honouring any of them
  // would make the request fail instead of reaching the configured server.
  const response = await speak({
    text: "ciao",
    url: "http://127.0.0.1:1",
    settings: { url: "http://127.0.0.1:1", model: "m", voice: "v", preProcess: true },
  });
  assert.equal(response.status, 200, "the configured server answered");
  await response.arrayBuffer();
  // And none of the body's fields reached the upstream request.
  assert.equal(seen.body.model, undefined);
  assert.equal(seen.body.voice, undefined);
});

test("a settings body that is not an object is refused, not read as empty", async () => {
  await put({ url: `127.0.0.1:${port}` });
  for (const body of [null, [], 42, true, "x"]) {
    assert.equal((await put(body)).status, 400, JSON.stringify(body));
  }
  // The saved server survived every one of those.
  assert.equal((await (await settings.GET()).json()).url, `http://127.0.0.1:${port}`);
});

test("a corrupt settings file cannot lock the panel out, and a save repairs it", async () => {
  const { writeFile } = await import("node:fs/promises");
  const target = path.join(agentDir, "pi-web-tts.json");
  await writeFile(target, "{ 'url': 'not json' ");
  // The panel's own GET reads it as off, and a Save still writes.
  assert.deepEqual(await (await settings.GET()).json(), { url: "", model: "", voice: "", preProcess: false });
  const saved = await put({ url: "speech.lan:8880", model: "kokoro" });
  assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()));
  assert.deepEqual(JSON.parse(await readFile(target, "utf8")), { version: 1, url: "http://speech.lan:8880", model: "kokoro", voice: "", preProcess: false });
  // Turning the feature off is possible too.
  assert.equal((await put({ url: "" })).status, 200);
  assert.equal((await (await speech.GET()).json()).configured, false);
});

test("an upstream redirect is refused: only the configured address is contacted", async () => {
  const { createServer: createSecond } = await import("node:http");
  let reached = false;
  const target = createSecond((request, response) => {
    reached = true;
    response.writeHead(200, { "Content-Type": "audio/mpeg" });
    response.end("internal");
  });
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  const redirecting = createSecond((request, response) => {
    request.resume();
    response.writeHead(307, { Location: `http://127.0.0.1:${target.address().port}/admin` });
    response.end();
  });
  await new Promise((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
  try {
    await put({ url: `127.0.0.1:${redirecting.address().port}` });
    const response = await speak({ text: "ciao" });
    assert.equal(response.status, 502);
    assert.equal(reached, false, "the redirect target was never contacted");
  } finally {
    redirecting.closeAllConnections();
    redirecting.close();
    target.closeAllConnections();
    target.close();
  }
});

test("the text must be a non-empty, bounded string", async () => {
  await put({ url: `127.0.0.1:${port}` });
  assert.equal((await speak({})).status, 400);
  assert.equal((await speak({ text: "   " })).status, 400);
  assert.equal((await speak({ text: 42 })).status, 400);
  assert.equal((await speak({ text: "x".repeat(8_001) })).status, 413);
  assert.equal((await speak("{")).status, 400);
  assert.equal((await speak({ text: "x" }, { "Content-Type": "text/plain" })).status, 415);
});

test("a foreign origin and a foreign host are refused", async () => {
  await put({ url: `127.0.0.1:${port}` });
  assert.equal((await speak({ text: "x" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await put({ url: "http://h:1" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await speak({ text: "x" }, { host: "evil.example" })).status, 403);
});

test("a damaged settings file reads as off, and the route still refuses politely", async () => {
  const damaged = path.join(agentDir, "pi-web-tts.json");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(damaged, "{ not json");
  assert.deepEqual(await (await speech.GET()).json(), { configured: false });
  assert.equal((await speak({ text: "x" })).status, 409);
});

test("unknown fields survive a save, as a newer build may have written them", async () => {
  const { writeFile } = await import("node:fs/promises");
  const target = path.join(agentDir, "pi-web-tts.json");
  await writeFile(target, JSON.stringify({ futureKey: "kept", url: "http://old:1" }));
  await put({ url: "http://new.lan:2" });
  const file = JSON.parse(await readFile(target, "utf8"));
  assert.equal(file.futureKey, "kept");
  assert.equal(file.url, "http://new.lan:2");
});
