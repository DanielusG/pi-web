// The page's one speech-availability store (hooks/useSpeechSettings.ts): one
// fetch shared by every chat, a refresh that aborts the load in flight, and a
// failed read that is retried rather than read as "no speech server". The module
// runs in a VM with the host's timers and promise so its async chain crosses the
// boundary cleanly.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("./useSpeechSettings.ts", import.meta.url), "utf8");
const script = new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText);

const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A fresh module per fixture (its state is module-level). `responses` is a queue
 * the fetch stub drains; a function value is called for the request. The
 * stand-in useSyncExternalStore subscribes once, as a mounted chat does.
 */
function fixture({ responses = [() => ({ ok: true, configured: true })] } = {}) {
  const requests = [];
  const notifications = [];
  const unsubscribes = [];
  const exports = {};
  script.runInNewContext({
    exports,
    require(id) {
      if (id !== "react") throw new Error(`Unexpected import ${id}`);
      return {
        // Every call subscribes, as a separately mounted chat does.
        useSyncExternalStore(subscribe, getSnapshot /*, getServerSnapshot */) {
          unsubscribes.push(subscribe(() => notifications.push(getSnapshot())));
          return getSnapshot();
        },
      };
    },
    window: {},
    fetch(url, init) {
      const next = responses.length > 1 ? responses.shift() : responses[0];
      const record = { url: String(url), signal: init?.signal };
      requests.push(record);
      return Promise.resolve().then(() => next(record));
    },
    // Unref'd so a pending retry timer does not keep the test runner alive.
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); id.unref?.(); return id; },
    clearTimeout, AbortController, DOMException, Promise, console,
  });
  return {
    ...exports,
    requests,
    notifications,
    get last() { return notifications.at(-1); },
    unmount() { for (const unsubscribe of unsubscribes.splice(0)) unsubscribe(); },
  };
}

const answer = (configured) => () => ({ ok: true, json: async () => ({ configured }) });
const refusal = () => ({ ok: false, json: async () => ({ configured: false }) });
const broken = () => { throw new TypeError("Failed to fetch"); };

test("every chat shares one fetch of the server's answer", async () => {
  const store = fixture({ responses: [answer(true)] });
  store.useSpeechAvailability();
  store.useSpeechAvailability();
  await settle();
  assert.equal(store.requests.length, 1, "a second subscriber joined the load");
  assert.equal(store.last.configured, true);
  assert.equal(store.last.loaded, true);
});

test("a failed read is not read as 'no server', and a later subscriber asks again", async () => {
  const store = fixture({ responses: [broken, answer(true)] });
  store.useSpeechAvailability();
  await settle();
  assert.equal(store.last.configured, false);
  // A reachable server may still be configured: the answer is unknown, not "off".
  assert.equal(store.last.loaded, false, "a failed read stays reloadable");

  // A new subscriber (another chat mounting) retries, and the answer lands.
  store.useSpeechAvailability();
  await settle();
  assert.equal(store.requests.length, 2);
  assert.equal(store.last.configured, true);
  assert.equal(store.last.loaded, true);
});

test("a non-OK response is a failed read too, not an empty configuration", async () => {
  const store = fixture({ responses: [refusal, answer(true)] });
  store.useSpeechAvailability();
  await settle();
  assert.equal(store.last.loaded, false, "an HTTP refusal must not hide Listen for good");
  store.useSpeechAvailability();
  await settle();
  assert.equal(store.last.configured, true);
});

test("refresh aborts the load in flight and asks again", async () => {
  // The first response never settles before the refresh; its late answer must not win.
  let releaseFirst;
  const first = () => new Promise((resolve) => { releaseFirst = resolve; });
  const store = fixture({ responses: [first, answer(true)] });
  store.useSpeechAvailability();
  await settle();
  assert.equal(store.requests.length, 1);
  assert.equal(store.requests[0].signal.aborted, false);

  store.refreshSpeechAvailability();
  assert.equal(store.requests[0].signal.aborted, true, "the old load was aborted");
  assert.equal(store.requests.length, 2);
  await settle();
  assert.equal(store.last.configured, true);

  // The abandoned load answering late must not overwrite the fresh answer.
  releaseFirst({ ok: true, json: async () => ({ configured: false }) });
  await settle();
  assert.equal(store.last.configured, true, "the aborted load's answer was ignored");
});

test("a refresh with no subscriber waits for the next one", async () => {
  const store = fixture({ responses: [answer(true)] });
  const view = store.useSpeechAvailability();
  await settle();
  assert.equal(store.requests.length, 1);
  // The last chat went away; nothing is listening.
  store.unmount();
  view.refresh();
  // Nobody is listening: the refresh marks the answer stale but issues nothing.
  assert.equal(store.requests.length, 1);
  // The next subscriber loads it.
  store.useSpeechAvailability();
  await settle();
  assert.equal(store.requests.length, 2);
  assert.equal(store.last.configured, true);
});
