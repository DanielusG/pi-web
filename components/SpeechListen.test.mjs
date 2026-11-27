// The Listen action of a finished assistant message (the Android client's
// "Listen"): its presence follows the speech server's configuration, it reads
// the same text Copy takes, and it shows for the message it is reading.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { MessageView } = await jiti.import("./MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render(message, props = {}) {
  return renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(MessageView, { message, ...props }),
  ));
}

const message = {
  role: "assistant",
  provider: "test",
  model: "model",
  content: [
    { type: "text", text: "Ecco il risultato con `codice`." },
    { type: "toolCall", toolCallId: "call-1", toolName: "bash", input: { command: "ls" }, args: {} },
    { type: "text", text: "**Fatto**: due righe." },
  ],
};
const listen = { activeKey: null, loadingKey: null, paused: false, onListen: () => {} };

test("no Listen action while no speech server is configured", () => {
  const html = render(message, { listen: undefined, jobKey: "k1" });
  assert.doesNotMatch(html, /Listen|Read this message aloud/);
});

test("a configured server puts Listen beside Copy", () => {
  const html = render(message, { listen, jobKey: "k1" });
  assert.match(html, /aria-label="Read this message aloud"/);
  assert.match(html, />Listen</);
  // Both text blocks, joined the way Copy joins them; list markup is not part of it.
  assert.ok(html.includes("Ecco il risultato con"));
});

test("the action reads this message's own text, process and answer told apart by key", async () => {
  // The Listen footer is rendered from the message alone; its key is the prop
  // ChatWindow passes, which carries the view's prefix (`process:`/`message:`)
  // so a turn's process part and its answer never share one.
  const source = readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8");
  assert.match(source, /onClick=\{\(\) => listen\.onListen\(listenKey, listenText\)\}/);
  assert.match(source, /const listenKey = jobKey \?\? entryId \?\? ""/);
  const chat = readFileSync(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
  // The session leads the key: a side chat keeps its entries' ids, so the parent's
  // message and its copy would otherwise share one key across two windows.
  assert.match(chat, /const listenKey = `\$\{session\?\.id \?\? sessionIdRef\.current \?\? ""\}:\$\{keyPrefix\}:\$\{messageKeys\[idx\]\}`/);
  assert.match(chat, /jobKey=\{listenKey\}/);
});

test("on a touch screen the row's actions are not hover-gated", () => {
  const source = readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8");
  // Focus joins hover: a keyboard-focused row must not stay at `opacity: 0`.
  assert.match(source, /const showActions = hovered \|\| focused \|\| isMobile;/);
  // The Listen button takes showActions, so a phone shows it without a hover.
  assert.match(source, /opacity: showActions \|\| listenActive \? 1 : 0/);
});

test("a paused reading shows Play, since its click resumes", () => {
  const html = render(message, { listen: { ...listen, activeKey: "k1", paused: true }, jobKey: "k1" });
  assert.match(html, /aria-label="Play"/);
  assert.match(html, />Play</);
  assert.match(html, /aria-pressed="true"/);
});

test("the message being read says Pause (its click pauses, the bar's × stops) and stays visible", () => {
  const playing = render(message, { listen: { ...listen, activeKey: "k1" }, jobKey: "k1" });
  assert.match(playing, /aria-label="Pause"/);
  assert.match(playing, /aria-pressed="true"/);
  // Another message's action is not the active one.
  const other = render(message, { listen: { ...listen, activeKey: "k2" }, jobKey: "k1" });
  assert.match(other, /aria-label="Read this message aloud"/);
  assert.match(other, /aria-pressed="false"/);
});

test("a loading message shows the spinner in place of the speaker", () => {
  const html = render(message, { listen: { ...listen, loadingKey: "k1" }, jobKey: "k1" });
  assert.match(html, /animate-spin/);
});

test("a message with no text gets no Listen action", () => {
  const html = render({ role: "assistant", provider: "t", model: "m", content: [{ type: "toolCall", toolCallId: "c", toolName: "bash", input: {} }] }, { listen, jobKey: "k1" });
  assert.doesNotMatch(html, /Read this message aloud/);
});

test("a streaming message gets no Listen action", () => {
  const html = render(message, { listen, jobKey: "k1", isStreaming: true });
  assert.doesNotMatch(html, /Read this message aloud/);
});
