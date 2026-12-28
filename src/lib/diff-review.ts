import type { ChatMsg, Profile } from "../api";
import { interactiveOnly, READ_ONLY_PROVIDERS } from "../providers";
import { providerAccountName } from "./account-name";
import { parseDiff } from "./diff";
import type { FileChange } from "./session-history";
import { stripInvisible } from "./untrusted";

// A review of the session's changes by another account, its findings placed
// on the diff (the Changes panel's "Review"). The run itself is a second
// opinion with a review question (main.rs second_opinion, read-only); this
// file holds what is decided around it: who may review, what the reviewer is
// asked, how its answer is read back into line findings, and where each one
// shows. Pure, so it is tested without a window (src/diff-review.test.ts).

export type Severity = "high" | "medium" | "low";
export const SEVERITIES: readonly Severity[] = ["high", "medium", "low"];

/** findings kept from one review; the rest are counted as left out */
export const MAX_FINDINGS = 50;
/** files the question names one by one (the rest are counted) */
export const MAX_QUESTION_FILES = 40;
/** changed-line ranges named per file */
const MAX_RANGES = 12;
/** how much of a reply is searched for the findings list */
const MAX_REPLY = 400_000;

/** "Claude · Personal", "Claude · me@x.dev", or the provider alone when
 *  nothing more names it (`account-name.ts providerAccountName`) */
export function reviewerName(p: Pick<Profile, "provider" | "label"> & { account_hint?: string | null }): string {
  return providerAccountName(p);
}

/** The session's latest request ended at a usage limit (a limit row after it). */
function endsAtLimit(messages: Pick<ChatMsg, "role" | "kind">[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") return false;
    if (m.role === "system" && m.kind === "usagelimit") return true;
  }
  return false;
}

/** Who can review a session's changes: a signed-in account (a detected
 *  login, like the second-opinion picker) whose CLI has a read-only mode, not
 *  one for personal interactive use only, never the session's own. Another
 *  provider comes first, since other eyes are the point of a review; the
 *  session's provider's other accounts follow, except right after a usage
 *  limit, where one of them would read as a way past it (AGENTS.md, Provider
 *  terms). The first one is the picker's preselection. */
export function reviewerCandidates(
  profiles: Profile[],
  session: { profile_id: string; messages: Pick<ChatMsg, "role" | "kind">[] }
): Profile[] {
  const current = profiles.find((p) => p.id === session.profile_id);
  const usable = profiles.filter(
    (p) => p.id !== session.profile_id && !!p.account_hint && READ_ONLY_PROVIDERS.includes(p.provider) && !interactiveOnly(p)
  );
  if (!current) return usable;
  const other = usable.filter((p) => p.provider !== current.provider);
  const same = endsAtLimit(session.messages) ? [] : usable.filter((p) => p.provider === current.provider);
  return [...other, ...same];
}

/** The current file's changed lines in a unified diff, as [from, to] ranges
 *  of its line numbers: the added lines, and where lines were only removed,
 *  the line that stands there now. */
export function changedRanges(diff: string): [number, number][] {
  const marks: number[] = [];
  // the last line of the new file seen, and a removal not yet placed
  let last = 0;
  let removed = false;
  const placeRemoval = (at: number) => {
    if (removed && at > 0) marks.push(at);
    removed = false;
  };
  for (const l of parseDiff(diff)) {
    if (l.kind === "hunk") placeRemoval(last);
    else if (l.kind === "del") removed = true;
    else if (l.kind === "add" && l.new != null) {
      removed = false;
      marks.push(l.new);
      last = l.new;
    } else if (l.kind === "ctx" && l.new != null) {
      placeRemoval(l.new);
      last = l.new;
    }
  }
  placeRemoval(last);
  const sorted = [...new Set(marks)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const n of sorted) {
    const prev = out[out.length - 1];
    if (prev && n === prev[1] + 1) prev[1] = n;
    else out.push([n, n]);
  }
  return out;
}

/** "3-9, 20, 24-30" (and "…" past MAX_RANGES) */
function fmtRanges(ranges: [number, number][]): string {
  const shown = ranges.slice(0, MAX_RANGES).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  return shown.join(", ") + (ranges.length > MAX_RANGES ? ", …" : "");
}

/** A changed file as the question names it. */
export interface ReviewFile {
  /** what a finding should call it: relative to the session's folder, an
   *  extra folder's file by its absolute path (as the Changes panel does) */
  path: string;
  status: FileChange["status"];
  added: number;
  removed: number;
  /** the current file's changed lines (`changedRanges`); empty = unknown */
  ranges: [number, number][];
}

/** The Changes panel's key for a file: what review comments call it. */
export const changeKey = (f: Pick<FileChange, "path" | "folder">): string => (f.folder ? `${f.folder}/${f.path}` : f.path);

/** What the reviewer is asked (second_opinion's `question`, which the backend
 *  puts after its own read-only review preamble): the changed files with
 *  their changed lines, and the answer's shape, a one-line summary and a
 *  fenced JSON list of findings. In English, so the JSON contract stays
 *  exact; the words of the answer follow the app's language. */
export function reviewQuestion(files: ReviewFile[], lang: "en" | "tr"): string {
  const shown = files.slice(0, MAX_QUESTION_FILES);
  const list = shown.map((f) => {
    const what = f.status === "A" ? "added" : f.status === "D" ? "deleted" : "modified";
    const where = f.status !== "D" && f.ranges.length ? `: lines ${fmtRanges(f.ranges)}` : "";
    return `- ${f.path} (${what}, +${f.added} -${f.removed})${where}`;
  });
  if (files.length > shown.length) list.push(`- and ${files.length - shown.length} more changed files`);
  return [
    "Review the changes made in this session: the files below, as they are on disk now. The line numbers are those of the current files.",
    "Look for bugs, security problems, missed edge cases and broken behaviour. Skip style and naming.",
    "",
    "Changed files:",
    ...list,
    "",
    "Answer with a one-line summary, then your findings as a JSON list in a ```json fenced block, in this shape:",
    "```json",
    '[{"file": "path/as/listed/above", "line": 12, "severity": "high", "title": "Short title", "body": "What is wrong and how to fix it."}]',
    "```",
    'Use a file path from the list and a line number in the current file. "severity" is "high", "medium" or "low". If nothing is wrong, answer with an empty list: [].',
    ...(lang === "tr" ? ["Write the summary, the titles and the bodies in Turkish."] : []),
  ].join("\n");
}

/* ------------------------------------------------------- reading a reply */

/** A finding as a reply gave it, checked and cleaned. */
export interface ParsedFinding {
  /** relative to the session's folder, or an extra folder's file by its
   *  absolute path; "" = no usable file */
  path: string;
  /** the line in the current file; 0 = none given (or no file) */
  line: number;
  severity: Severity;
  /** one line, may be empty (the body then says it all) */
  title: string;
  body: string;
}

export interface ParsedReview {
  /** the reply held a findings list; false = only a plain answer */
  json: boolean;
  findings: ParsedFinding[];
  /** list entries left out: not a finding, a repeat, or past MAX_FINDINGS */
  dropped: number;
  /** the reply without its findings list (what the card shows) */
  summary: string;
}

/** The folders a finding's path may point into. */
export interface ReviewRoots {
  workdir: string;
  /** the session's extra folders (absolute) */
  extra?: string[];
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** third-party text as it may be shown and put in a draft: invisible
 *  characters and control characters out, cut to `max` */
function cleanText(v: unknown, max: number, oneLine = false): string {
  let s = typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
  s = stripInvisible(s).replace(/\r\n?/g, "\n").replace(CONTROL, "");
  if (oneLine) s = s.replace(/\s+/g, " ");
  s = s.trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

const SEVERITY_WORDS: Record<string, Severity> = {
  critical: "high",
  blocker: "high",
  high: "high",
  major: "high",
  error: "high",
  severe: "high",
  p0: "high",
  p1: "high",
  medium: "medium",
  moderate: "medium",
  warning: "medium",
  warn: "medium",
  normal: "medium",
  p2: "medium",
  low: "low",
  minor: "low",
  nit: "low",
  nitpick: "low",
  info: "low",
  trivial: "low",
  suggestion: "low",
  note: "low",
  p3: "low",
};

/** a reviewer's severity word; anything unknown reads as medium */
export function severityOf(v: unknown): Severity {
  return SEVERITY_WORDS[typeof v === "string" ? v.trim().toLowerCase() : ""] ?? "medium";
}

/** a positive whole line number ("12", "L12", "line 12", "12-14" → 12); 0 = none */
export function lineOf(v: unknown): number {
  const m = typeof v === "string" ? /^\s*(?:lines?\s*|l)?(\d{1,8})\b/i.exec(v) : null;
  const n = typeof v === "number" ? v : m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 10_000_000 ? n : 0;
}

const slashes = (p: string) => p.replace(/\\/g, "/").replace(/(.)\/{2,}/g, "$1/").replace(/(.)\/+$/, "$1");

/** `path` relative to `root` when it is inside it (case ignored for Windows
 *  paths), else null */
function inside(path: string, root: string): string | null {
  const r = slashes(root.trim());
  const p = slashes(path);
  if (!r || p.length <= r.length + 1 || p[r.length] !== "/") return null;
  const win = /^([A-Za-z]:\/|\/\/)/.test(r);
  const head = p.slice(0, r.length);
  if (win ? head.toLowerCase() !== r.toLowerCase() : head !== r) return null;
  const parts = p.slice(r.length + 1).split("/").filter((x) => x && x !== ".");
  return parts.length ? parts.join("/") : null;
}

/** A path a reviewer named, as the review store keys it: relative to the
 *  session's folder, or an extra folder's file by its absolute path (the
 *  Changes panel's key for those). Refused (null): `..` anywhere, a home
 *  path, an absolute path outside the session's folder and its extra
 *  folders, nothing at all. */
export function findingPath(raw: unknown, roots: ReviewRoots): string | null {
  let s = cleanText(raw, 1000, true)
    .replace(/^[`'"]+|[`'"]+$/g, "")
    .replace(/^@/, "")
    .replace(/^file:\/\//i, "");
  s = s.replace(/\\/g, "/");
  if (!s || s.startsWith("~")) return null;
  if (s.split("/").includes("..")) return null;
  if (/^(\/|[A-Za-z]:\/)/.test(s)) {
    const main = inside(s, roots.workdir);
    if (main) return main;
    for (const root of roots.extra ?? []) {
      const rel = inside(s, root);
      // the folder as the Changes panel spells it (`changeKey`), its own separators kept
      if (rel) return `${root.trim().replace(/(.)[\\/]+$/, "$1")}/${rel}`;
    }
    return null;
  }
  // a drive-relative Windows path ("C:x") is no path we can place
  if (/^[A-Za-z]:/.test(s)) return null;
  const parts = s.split("/").filter((x) => x && x !== ".");
  return parts.length ? parts.join("/") : null;
}

/** JSON as a model writes it: also with a comma before a closing bracket */
function looseParse(s: string): unknown {
  const t = s.trim();
  if (!t) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    /* try once more without trailing commas */
  }
  try {
    return JSON.parse(dropTrailingCommas(t));
  } catch {
    return undefined;
  }
}

/** `[1, 2,]` → `[1, 2]`: a comma right before a closing bracket, outside strings */
function dropTrailingCommas(s: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += s[i + 1] ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === ",") {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === "]" || s[j] === "}") continue;
    }
    out += c;
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// the keys a finding's words may come under (toFinding reads them in this order)
const TITLE_KEYS = ["title", "summary", "message"];
const BODY_KEYS = ["body", "description", "details", "detail", "explanation", "comment", "text", "reason"];

/** an entry with a finding's words (a quoted package.json is no review) */
const findingLike = (v: unknown): v is Record<string, unknown> =>
  isObject(v) && [...TITLE_KEYS, ...BODY_KEYS].some((k) => typeof v[k] === "string");

/** the entries of a findings list: an array (empty, or holding at least one
 *  finding), an object wrapping one, or a single finding on its own */
function entriesOf(v: unknown): unknown[] | null {
  if (Array.isArray(v)) return v.length === 0 || v.some(findingLike) ? v : null;
  if (!isObject(v)) return null;
  for (const k of ["findings", "issues", "comments", "problems"]) if (Array.isArray(v[k])) return entriesOf(v[k]);
  return findingLike(v) && ("file" in v || "path" in v || "line" in v || "severity" in v) ? [v] : null;
}

interface Found {
  entries: unknown[];
  /** the list's place in the reply (its fences included) */
  start: number;
  end: number;
}

/** fenced code blocks (``` or ~~~), with their place in the text; one left
 *  open runs to the end, like Markdown reads it */
function fencedBlocks(text: string): { start: number; end: number; lang: string; body: string }[] {
  const out: { start: number; end: number; lang: string; body: string }[] = [];
  let open: { fence: string; lang: string; start: number; body: number } | null = null;
  let pos = 0;
  for (const line of text.split("\n")) {
    const end = pos + line.length;
    if (!open) {
      const m = /^ {0,3}(`{3,}|~{3,})\s*([\w.+-]*)/.exec(line);
      // "```a```" on one line is inline code, not a fence (Markdown's rule for backticks)
      if (m && !(m[1][0] === "`" && line.slice(m[0].length).includes("`"))) {
        open = { fence: m[1], lang: m[2].toLowerCase(), start: pos, body: end + 1 };
      }
    } else {
      const c = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (c && c[1][0] === open.fence[0] && c[1].length >= open.fence.length) {
        out.push({ start: open.start, end, lang: open.lang, body: text.slice(open.body, Math.max(open.body, pos - 1)) });
        open = null;
      }
    }
    pos = end + 1;
  }
  if (open) out.push({ start: open.start, end: text.length, lang: open.lang, body: text.slice(Math.min(open.body, text.length)) });
  return out;
}

/** The findings list in a reply: a fenced block (json first, then any other),
 *  else a bare list that starts a line, read to the end of the reply or to
 *  its last closing bracket. */
function findList(text: string): Found | null {
  const blocks = fencedBlocks(text);
  const jsonish = (lang: string) => lang === "json" || lang === "jsonc" || lang === "json5";
  for (const b of [...blocks.filter((b) => jsonish(b.lang)), ...blocks.filter((b) => !jsonish(b.lang))]) {
    const entries = entriesOf(looseParse(b.body));
    if (entries) return { entries, start: b.start, end: b.end };
  }
  const starts = /^[ \t]*[[{]/gm;
  let tries = 0;
  for (let m = starts.exec(text); m && tries < 12; m = starts.exec(text), tries++) {
    const tail = text.slice(m.index);
    const whole = entriesOf(looseParse(tail));
    if (whole) return { entries: whole, start: m.index, end: text.length };
    const close = Math.max(tail.lastIndexOf("]"), tail.lastIndexOf("}"));
    if (close > 0) {
      const cut = entriesOf(looseParse(tail.slice(0, close + 1)));
      if (cut) return { entries: cut, start: m.index, end: m.index + close + 1 };
    }
  }
  return null;
}

/** one list entry as a finding, or null when it holds no words */
function toFinding(o: Record<string, unknown>, roots: ReviewRoots): ParsedFinding | null {
  const pick = (...keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null);
  const title = cleanText(pick(...TITLE_KEYS), 200, true);
  const body = cleanText(pick(...BODY_KEYS), 2000);
  if (!title && !body) return null;
  let line = lineOf(pick("line", "line_number", "lineNumber", "start_line", "startLine"));
  let file = cleanText(pick("file", "path", "filename", "file_path", "filePath"), 1000, true);
  // "src/a.ts:12" (and ":12:5"): the line rides on the path
  const suffix = /^(.*?\S):(\d+)(?::\d+)?$/.exec(file);
  if (suffix) {
    file = suffix[1];
    if (!line) line = lineOf(suffix[2]);
  }
  const path = file ? (findingPath(file, roots) ?? "") : "";
  return { path, line: path ? line : 0, severity: severityOf(pick("severity", "level", "priority")), title, body };
}

/** Reads a reviewer's reply: its findings list (fenced or bare JSON, unknown
 *  fields ignored, at most MAX_FINDINGS), every text cleaned of invisible
 *  characters, each path checked against the session's folders. No list =
 *  `json: false`, and the reply is shown as the plain answer it is. */
export function parseReviewReply(reply: string, roots: ReviewRoots): ParsedReview {
  const text = reply.length > MAX_REPLY ? reply.slice(0, MAX_REPLY) : reply;
  const found = findList(text);
  if (!found) return { json: false, findings: [], dropped: 0, summary: reply.trim() };
  const findings: ParsedFinding[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const e of found.entries) {
    const f = isObject(e) ? toFinding(e, roots) : null;
    const key = f ? [f.path, f.line, f.title, f.body].join("\0") : "";
    if (!f || seen.has(key) || findings.length >= MAX_FINDINGS) {
      dropped++;
      continue;
    }
    seen.add(key);
    findings.push(f);
  }
  return { json: true, findings, dropped, summary: without(text, found) };
}

const without = (text: string, found: Found) => (text.slice(0, found.start) + text.slice(found.end)).replace(/\n{3,}/g, "\n\n").trim();

/* ------------------------------------------ Codex's own reviewer's reply */

/** what a second opinion's `detail` says when Codex's own reviewer wrote it
 *  (main.rs second_opinion, `review/start`) */
export const CODEX_REVIEW = "codex-review";

/** A Codex account reviews with Codex's own reviewer (the CLI's `/review`):
 *  the picker calls it "Codex review". The backend falls back to the review
 *  question when the folder isn't a git repository or the codex is too old. */
export const nativeReviewer = (p: Pick<Profile, "provider">): boolean => p.provider === "codex" || p.provider === "claude";

/* ---------------------------------------- Claude's own reviewer's report */

/** what a second opinion's `detail` says when Claude's `/code-review` wrote
 *  it (main.rs second_opinion: its ReportFindings call's input, JSON) */
export const CLAUDE_REVIEW = "claude-review";

/** `/code-review`'s severities (probed on claude 2.1.332): important = this
 *  change adds or worsens it, pre_existing = there before, nit = minor; a
 *  finding with none is important (its changelog, 2.1.347) */
const CLAUDE_SEVERITY: Record<string, Severity> = { important: "high", pre_existing: "medium", nit: "low" };

/** Reads Claude's review: `{level, findings: [{file, line, summary,
 *  short_summary, failure_scenario, severity, category}]}`. Anything else is a
 *  plain answer (`json: false`): the reviewer wrote words instead of the call. */
export function parseClaudeReview(reply: string, roots: ReviewRoots): ParsedReview {
  const plain = { json: false, findings: [], dropped: 0, summary: reply.trim() };
  let v: unknown;
  try {
    v = JSON.parse(reply.length > MAX_REPLY ? "" : reply);
  } catch {
    return plain;
  }
  const list = v && typeof v === "object" ? (v as { findings?: unknown }).findings : undefined;
  if (!Array.isArray(list)) return plain;
  const findings: ParsedFinding[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of list) {
    const f = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const path = findingPath(f.file, roots) ?? "";
    const title = cleanText(f.short_summary || f.summary, 200, true);
    const body = cleanText([f.summary, f.failure_scenario].filter((x) => typeof x === "string" && x.trim()).join("\n\n"), 2000);
    const key = [path, f.line, title, body].join("\0");
    if ((!title && !body) || seen.has(key) || findings.length >= MAX_FINDINGS) {
      dropped++;
      continue;
    }
    seen.add(key);
    findings.push({ path, line: path ? lineOf(f.line) : 0, severity: f.severity ? (CLAUDE_SEVERITY[String(f.severity)] ?? "medium") : "high", title, body });
  }
  return { json: true, findings, dropped, summary: "" };
}

/** The heading Codex puts over its findings (codex-rs review_format.rs:
 *  "Review comment:" for one, "Full review comments:" for several). */
const CODEX_HEAD = /^(?:Review comment|Full review comments):\s*$/m;

/** Reads the review Codex rendered from its reviewer's findings (`review/start`,
 *  the `exitedReviewMode` text), checked on codex-cli 0.155.1 and 0.169.0:
 *  the overall explanation, a blank line, the heading, then per finding
 *  `- <title> — <absolute path>:<start>-<end>` and its body indented by two
 *  spaces. A title's `[P0]`…`[P3]` is its priority (P0/P1 high, P2 medium, P3
 *  low). A review with no heading is a plain answer (`json: false`): Codex
 *  renders a clean review as its explanation alone, but it does the same with
 *  a reviewer's answer that wasn't in its format (the raw text, which may
 *  describe problems in prose) and puts its own failure message there, and
 *  the rendered text can't tell these apart, so no clean review is claimed.
 *  Paths go through `findingPath` like any reviewer's. */
export function parseCodexReview(reply: string, roots: ReviewRoots): ParsedReview {
  const text = reply.length > MAX_REPLY ? reply.slice(0, MAX_REPLY) : reply;
  const head = CODEX_HEAD.exec(text);
  if (!head) return { json: false, findings: [], dropped: 0, summary: reply.trim() };
  const summary = text.slice(0, head.index).trim();
  const findings: ParsedFinding[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  let cur: { head: string; body: string[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const f = codexFinding(cur.head, cur.body.join("\n"), roots);
    const key = f ? [f.path, f.line, f.title, f.body].join("\0") : "";
    if (!f || seen.has(key) || findings.length >= MAX_FINDINGS) dropped++;
    else {
      seen.add(key);
      findings.push(f);
    }
    cur = null;
  };
  for (const line of text.slice(head.index + head[0].length).split("\n")) {
    const item = /^- (?:\[[ xX]\] )?(.*)$/.exec(line);
    if (item) {
      flush();
      cur = { head: item[1], body: [] };
    } else if (cur) cur.body.push(line.replace(/^ {2}/, ""));
  }
  flush();
  return { json: true, findings, dropped, summary };
}

/** one `- <title> — <path>:<start>-<end>` item and its body */
function codexFinding(head: string, body: string, roots: ReviewRoots): ParsedFinding | null {
  const at = head.lastIndexOf(" — ");
  let title = at >= 0 ? head.slice(0, at) : head;
  const loc = at >= 0 ? /^(.*\S):(\d+)(?:-(\d+))?\s*$/.exec(head.slice(at + 3)) : null;
  const pri = /^\s*\[(P[0-3])\]\s*/i.exec(title);
  if (pri) title = title.slice(pri[0].length);
  const t = cleanText(title, 200, true);
  const b = cleanText(body, 2000);
  if (!t && !b) return null;
  const path = loc ? (findingPath(loc[1], roots) ?? "") : "";
  return { path, line: path && loc ? lineOf(loc[2]) : 0, severity: severityOf(pri?.[1] ?? "medium"), title: t, body: b };
}

/** The reply without its findings list: what the answer's card shows once
 *  the findings went onto the diff (the whole reply when it holds none).
 *  `codex` = Codex's own reviewer wrote it (its rendered list goes). */
export function replySummary(reply: string, codex = false): string {
  if (codex) {
    const head = CODEX_HEAD.exec(reply);
    return head ? reply.slice(0, head.index).trim() : reply.trim();
  }
  const text = reply.length > MAX_REPLY ? reply.slice(0, MAX_REPLY) : reply;
  const found = findList(text);
  return found ? without(text, found) : reply.trim();
}

/* ------------------------------------------------------------- placing */

/** Where the Changes panel shows a reviewer's findings: on one of the files
 *  it lists (keyed like `changeKey`), or in its own lists: a file it doesn't
 *  list now (no longer different, or never changed here), and no usable file
 *  or line at all. */
export function placeFindings<T extends { path: string; line: number }>(
  items: T[],
  files: Pick<FileChange, "path" | "folder">[]
): { byFile: Map<string, T[]>; offDiff: T[]; noLine: T[] } {
  const keys = new Set(files.map(changeKey));
  const byFile = new Map<string, T[]>();
  const offDiff: T[] = [];
  const noLine: T[] = [];
  for (const it of items) {
    if (!it.path || it.line <= 0) noLine.push(it);
    else if (!keys.has(it.path)) offDiff.push(it);
    else byFile.set(it.path, [...(byFile.get(it.path) ?? []), it]);
  }
  return { byFile, offDiff, noLine };
}

/** the worst severity among `items` (null for none) */
export function worstSeverity(items: { severity: Severity }[]): Severity | null {
  for (const s of SEVERITIES) if (items.some((x) => x.severity === s)) return s;
  return null;
}
