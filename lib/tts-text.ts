/**
 * Turns a Markdown assistant message into the plain text a speech voice reads
 * (lib/tts-text.ts is the port of the Android client's `data/TtsText.kt`, so
 * both clients speak the same words): code is dropped, because reading
 * identifiers aloud is noise, and every other marker goes while its words
 * stay. Client-safe: no RegExp lookbehind, which Safari parses only from 16.4
 * (AGENTS.md, Old Safari), so the emulated forms keep the preceding space in a
 * capture group instead.
 */

// One compiled pattern each: a message is sanitized on every Listen.
const FENCED_CODE_BLOCK = /(^|\n)[ \t]*(```|~~~)[\s\S]*?(\n[ \t]*\2[ \t]*(\n|$)|$)/g;
const BLOCKQUOTE_MARKER = /^[ \t]*>[ \t]?/gm;
const HORIZONTAL_RULE = /^[ \t]*([-_*][ \t]*){3,}$/gm;
const HEADING_MARKER = /^[ \t]*#{1,6}[ \t]+/gm;
// Numbered lists keep their "1." markers: the voice reads them as steps.
const UNORDERED_LIST = /^[ \t]*[-*+][ \t]+/gm;
const TABLE_SEPARATOR = /^[ \t]*\|?([ \t]*:?-+:?[ \t]*\|[ \t]*)+$/gm;
const HTML_BREAKS = /<br\s*\/?>|<\/?p>/gi;
const HTML_TAGS = /<\/?[a-zA-Z][^>]*>/g;
const IMAGES = /!\[[^\]]*\]\([^)]*\)/g;
const INLINE_LINKS = /\[([^\]]*)\]\([^)]*\)/g;
const REFERENCE_LINKS = /\[([^\]]*)\]\[[^\]]*\]/g;
const STRIKETHROUGH = /~~(.*?)~~/g;
// Unguarded, exactly as TtsText.kt's BOLD_ASTERISKS: `a __ b __ c` and `a ** b ** c`
// both lose their marker pair there, and must here too.
const BOLD_ASTERISKS = /\*\*(.*?)\*\*/g;
// `(^|\s)` stands in for TtsText.kt's `(?<=\s|^)`. Its other lookbehind — a
// non-space right before the closing marker — cannot be a capture: it is
// zero-width there, so an empty pair (`the ____ name`, `a __ b __ c`) is emphasis
// and must be here too. The group keeps the body and `emphasisBody` applies that
// check. Snake_case and multiplication (`2 * 3`) never match, as there.
const BOLD_UNDERSCORES = /(^|\s)__(?!\s)(.*?)__(?=\s|[.,;:!?]|$)/gm;
const ITALIC_ASTERISKS = /(^|\s)\*(?!\s)(.*?)\*(?=\s|[.,;:!?]|$)/gm;
const ITALIC_UNDERSCORES = /(^|\s)_(?!\s)(.*?)_(?=\s|[.,;:!?]|$)/gm;

/**
 * A TtsText.kt emphasis replacement: the marker pair goes when the body does not
 * end in whitespace (an empty body counts, its closing marker sitting right
 * after the opening one). String.replace passes (match, p1, p2, offset, string),
 * so the whole match is the first argument and the kept leading space the second.
 */
function emphasisBody(whole: string, lead: string, body: string): string {
  return body !== "" && /\s$/.test(body) ? whole : `${lead}${body}`;
}
const ESCAPED_MARKDOWN = /\\([*_`~#[\]()<>])/g;
const SPACES = /[ \t]+/g;
const BLANK_LINES = /\s*\n\s*/g;
const PREVIEW_SPACES = /\s+/g;


/** The message as a voice should read it: no code, no Markdown markers. */
export function sanitizeForSpeech(markdown: string): string {
  let text = markdown;
  // 1. Fenced code blocks go entirely, an unclosed one at the end included.
  text = text.replace(FENCED_CODE_BLOCK, " ");
  // 2. Blockquotes lose their markers.
  text = text.replace(BLOCKQUOTE_MARKER, "");
  // 3. Rules (3+ dashes, asterisks or underscores) are not words.
  text = text.replace(HORIZONTAL_RULE, " ");
  // 4. Headings lose their hashes.
  text = text.replace(HEADING_MARKER, "");
  // 5. Bullets go.
  text = text.replace(UNORDERED_LIST, "");
  // 6. Tables: the separator row and the pipes go, the cells stay.
  text = text.replace(TABLE_SEPARATOR, " ");
  text = text.replace(/\|/g, " ");
  // 7. HTML: breaks become line breaks, every other tag goes.
  text = text.replace(HTML_BREAKS, "\n");
  text = text.replace(HTML_TAGS, "");
  // 8. Images say nothing.
  text = text.replace(IMAGES, " ");
  // 9. Links keep their label.
  text = text.replace(INLINE_LINKS, "$1");
  text = text.replace(REFERENCE_LINKS, "$1");
  // 10. Emphasis markers go, their words stay.
  text = text.replace(STRIKETHROUGH, "$1");
  text = text.replace(BOLD_ASTERISKS, "$1");
  text = text.replace(BOLD_UNDERSCORES, emphasisBody);
  text = text.replace(ITALIC_ASTERISKS, emphasisBody);
  text = text.replace(ITALIC_UNDERSCORES, emphasisBody);
  // 11. Escaped characters lose the backslash.
  text = text.replace(ESCAPED_MARKDOWN, "$1");
  // 12. Inline code keeps its text, without the backticks.
  text = text.replace(/`/g, "");
  // 13. Whitespace collapses.
  text = text.replace(SPACES, " ");
  text = text.replace(BLANK_LINES, "\n");
  return text.trim();
}

/**
 * The one-line title of a playback bar: the sanitized text flattened, cut to
 * `max` characters. A cut never splits a surrogate pair.
 */
export function speechPreview(text: string, max = 60): string {
  const flat = text.replace(PREVIEW_SPACES, " ").trim();
  if (flat.length <= max) return flat;
  const last = flat.charCodeAt(max - 1);
  const cut = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
  return `${flat.slice(0, cut)}…`;
}
