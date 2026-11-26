# Plan: awaiting-input indicator for subagents and side chats

## Goal

The Android client already shows a parked subagent as an amber dot + "Waiting"
(it reads `waitingSessionIds` off `/api/agent/running/events`). The web client
receives the same information in the sidebar's running poll
(`awaitingInputSessionIds`) but never passes it beyond `SessionTree`, so the two
in-chat agent lists — the compact strip under the toolbar and the Agents dropdown
panel — render a blocked child exactly like a busy one.

Show the awaiting state in **both** lists, keeping the sidebar's existing visual
language (`--warning` amber dot, `.session-tree-awaiting`).

Out of scope: the Agents button's badge in the top bar (a counter with a single
running ring; splitting it into two states is a separate decision).

## Data

No server change: `awaitingInputSessionIds` is already in `GET /api/agent/running`
and already includes subagents (every family member runs on the shared wrapper
registry, and `isAwaitingInput()` is a subset of `isRunning()`).

- `components/SessionSidebar.tsx`: new prop `onAwaitingInputSessionIdsChange`,
  invoked from an effect beside the existing `onRunningSessionIdsChange`, with the
  same identity-preserving set update.
- `components/AppShell.tsx`: `awaitingInputSessionIds` state +
  `handleAwaitingInputSessionIdsChange`, passed to the sidebar, the Agents panel and
  the strip.

## Counts

- `lib/session-family.ts`: `countSubagentActivity(subagents, runningIds, awaitingIds)`
  → `{ running, waiting }`, `running` excluding the waiting ones so the two numbers
  add up (the Android client's split).

## Surfaces

- `components/AgentSessionPanel.tsx`
  - prop `awaitingInputSessionIds`;
  - `AwaitingDot`: the sidebar's `.session-tree-awaiting` span in the status cell;
  - row: dot + `agentSwitcher.status.waiting` in `--warning` instead of spinner +
    "Running";
  - order: waiting first, then running, then most recently modified;
  - header: "N running" (no longer counting parked runs) beside "N waiting".
- `components/AgentMiniStrip.tsx`
  - prop `awaitingInputSessionIds`;
  - chip: amber dot instead of the spinner, tooltip says "Waiting".

## i18n

`lib/i18n/messages/{en,zh-CN,zh-TW}.ts`:
`agentSwitcher.status.waiting`, `agentSwitcher.waitingCount`
(the registry test enforces key and placeholder parity).

## Tests

- `lib/session-family.test.mjs`: `countSubagentActivity` (mixed family, an id in
  both sets, empty sets).
- `components/AgentMiniStrip.test.mjs`: new prop in the renders; a waiting chip
  carries the dot and the "Waiting" tooltip, not the spinner.

## Docs

- `docs/agents/subagents.md`: the strip bullet and a new bullet for the panel.
- this file.

## Verification

`node_modules/.bin/tsc --noEmit`, `npm test`, `npm run lint`, then a look at the
dev server: the dot's size is the one point left to Daniele's eye.
