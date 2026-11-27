// The Listen bar's markup at each state: hidden when idle, a spinner while the
// first chunk is on its way, pause/play with the message's words and the speed
// once it plays, and a close that stops the reading.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SpeechBar } = await jiti.import("./SpeechBar.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const noop = () => {};
function render(state) {
  // Progress is drawn imperatively on the bar's own frame, never a prop.
  const speech = { state, player: { currentProgress: 0 }, listen: noop, toggle: noop, setSpeed: noop, stop: noop, action: { activeKey: null, loadingKey: null, paused: false, onListen: noop } };
  return renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(SpeechBar, { speech })));
}

test("idle draws no bar", () => {
  assert.equal(render({ status: "idle" }), "");
});

test("synthesizing shows a spinner, the message's words and a disabled play button", () => {
  const html = render({ status: "loading", key: "k", title: "Prima frase", speed: 1 });
  assert.match(html, /aria-label="Synthesizing…"/);
  assert.match(html, /Prima frase/);
  assert.match(html, /animate-spin/);
  assert.match(html, /disabled/);
});

test("playing shows pause, the message's words, the speed, a progress track and a stop", () => {
  const html = render({ status: "playing", key: "k", title: "Prima frase", speed: 1.2, paused: false });
  assert.match(html, /aria-label="Pause"/);
  assert.match(html, /Prima frase/);
  assert.match(html, /1\.2×/);
  assert.match(html, /aria-label="Stop reading"/);
  // The track is there; its fill is drawn from the player, not from markup.
  assert.match(html, /width:0/);
});

test("the speed menu takes Escape itself, so closing it never stops the running agent", () => {
  const source = readFileSync(new URL("./SpeechBar.tsx", import.meta.url), "utf8");
  assert.match(source, /event\.preventDefault\(\)/);
  assert.match(source, /event\.stopPropagation\(\)/);
});

test("the speed menu opens downward: the bar sits at the chat's top", () => {
  // Rendered without the menu open, so assert on the source: a menu opening
  // upward would sit over the toolbar and be clipped by the chat column.
  const source = readFileSync(new URL("./SpeechBar.tsx", import.meta.url), "utf8");
  assert.match(source, /top: "calc\(100% \+ 6px\)"/);
  assert.doesNotMatch(source, /bottom: "calc\(100% \+ 6px\)"/);
});

test("paused offers play again", () => {
  const html = render({ status: "playing", key: "k", title: "Prima frase", speed: 1, paused: true });
  assert.match(html, /aria-label="Play"/);
});
