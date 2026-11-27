// The page's Listen controller (hooks/useSpeechPlayer.ts): the speed a page
// picked is kept and applied to the next message, and the player stops when the
// page goes away. The player engine itself is covered in lib/tts-player.test.mjs;
// the hook's glue to it is what this drives.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useSpeechPlayer } = await jiti.import("./useSpeechPlayer.ts");

const SPEED_KEY = "pi-speech-speed";
const stored = new Map();

// The player creates an <audio> and fetches audio; neither is needed here.
globalThis.Audio = class {
  constructor() { this.paused = true; }
  addEventListener() {}
  removeEventListener() {}
  play() { return Promise.resolve(); }
  pause() {}
  removeAttribute() {}
  load() {}
};

test.beforeEach(() => {
  stored.clear();
  const storage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };
  // The hook reads `window.localStorage`, as a page does.
  globalThis.window = { localStorage: storage };
  globalThis.localStorage = storage;
  // The engine's fetch is not reached in these tests, but a stray one must not hit the network.
  globalThis.fetch = () => Promise.reject(new Error("no network in this test"));
});

test.afterEach(() => {
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.fetch;
});

test("the speed a page picked is kept and applied to the next message", () => {
  const view = renderHook(() => useSpeechPlayer(() => {}));
  view.result.setSpeed(1.5);
  assert.equal(view.result.player.currentSpeed, 1.5);
  assert.equal(stored.get(SPEED_KEY), "1.5", "the choice is stored for the next page");

  // A fresh page's player reads it back on mount.
  stored.set(SPEED_KEY, "1.7");
  const next = renderHook(() => useSpeechPlayer(() => {}));
  assert.equal(next.result.player.currentSpeed, 1.7);
  next.unmount();
});

test("an unreadable speed falls back to 1x, and a blocked store never throws", () => {
  stored.set(SPEED_KEY, "3.3");
  const view = renderHook(() => useSpeechPlayer(() => {}));
  assert.equal(view.result.player.currentSpeed, 1, "an off-list speed reads as normal");
  view.flush();

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() { throw new DOMException("blocked", "SecurityError"); },
  });
  const blocked = renderHook(() => useSpeechPlayer(() => {}));
  assert.equal(blocked.result.player.currentSpeed, 1);
  // Saving a speed that cannot be stored still applies it to the page.
  blocked.result.setSpeed(2);
  blocked.flush();
  assert.equal(blocked.result.player.currentSpeed, 2);
  blocked.unmount();
});

test("the player stops when the page unmounts", () => {
  const view = renderHook(() => useSpeechPlayer(() => {}));
  let stopped = 0;
  const stop = view.result.player.stop.bind(view.result.player);
  view.result.player.stop = () => { stopped += 1; stop(); };
  view.unmount();
  assert.equal(stopped, 1, "the unmount cleanup stopped the audio");
});

test("the footer's action carries the paused flag for its active message", () => {
  const view = renderHook(() => useSpeechPlayer(() => {}));
  // Drive the player's state through its own onChange: the action is derived from it.
  view.result.player["setState"]({ status: "playing", key: "k1", title: "t", speed: 1, paused: true });
  view.flush();
  assert.equal(view.result.action.activeKey, "k1");
  assert.equal(view.result.action.paused, true, "a paused reading is reported as paused");
  view.unmount();
});
