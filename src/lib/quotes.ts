// Parts of an answer the person quoted: they wait above the message box with
// the draft (lib/drafts.ts) and go out in front of the message as markdown
// quotes ("> …"), so the agent and the transcript read the same thing.
// What a selection says is read from the page's own nodes (`quoteFrom`): code
// keeps its marks, a code block its fence, and the page's controls (Copy, line
// numbers) stay out. Pure over a few node fields, so tested without a DOM.

export interface Quote {
  id: string;
  /** what is quoted, as markdown */
  text: string;
  /** the person's note on this one ("" = none) */
  note: string;
  /** the message it is from: its index and its time (a rewind can put another
   *  message at that index) */
  idx: number;
  ts: number;
  /** the start of the selection as the page reads it and how long all of it
   *  is, both squeezed, to find the place again (`findSpan`) */
  find: string;
  len: number;
}

/** at most this many wait at once */
export const QUOTES_MAX = 8;
/** a longer selection is cut there, and says so */
export const QUOTE_TEXT_MAX = 4000;
const FIND_MAX = 240;

/** the node fields read here (a DOM node has them; the tests' own do too) */
export interface NodeLike {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<NodeLike>;
  getAttribute?(name: string): string | null;
}

const classes = (n: NodeLike) => (n.getAttribute?.("class") ?? "").split(/\s+/);

/** the page's own parts of an answer: controls, line numbers, drawings */
function skipped(n: NodeLike): boolean {
  if (/^(BUTTON|STYLE|SCRIPT|SVG|TEMPLATE)$/i.test(n.nodeName)) return true;
  if (n.getAttribute?.("role") === "button" || n.getAttribute?.("aria-hidden") === "true") return true;
  const c = classes(n);
  return c.includes("code-gutter") || c.includes("code-head");
}

const raw = (n: NodeLike): string =>
  n.nodeType === 3 ? (n.nodeValue ?? "") : skipped(n) ? "" : Array.from(n.childNodes, raw).join("");

/** `code` between backticks; as it is when it holds some itself */
const inlineCode = (s: string) => (s.trim() && !s.includes("`") ? `\`${s}\`` : s);

/** a fence no run of backticks inside can close */
export function fence(code: string): string {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((r) => r.length));
  const f = "`".repeat(longest + 1);
  return `${f}\n${code.replace(/^\n+|\s+$/g, "")}\n${f}`;
}

const BLOCK = /^(P|DIV|UL|OL|BLOCKQUOTE|H[1-6]|TABLE|SECTION|ARTICLE|DETAILS|HR)$/i;

function read(n: NodeLike): string {
  if (n.nodeType === 3) return (n.nodeValue ?? "").replace(/\s+/g, " ");
  if (n.nodeType !== 1 && n.nodeType !== 11) return "";
  if (skipped(n)) return "";
  const kids = () => Array.from(n.childNodes, read).join("");
  const name = n.nodeName.toUpperCase();
  if (name === "BR") return "\n";
  if (name === "PRE") {
    const code = raw(n);
    return code.trim() ? `\n\n${fence(code)}\n\n` : "";
  }
  if (name === "CODE") return inlineCode(raw(n));
  // a citation chip shows a site's name: the mark it stands for
  if (name === "A" && classes(n).includes("cite-chip")) {
    const num = Array.from(n.childNodes).find((c) => c.nodeType === 1 && classes(c).includes("cite-num"));
    return num ? `[${raw(num).trim()}]` : kids();
  }
  if (name === "LI") return `\n- ${kids().trim()}`;
  if (name === "TR") return `\n${Array.from(n.childNodes, read).map((c) => c.trim()).filter(Boolean).join(" | ")}`;
  if (BLOCK.test(name)) return `\n\n${kids().trim()}\n\n`;
  return kids();
}

/** lines without trailing blanks, never two empty ones in a row (a fence's
 *  own lines stay as they are) */
function tidy(s: string): string {
  let inFence = "";
  const out: string[] = [];
  for (const line of s.split("\n")) {
    const f = /^\s*(`{3,})\s*$/.exec(line)?.[1] ?? "";
    if (inFence) {
      if (f === inFence) inFence = "";
      out.push(line);
      continue;
    }
    if (f) inFence = f;
    const l = line.replace(/\s+$/, "");
    if (!l && !out[out.length - 1]) continue;
    out.push(l);
  }
  return out.join("\n").trim();
}

/** What a selection says, as markdown. `inside` = the selection lies in one
 *  code block or one inline code (its own element isn't in the copy then). */
export function quoteText(copy: NodeLike, inside: "pre" | "code" | null = null): string {
  const text = inside === "pre" ? fence(raw(copy)) : inside === "code" ? inlineCode(raw(copy).trim()) : tidy(read(copy));
  if (!raw(copy).trim()) return "";
  if (text.length <= QUOTE_TEXT_MAX) return text;
  const cut = text.slice(0, QUOTE_TEXT_MAX).replace(/[\uD800-\uDBFF]$/, "");
  // a cut inside a fence closes it
  const open = (cut.match(/^\s*`{3,}\s*$/gm) ?? []).length % 2 ? `\n${/^\s*(`{3,})/m.exec(cut)?.[1] ?? "```"}` : "";
  return `${cut}${open}\n[…]`;
}

let seq = 0;
/** a quote of the message `idx`; `shown` = the selection as the page reads it */
export function makeQuote(text: string, shown: string, idx: number, ts: number): Quote {
  const s = squeeze(shown);
  return { id: `${Date.now().toString(36)}-${(seq++).toString(36)}`, text, note: "", idx, ts, find: s.slice(0, FIND_MAX), len: s.length };
}

/** the list with `q` in it: the same part of the same answer stays one. Null
 *  when it is full: a waiting quote, with its note, never goes for a new one */
export function addQuote(list: readonly Quote[], q: Quote): Quote[] | null {
  if (list.some((x) => x.idx === q.idx && x.ts === q.ts && x.text === q.text)) return [...list];
  return list.length < QUOTES_MAX ? [...list, q] : null;
}

/** "> " before every line, so nothing in it can end the quote */
export const quoteLines = (text: string): string =>
  text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");

/** Whether there is something to send with the quotes alone. */
export const hasNote = (quotes: readonly Quote[]): boolean => quotes.some((q) => !!q.note.trim());

/** The message that goes out: each quote with its note under it, then the
 *  person's text. A command ("/review …") keeps its place at the start, the
 *  quotes after it. */
export function withQuotes(quotes: readonly Quote[], text: string): string {
  const own = text.trim();
  if (!quotes.length) return own;
  const parts = quotes.map((q) => [quoteLines(q.text), q.note.trim()].filter(Boolean).join("\n\n"));
  return (/^\/\S/.test(own) ? [own, ...parts] : [...parts, own]).filter(Boolean).join("\n\n");
}

/** A message that opens with quotes, in two: what is quoted, and the rest */
export function splitQuotes(text: string): { quoted: string; own: string } {
  if (!/^\s*>/.test(text)) return { quoted: "", own: text };
  const is = (l: string) => /^\s*>/.test(l);
  const lines = text.split("\n");
  return {
    quoted: lines.filter(is).map((l) => l.replace(/^\s*> ?/, "")).join("\n"),
    own: lines.filter((l) => !is(l)).join("\n").trim(),
  };
}

/** A message without the quotes it opens with, for a short label of it (the
 *  rail, the turn history, the queue); as it is when it is nothing but quotes. */
export const ownWords = (text: string): string => splitQuotes(text).own || text;

/** Stored quotes read back; anything of another shape is left out. */
export function cleanQuotes(v: unknown): Quote[] {
  if (!Array.isArray(v)) return [];
  const out: Quote[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const q = x as Record<string, unknown>;
    if (typeof q.id !== "string" || typeof q.text !== "string" || !q.text) continue;
    const n = (k: string, or: number) => (typeof q[k] === "number" && Number.isFinite(q[k]) ? (q[k] as number) : or);
    out.push({
      id: q.id,
      text: q.text,
      note: typeof q.note === "string" ? q.note : "",
      idx: n("idx", -1),
      ts: n("ts", 0),
      find: typeof q.find === "string" ? q.find : "",
      len: n("len", 0),
    });
  }
  return out.slice(0, QUOTES_MAX);
}

const squeeze = (s: string) => s.replace(/\s+/g, "");

/** Where a quote is in the texts of its message (one per text node, in order):
 *  from node `a` at `from` to node `b` before `to`. Blanks don't count: the
 *  page breaks lines where a selection doesn't. */
export function findSpan(texts: readonly string[], find: string, len: number): { a: number; from: number; b: number; to: number } | null {
  if (!find) return null;
  let all = "";
  const at: [number, number][] = [];
  texts.forEach((t, i) => {
    for (let j = 0; j < t.length; j++) {
      if (/\s/.test(t[j])) continue;
      all += t[j];
      at.push([i, j]);
    }
  });
  const s = all.indexOf(find);
  if (s < 0) return null;
  const e = Math.min(s + Math.max(len, find.length), at.length) - 1;
  return { a: at[s][0], from: at[s][1], b: at[e][0], to: at[e][1] + 1 };
}
