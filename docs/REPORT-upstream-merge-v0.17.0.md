# Upstream merge report: v0.17.0

Merged `v0.17.0` (`174bff96 "Release v0.17.0"`) onto fork `main` `3786ee9a`. The merge-base is
exactly `97e411f3 "Release v0.16.0"` — no drift, the whole v0.16.0→v0.17.0 range merged at once:
51 commits, 161 files, +4065/−810. Backup branch `backup/main-pre-v0.17.0` points at `3786ee9a`.

- Merge commit `86b0f5c4` (parents `3786ee9a` + `174bff96`), signed.
- Review-fix commit `8e9a4fd4` (review round's valid findings), signed.
- This docs commit carries the plan, this report, and the notes the review rounds corrected; the
  annotated tag `v0.17.0-fork` sits on it, as with the earlier merges.

## Dependencies

`package.json` moved only its `version` (`0.16.0 → 0.17.0`) in the range; all eight
`@earendil-works/*` packages stay pinned at `1.5.2` — no SDK jump this time, so the
`npm install --save-exact` ritual and the `lib/pi-packages.test.mjs` shape were untouched.
`package-lock.json` auto-merged and `npm install --include=dev` produced no diff. The fork's extra
lines (`@fontsource-variable/geist`, `ansi_up`, `diff`, `allowScripts`) stayed.

## The 8 modify/delete conflicts

Six `demo/lib/*` files upstream modified (`ansi`, `clipboard`, `file-links`, `patch`,
`subagent-input`, `terminal-input`) — `demo/` stays deleted here, `git rm` at each merge, this
range's #1679 mirror included. `lib/subagent-input.ts` and its test are the fork's own deletion
(pi-web strips `input_files` from subagent requests; the fork's tests assert
`"inputFiles" in request === false`), so upstream's #1663 size guard is moot here and both stayed
deleted — verified again that nothing imports the module.

## The 5 content conflicts and what each kept

| File | Resolution |
| --- | --- |
| `AGENTS.md` | Upstream trimmed the map to `## API Routes` (`773b42a2`) and added `## UI Copy` / `## Bug Fixes`. The fork keeps its full `## File Map` (fork-only entries, topic notes, `android/`): upstream's new sections fused, heading back to `## File Map` (a recorded deviation), and the map gained the range's new files (`done-chime.ts`, `browser-flag.ts`, `agent-strip-lock.ts`, `agent-strip-lock` consumer `AgentMiniStrip.tsx`, `LockToggle.tsx`, `useHorizontalStrip.ts`, `session-search-hit.ts`, `project-command-env.ts`). |
| `README.md` | The fork's Android bullet stayed; upstream's language-switcher wording (#1645) was taken. |
| `components/ChatWindow.tsx` | Two regions. The render area: upstream moved it onto turn anchors (#1687), the fork had extracted it into the memoized `messageListNode` — the memo won, with the `getTurnAnchors`/`hasTurnRef` substitutions applied inside it (last-anchor test, ref map, visibility, the timestamp scan, the grouping walk) and `turnAnchors` added to its deps; upstream's inline IIFE left the file. The extension dialog: the fork's inline card stayed, taking only #1670's keyCode-229 guards (input Enter, editor Ctrl/Cmd-Enter; the Escape and custom-panel guards auto-merged). #1678's `extensionUiOpen` entered `ChatInput`; the one-chime rule (#1690, `lib/done-chime.ts`) entered `wrappedOnAgentEnd` and AppShell's poll. |
| `docs/agents/mcp-runtime.md` | One bullet fused: upstream's #1684 rewrite around the fork's `LIST_METHODS` clause (pi ≥1.2 waits on `tools/list` alone), with upstream's four new #1684 sub-bullets kept whole. |
| `lib/rpc-manager.ts` | Three points: `isAwaitingInput()` keeps the fork's `hasOpenQuestion()` and takes upstream's `hasBlockingUiRequest()` extraction (#1682); `destroy()` calls upstream's new `cancelExtensionUi()` then the fork's `closeSessionQuestions()`; the extension chain became `preferUserPowerShellExtension` (#1676) around the fork's bash → ask_user → subagent chain. |

## Semantics git could not see

Auto-merged areas that needed reading, each checked by the review round:

- **Agents strip (#1681)** — `AgentMiniStrip`, `LockToggle`, `agent-strip-lock`, `browser-flag`,
  `useHorizontalStrip` now live beside the fork's Agents badge and side/subagent tabs; they
  coexist (the strip reads the same family model `session-family.ts` gives the badge).
- **Side-chat search (#1689)** — upstream search reads only past the boundary and a hit opens the
  parent with the side chat's tab (`session-search-hit.ts`); the fork's `/api/sessions/find`
  (pi's `/resume` matcher) is untouched. Side chats and ADR 0007 are upstream's own shape here,
  so the feature composed without a fork-side half.
- **Turn anchors (#1687)**, **session_start dialogs (#1682)**, **MCP re-register after Test
  (#1684)**, **project agent profiles under trust (#1685)**, **explicit `powershell` profiles
  (#1661)**, **scrubbed command environments (#1676/#1686, ADR 0001)**, **one chime per browser
  (#1690/#1688)**, **IME keyCode-229 guards (#1670)**, **`ChatInput.extensionUiOpen` (#1678)**,
  the files batch (#1636–#1672) and **#1665's `getOpenUrl` launcher** all entered as written.
- `android/` was untouched upstream (0 files in the range); its wire routes verified byte-identical
  against the Android client's expectations.

## SDK position 1.5.2 (no move)

Nothing in the range required the SDK; the pinned `1.5.2` held. The pi-mcp loader's BOM behavior
did surface in the docs round: pi 1.5 strips a `mcp.json` BOM (`stripBom` in
`pi-coding-agent`'s MCP config loader) while pi-web parses raw bytes — the pending-cleanup entry
in `AGENTS.md` already recorded that, and this round corrected two code comments in
`lib/mcp-config-read.ts` / `lib/mcp-config-file.ts` (upstream-shipped files) that still claimed
the SDK strips none. Expect those two comment lines to conflict at the next merge; keep the fork's
wording, the behavior is unchanged.

## Verification

- `node_modules/.bin/tsc --noEmit` — exit 0, re-run after the fixes and independently by the
  reviewers.
- `npm run lint` — clean, twice.
- Serial suite `env -u PI_WEB_PASSWORD node --experimental-strip-types --test
  --test-concurrency=1`: 3738 tests / 3736 pass / 0 fail / 2 skip after the merge; 3739 / 3737 /
  0 / 2 after the fix commit (the new surrogate test). Both skips sanctioned (Windows junction;
  PowerShell absent here). `lib/pi-packages.test.mjs` 1/1.
- Reviewers ran their own targeted suites clean: 1185 (102 files), 372, 677, 368, 342 — 0 failures
  each, plus independent typechecks.
- Ancestry: `git rev-list 3786ee9a..v0.17.0` all merged (51), `git diff --cc` empty at the merge
  commit. No `next build`, no `--webpack` was ever run.

## Fork-only files

Everything fork-only survived: the inline dialog card and memo (`ChatWindow.tsx`),
`lib/tool-display.ts`, `lib/word-diff.ts`, `lib/edit-preview.ts` (server-side), the
ask_user_question trio, `lib/session-find.ts`, `lib/session-attachments.ts`,
`lib/run-status-stream.ts`, `lib/agent-state-lite.ts`, `lib/session-list-page.ts`, the Android
routes, `android/`, token-painted `app/sidebar*.css`, `lib/subagent-input.ts` still deleted.

## Docs touched

This commit: `docs/PLAN-upstream-merge-v0.17.0.md`, this report, `AGENTS.md` (File Map disclaimer
line restored, `tools/settings` route line gained the built-in-tools switch (#1611),
`lib/minimap-preview-lock.ts` mapped, the settings.css entry now counts the amber/green literals
too, the `.github` entry now records the four READMEs' GHCR claim — `README.md` predates the
range, the zh-CN/ja/ru ones took it from upstream at #1680), `docs/agents/models.md` (the
enabledModels project-scope bullet now names the #1675 trust condition), `docs/agents/subagents.md`
(the `prepareMcpForRun` clause now reads "after the `session_start` wait", matching upstream's new
bullet and #1678; a new bullet documents the #1661 `powershell` profile rule), and the two BOM
comments above.

## Independent review

Six reviewers got raw facts only — the two parents, the conflict list, the fork-only filenames —
never my conclusions. All six reported zero merge-bugs. Their actionable findings became fix
commit `8e9a4fd4`:

- `lib/tool-display.ts` `clip()` ports upstream's #1643 fix to the fork's header: a boundary
  inside a surrogate pair backs off one unit instead of rendering U+FFFD, pinned by a new test.
- `components/AskUserQuestionDialog.tsx` takes the same #1670 keyCode-229 guards the fork's dialog
  had missed (plain Enter, note Escape, root keydown).
- Dead i18n keys `chat.collapseRequest` / `chat.expandRequest` (zero consumers; the fork's card
  never read them) deleted across en/zh-CN/zh-TW, parity 1805×3, registry+format tests 9/9.

Kept as-is after checking: the select-option Enter/Space guard (identical upstream), a
boundary-less side chat being unsearchable (upstream's documented design), the duplicated boundary
literals (deliberate, said in code), `listSubagentProfiles()` reading trust synchronously per call
(upstream #1685's design).

A seventh reviewer audited the docs against the merged tree (13 findings). Fixed here: the models
trust clause, the `prepareMcpForRun` clause, the #1661 and #1611 documentation gaps, the
minimap-lock map line, the File Map disclaimer, the README/pending-cleanup records above, and the
two BOM comments. Rejected after verification: its aria-expanded finding — the fork's card does
carry the pair (`ChatWindow.tsx:2284` false, `:2397` true) exactly as `docs/agents/chat-ui.md`
claims, and the note itself already says no test pins it yet. Kept upstream's own citations:
`docs/agents/client-platform.md` names the chime #1688 (the issue; PR `28e8852b` is #1690, which
`AGENTS.md` maps) and ADR 0007 cites #1638 where the shipped feature is #1689 — upstream wrote
those lines, and changing them only manufactures merge drift.

## Leftovers and open decisions

- npm already carries `@agegr/pi-web@0.17.0`; the next fork release will be `0.17.1` or a
  prerelease. Push and any release stay Daniele's calls, as always.
- Android Gradle compile and the e2e suite stay for Daniele's machines: no JDK/Android SDK here,
  and no Chromium system libraries (the v0.16.0 note holds). `android/` was untouched by the
  merge, so the Gradle run is insurance, not a gate.
- The merge message records #1643's nuance: upstream fixed `tool-fields`' `clip()`, and the fork's
  header needed the same fix in `tool-display.ts` — applied in `8e9a4fd4`, not at the merge.
- The two BOM comment edits above are the only new drift on upstream-shipped lib files; expect a
  two-line conflict at the next merge and keep the fork's wording.
