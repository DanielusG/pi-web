# Plan — merge upstream v0.17.0

Range: `97e411f3..v0.17.0` (= `174bff96 "Release v0.17.0"`) — 51 commit, 161 file, +4065/−810.
`merge-base` è esattamente `97e411f3 "Release v0.16.0"`, nessuna deriva; il fork resta avanti di
oltre 800 commit. Backup: `backup/main-pre-v0.17.0` su `3786ee9a`.

## Decisioni prese

- **Dipendenze**: nel range `package.json` muove **solo la `version`** (`0.16.0 → 0.17.0`); gli
  otto `@earendil-works/*` restano `1.5.2` (nessun salto SDK stavolta). Restano le righe del fork:
  `@fontsource-variable/geist`, `ansi_up`, `diff`, `allowScripts`. `package-lock.json` si è fuso
  da solo e `npm install --include=dev` non ha prodotto diff.
- **AGENTS.md**: upstream lo ha **trimmato** (`773b42a2`: `## File Map` → `## API Routes`, via i
  mappe di `lib/`, `components/`, `hooks/`; aggiunge `## UI Copy` e `## Bug Fixes`). Il fork tiene
  la sua mappa completa (entry fork-only, note dei topic, android/): **testata del fork + sezioni
  nuove di upstream fuse**; l’intestazione è tornata `## File Map` (deviazione registrata); le mappe
  guadagnano i file nuovi della range (`done-chime.ts`, `browser-flag.ts`, `agent-strip-lock.ts`,
  `session-search-hit.ts`, `project-command-env.ts`, `AgentMiniStrip.tsx`, `LockToggle.tsx`,
  `useHorizontalStrip.ts`).
- **README.md**: il bullet Android del fork resta; la frase sulla lingua prende la correzione di
  upstream (#1645: switcher in Settings → General → Language, non «top bar»).
- **`demo/`**: 6 `modify/delete` (`lib/{ansi,clipboard,file-links,patch,subagent-input,terminal-input}.ts`,
  il mirror #1679): restano cancellati con `git rm`, come a ogni merge.
- **`lib/subagent-input.ts` + test** (modify/delete): il fork **scarica** `input_files` dalle
  richieste dei subagent (i suoi test asseriscono `"inputFiles" in request === false`); il guard
  sulle dimensioni di #1663 è moot qui. Restano cancellati.
- **ChatWindow**: la range muove l’area di rendering inline su `getTurnAnchors`/`hasTurnRef`
  (#1687) mentre il fork l’avea estratta nel `messageListNode` memoizzato: **vince la memo del
  fork**, con le sostituzioni turn-anchor applicate dentro (anche il scan dei timestamp e il
  gruppo di raggruppamento) e `turnAnchors` aggiunto ai deps; il blocco inline di upstream esce.
  Per il dialog esteso: **resta la carta inline del fork**, prendendo solo le guardie keyCode 229
  di #1670 (Escape, Enter-input, Ctrl/Cmd-Enter-editor); la `extensionUiOpen` di #1678 entra nel
  `ChatInput`; il chime unico per browser (#1690, `lib/done-chime.ts`) entra in `wrappedOnAgentEnd`
  e nel poll di AppShell.
- **`docs/agents/mcp-runtime.md`**: unione — la clausola `LIST_METHODS` del fork (pi 1.2) dentro il
  bullet riscritto da upstream (#1684) e i bullet nuovi di #1684 interi; l’intestazione `/mcp` del
  fork con `ChatInput.tsx` resta.
- **`lib/rpc-manager.ts`**: tre punti — `isAwaitingInput()` tiene `hasOpenQuestion` del fork e
  prende l’estrazione `hasBlockingUiRequest()` di upstream (#1682); `destroy()` chiama il nuovo
  `cancelExtensionUi()` di upstream e poi `closeSessionQuestions()` del fork;
  `extensionsOverride` unisce: `preferUserPowerShellExtension(#1676)` attorno alla catena del fork
  (bash → ask_user → subagent).
- **Side chat / Agents strip (#1681/#1689)**: sono feature di upstream (ADR 0007 è suo): la strip
  (`AgentMiniStrip`, `LockToggle`, `agent-strip-lock`, `browser-flag`, `useHorizontalStrip`), gli
  hit di ricerca dei side chat (`session-search-hit.ts`, ricerca che legge solo dopo il boundary)
  entrano auto-fusi accanto alle deviazioni del fork (badge Agents, side tab, `?lite=1`…).

## Dry run (`git merge-tree --write-tree main v0.17.0`)

13 percorsi in conflitto: **8 `modify/delete`** (6 `demo/lib/*` + `lib/subagent-input.ts` e il suo
test) + **5 `content`**:

```
AGENTS.md
README.md
components/ChatWindow.tsx
docs/agents/mcp-runtime.md
lib/rpc-manager.ts
```

Auto-fusi ma da riverificare: `hooks/useAgentSession.ts` (+83: #1687 turn anchor, #1682
session_start dialog), `components/{AppShell,AgentSessionPanel,ChatInput,ChatMinimap,MessageView,
ModelsConfig,PluginsConfig,SessionSidebar,SessionSearch,SettingsPanel,SkillsConfig,TabBar,AgentsConfig,
DirectoryPicker}.tsx`, `lib/{message-display,session-search,session-family,session-reader,mcp-host,
mcp-status,mcp-tool-display,subagents,project-command-env,global-settings-file,provider-credential-store,
turn-duration,minimap-preview-lock,markdown*,patch,git-changes,delimited-table,text-preview,file-types,
file-upload,file-links,notice-text,ansi,browser…}.ts`, `lib/i18n/messages/*` (+23 chiavi ×3),
`app/api/{files,git,models/enabled,sessions/search,push/subscribe,skills/*}/**`, `bin/pi-web.js`
(#1665 IPv6/wildcard), `docs/{http2,integrations}.md` nuovi.

Upstream non tocca nessun file in `android/` (0 file).

## Aree semantiche

1. **Agents strip (#1681/#1eb21f78)** — chips della famiglia sotto il toolbar quando il chat
  principale tiene un subagent o side chat; lock per-browser sul main agent. Il fork ha badge
  Agents e pannelli lato suo: verifica che coabitino.
2. **Ricerca dei side chat (#1689)** — cerca solo il contenuto dopo il boundary, apre il hit nel
  pannello del genitore (`handleSelectSideChat`); il `/api/sessions/find` del fork (matcher `/resume`)
  non è toccato.
3. **Turn anchor (#1687)** — un messaggio d’estensione che apre un run ancora il turn prima che
  arrivi la risposta; entra nella memo del fork.
4. **Dialog a session_start (#1682)** — `waitForStateRead` non aspetta dietro una dialog bloccante
  (`hasBlockingUiRequest`), il nuovo test di integração session-start-dialog.
5. **MCP (#1684)** — un server fallito si registra di nuovo solo quando un Test lo connette.
6. **Subagent (#1685/#1661)** — i profili del progetto solo in cartelle fidate; `powershell`
  esplicito nei profili.
7. **Ambienti comandi (#1676/#1686)** — bash/powershell dell’agente e figli npx con ambiente
  scrubbed (`project-command-env.ts`, ADR 0001).
8. **Chime (#1690)** — un solo suono per completamento tra le pagine del browser.

## Gate

`tsc --noEmit`, `npm run lint`, suite serial (`env -u PI_WEB_PASSWORD`, `--test-concurrency=1`),
`lib/pi-packages.test.mjs`. Android `gradlew`: non possibile qui (niente JDK/SDK), zero file
`android/` toccati — Daniele sulla macchina con l’SDK. e2e bloccato qui (mancano le librerie di
system per Chromium — vale la nota del v0.16.0). Mai `next build`, mai `--webpack`.

## Aftermath

- npm ha già `@agegr/pi-web@0.17.0`; la prossima release del fork sarà `0.17.1` o un prerelease.
- Tag locale `v0.17.0-fork` annotato sul commit di docs, come i precedenti. Push a Daniele.
- `docs/PLAN/REPORT-upstream-merge-v0.17.0.md`, `AGENTS.md` e le note in `docs/agents/*` nel commit
  di docs dopo la merge.
- Round di review con subagent indipendenti sulla merge finita; il valido si applica.
- Commit firmati con la chiave inoltrata (`96FBC4F2284E3272`).
