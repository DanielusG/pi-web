// The speech sanitizer is the Android client's `TtsText.kt` ported, so both
// clients speak the same words. These cases are that file's own (its test
// suite), which is why they read as Italian prose.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { sanitizeForSpeech, speechPreview } = await jiti.import("./tts-text.ts");

const same = (input) => assert.equal(sanitizeForSpeech(input), input);
const becomes = (input, expected) => assert.equal(sanitizeForSpeech(input), expected);

test("plain and accented text survives untouched", () => {
  same("Ciao Mario.");
  same("È un'ottima opportunità per l'assistente vocale: caffè, città e novità.");
});

test("code is dropped, an unclosed fence at the end included", () => {
  becomes("Ecco il codice:\n```kotlin\nfun main() = println(1)\n```\nFine.", "Ecco il codice: Fine.");
  becomes("Intro\n```\nraw code line\n```\nOutro", "Intro Outro");
  becomes("Prima\n~~~\nraw block\n~~~\nDopo", "Prima Dopo");
  becomes("Blocco 1:\n```python\nprint('a')\n```\nIn mezzo.\n```bash\nls -la\n```\nFine.", "Blocco 1: In mezzo. Fine.");
  becomes("Generazione interrotta:\n```kotlin\nval x = 42", "Generazione interrotta:");
  becomes("```\nonly code\n```", "");
});

test("inline code keeps its words without the backticks", () => {
  becomes("Usa `npm run dev` qui", "Usa npm run dev qui");
  becomes("Esegui `git commit -m 'feat: audio'`", "Esegui git commit -m 'feat: audio'");
});

test("identifiers, math and comparison operators are not markup", () => {
  same("Modifica user_id e data_store_test per la chiamata get_subagent_result().");
  same("Il valore è 10_000_000 millisecondi.");
  same("Usa DEFAULT_TTS_URL qui.");
  becomes("Il file `__init__.py` serve per il modulo.", "Il file __init__.py serve per il modulo.");
  same("Il calcolo è 2 * 3 = 6.");
  same("Risultato: 10 - 4 = 6, con temperatura -5 gradi.");
  same("Se x < 10 && y > 20 allora procedi.");
  same("Endpoint: https://example.com/api/v1?user_id=42&session_token=abc_xyz");
  same("Contatta developer_team@pi.dev per info.");
  same("Chiama user_account.refresh_token() all'avvio.");
});

test("links keep their label, images say nothing", () => {
  becomes("Leggi la [documentazione](https://pi.dev) qui.", "Leggi la documentazione qui.");
  becomes("Consulta la [guida ufficiale][guide-ref].", "Consulta la guida ufficiale.");
  becomes("Prima ![screenshot di esempio](img.png) dopo.", "Prima dopo.");
});

test("headings, quotes, bullets and rules lose their markers", () => {
  becomes(
    "# Titolo 1\n## Titolo 2\n### Titolo 3\n#### Titolo 4\n##### Titolo 5\n###### Titolo 6\nContenuto.",
    "Titolo 1\nTitolo 2\nTitolo 3\nTitolo 4\nTitolo 5\nTitolo 6\nContenuto.",
  );
  becomes("> Questa è una citazione.\n> Seconda riga della citazione.", "Questa è una citazione.\nSeconda riga della citazione.");
  becomes("- primo elemento\n- secondo elemento\n- terzo elemento", "primo elemento\nsecondo elemento\nterzo elemento");
  becomes("* elemento A\n* elemento B", "elemento A\nelemento B");
  becomes("+ step alfa\n+ step beta", "step alfa\nstep beta");
  becomes("1. punto uno\n   - sotto punto\n2. punto due", "1. punto uno\nsotto punto\n2. punto due");
  becomes("Sezione 1\n---\nSezione 2\n***\nSezione 3\n___\nFine.", "Sezione 1\nSezione 2\nSezione 3\nFine.");
  becomes("Inizio\n- - -\nFine", "Inizio\nFine");
});

test("numbered lists keep their steps for the voice to count", () => {
  same("1. primo passo\n2. secondo passo\n3. terzo passo");
});

test("a table's pipes and separator row go, its cells stay", () => {
  becomes("| Nome | Tipo |\n| :--- | :--- |\n| Mario | Dev |", "Nome Tipo\nMario Dev");
});

test("HTML reads as its text, a break as a line break", () => {
  becomes("Testo con <br> a capo e <b>grassetto</b> o <span class=\"x\">span</span>.", "Testo con\na capo e grassetto o span.");
});

test("emphasis and strikethrough markers go, their words stay", () => {
  becomes("Questo è **molto importante**.", "Questo è molto importante.");
  becomes("Questo è __molto importante__.", "Questo è molto importante.");
  becomes("Questo è un *testo corsivo*.", "Questo è un testo corsivo.");
  becomes("Questo è un _testo corsivo_.", "Questo è un testo corsivo.");
  becomes("Ecco **fatto**, e *bene*! Oppure _questo_?", "Ecco fatto, e bene! Oppure questo?");
  becomes("Questo testo è ~~obsoleto~~ deprecato.", "Questo testo è obsoleto deprecato.");
  becomes("Testo con \\*asterisco\\* e \\_underscore\\_ letterali.", "Testo con *asterisco* e _underscore_ letterali.");
  becomes("🚀 **Grande successo**! Il server è _online_ 🎉.", "🚀 Grande successo! Il server è online 🎉.");
});

test("the emphasis patterns match TtsText.kt exactly", () => {
  // Checked by running that file's own regexes (lookbehind and all) on these inputs
  // and collapsing whitespace the same way. An empty pair is emphasis there, because
  // its lookbehind is zero-width; those cases used to keep stray underscores here.
  becomes("the ____ name", "the name");
  becomes("the __ (dunder) name", "the (dunder) name");
  becomes("a __ b __ c", "a b c");
  becomes("a ** b ** c", "a b c");
  becomes("Use __ or ** here.", "Use or here.");
  same("a * b * c");
  becomes("**", "");
  same("Il calcolo è 2 * 3 = 6.");
  becomes("a __a b__ y", "a a b y");
  becomes("Il file __init__.py serve", "Il file init.py serve");
});


test("a full reply reads cleanly", () => {
  const markdown = [
    "# Aggiornamento Servizio",
    "",
    "Abbiamo completato il refactor di `TtsPlayer.kt`. Ecco i punti principali:",
    "",
    "- **Streaming puro**: rimosso `cacheDir/tts` e SHA-1.",
    "- **Lifecycle sicuro**: nessun arresto prematuro del servizio.",
    "- **Performance**: 2 * 3 = 6 volte più veloce all'avvio.",
    "",
    "> Nota: verificare sempre `user_id` e `session_token` prima dell'invio.",
    "",
    "```kotlin",
    "fun unusedCode() {",
    '    println("non deve essere letto ad alta voce")',
    "}",
    "```",
    "",
    "Per dettagli, consulta la [documentazione ufficiale](https://pi.dev) oppure contatta dev_team@pi.dev.",
  ].join("\n");
  assert.equal(sanitizeForSpeech(markdown), [
    "Aggiornamento Servizio",
    "Abbiamo completato il refactor di TtsPlayer.kt. Ecco i punti principali:",
    "Streaming puro: rimosso cacheDir/tts e SHA-1.",
    "Lifecycle sicuro: nessun arresto prematuro del servizio.",
    "Performance: 2 * 3 = 6 volte più veloce all'avvio.",
    "Nota: verificare sempre user_id e session_token prima dell'invio.",
    "Per dettagli, consulta la documentazione ufficiale oppure contatta dev_team@pi.dev.",
  ].join("\n"));
});

test("whitespace collapses and trims", () => {
  becomes("a    b\n\n\n\nc", "a b\nc");
  becomes("   \n\n ciao \n\n  ", "ciao");
  becomes("", "");
  becomes("   \n\t  \n  ", "");
});

test("the bar's title is the text's first words, never a split surrogate pair", () => {
  assert.equal(speechPreview("  Ciao   mondo  "), "Ciao mondo");
  assert.equal(speechPreview("a".repeat(70)).length, 61);
  assert.ok(speechPreview("a".repeat(70)).endsWith("…"));
  // A cut between the halves of an emoji drops the orphaned high surrogate.
  const emoji = `${"a".repeat(59)}😀tail`;
  const preview = speechPreview(emoji, 60);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(preview), "no lone high surrogate");
  assert.ok(preview.endsWith("…"));
});
