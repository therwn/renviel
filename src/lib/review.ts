import { useSyncExternalStore } from "react";
import type { Provider } from "../api";
import { tt } from "../i18n";
import type { ParsedFinding, Severity } from "./diff-review";
import { mentionToken } from "./mention";

// Review comments on diff lines (DiffView's "+" on a line), per session and
// per viewer in localStorage, until they go into a message: Chat's review
// bar turns them into one request in the composer (`reviewPrompt`) — the
// person still sends it, nothing goes to an agent by itself.
// A reviewer's findings (lib/diff-review.ts: another account read the
// changes) live in the same list, marked with `finding`: they show on the
// diff and reach the bar only once the person picks them ("Fix this").

export interface ReviewComment {
  id: string;
  /** path as the diff shows it (relative to the session's folder); "" = a
   *  finding that names no usable file */
  path: string;
  /** 0 = a finding with no usable line */
  line: number;
  /** "old" = a removed line (its number in the old file) */
  side: "new" | "old";
  /** the line's text, so the agent finds it even after lines moved */
  code: string;
  /** the comment, or a finding's body */
  text: string;
  /** set on a reviewer's finding: who found it and how bad it is */
  finding?: ReviewFinding;
}

export interface ReviewFinding {
  /** the review it came from (ReviewRun.id) */
  run: string;
  /** the account that reviewed */
  profile: string;
  provider: Provider;
  /** its name when it reviewed ("Claude · Personal") */
  reviewer: string;
  severity: Severity;
  title: string;
  /** picked with "Fix this": it goes into the next message */
  selected?: boolean;
}

/** One finished review: which second-opinion answer it was, and what came
 *  of it (the card under that answer says so). */
export interface ReviewRun {
  id: string;
  /** the second-opinion message holding the reply (its ts) */
  reply: number;
  profile: string;
  provider: Provider;
  reviewer: string;
  /** findings: the reply held a findings list (maybe empty); plain: it didn't */
  status: "findings" | "plain";
  count: number;
  dropped: number;
}

const KEY = (sid: string) => `renviel-review:${sid}`;
const RUNS_KEY = (sid: string) => `renviel-review-runs:${sid}`;
/** the newest reviews remembered per session */
const MAX_RUNS = 20;
const cache = new Map<string, ReviewComment[]>();
const runCache = new Map<string, ReviewRun[]>();
const subs = new Set<() => void>();
const NONE: ReviewComment[] = [];
const NO_RUNS: ReviewRun[] = [];

function load<T>(key: string, ok: (x: unknown) => x is T): T[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) return parsed.filter(ok);
  } catch {
    /* storage unavailable or damaged */
  }
  return [];
}

function store(key: string, list: unknown[]) {
  try {
    if (list.length) localStorage.setItem(key, JSON.stringify(list));
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable: kept for this run */
  }
}

export function reviewComments(sid: string): ReviewComment[] {
  const hit = cache.get(sid);
  if (hit) return hit;
  const list = load(KEY(sid), valid);
  const out = list.length ? list : NONE;
  cache.set(sid, out);
  return out;
}

const SEVERITY = new Set(["high", "medium", "low"]);

function validFinding(f: unknown): boolean {
  if (f === undefined) return true;
  const x = f as ReviewFinding;
  return (
    !!x &&
    typeof x.run === "string" &&
    typeof x.profile === "string" &&
    typeof x.provider === "string" &&
    typeof x.reviewer === "string" &&
    SEVERITY.has(x.severity) &&
    typeof x.title === "string" &&
    (x.selected === undefined || typeof x.selected === "boolean")
  );
}

function valid(c: unknown): c is ReviewComment {
  const x = c as ReviewComment;
  return (
    !!x &&
    typeof x.id === "string" &&
    typeof x.path === "string" &&
    typeof x.line === "number" &&
    (x.side === "new" || x.side === "old") &&
    typeof x.code === "string" &&
    typeof x.text === "string" &&
    validFinding(x.finding)
  );
}

function validRun(r: unknown): r is ReviewRun {
  const x = r as ReviewRun;
  return (
    !!x &&
    typeof x.id === "string" &&
    typeof x.reply === "number" &&
    typeof x.profile === "string" &&
    typeof x.provider === "string" &&
    typeof x.reviewer === "string" &&
    (x.status === "findings" || x.status === "plain") &&
    typeof x.count === "number" &&
    typeof x.dropped === "number"
  );
}

function put(sid: string, list: ReviewComment[]) {
  cache.set(sid, list);
  store(KEY(sid), list);
  subs.forEach((f) => f());
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export function addReviewComment(sid: string, c: Omit<ReviewComment, "id">) {
  put(sid, [...reviewComments(sid), { ...c, id: newId() }]);
}

/** a comment deleted, or a finding dismissed */
export function removeReviewComment(sid: string, id: string) {
  put(
    sid,
    reviewComments(sid).filter((c) => c.id !== id)
  );
}

/** Everything of the session: its comments, findings and reviews (the
 *  session is deleted). */
export function clearReview(sid: string) {
  put(sid, []);
  putRuns(sid, []);
}

/** puts back a cleared list (the review bar's Undo); entries still there
 *  take the restored version (a finding picked again) */
export function restoreReview(sid: string, list: ReviewComment[]) {
  put(sid, [...list, ...reviewComments(sid).filter((c) => !list.some((x) => x.id === c.id))]);
}

/** What the review bar lists and "Add to message" sends: the person's own
 *  comments and the findings picked with "Fix this". */
export const forMessage = (list: ReviewComment[]): ReviewComment[] => list.filter((c) => !c.finding || c.finding.selected);

/** The review bar's Clear: the person's comments go and picked findings go
 *  back to the diff. Returns what was listed, for Undo (`restoreReview`). */
export function clearBar(sid: string): ReviewComment[] {
  const list = reviewComments(sid);
  const shown = forMessage(list);
  put(
    sid,
    list.flatMap((c) => (!c.finding ? [] : c.finding.selected ? [{ ...c, finding: { ...c.finding, selected: undefined } }] : [c]))
  );
  return shown;
}

/** "Add to message": what the bar lists leaves the list (it is in the draft
 *  now); the findings nobody picked stay on the diff. */
export function takeForMessage(sid: string): ReviewComment[] {
  const list = reviewComments(sid);
  const out = forMessage(list);
  put(
    sid,
    list.filter((c) => !out.includes(c))
  );
  return out;
}

/** "Fix this" (on) or back to the diff (off). `code` = the line's text when
 *  it was picked on a diff, so the agent finds the line after it moved. */
export function selectFinding(sid: string, id: string, on: boolean, code?: string) {
  put(
    sid,
    reviewComments(sid).map((c) =>
      c.id === id && c.finding ? { ...c, code: code ?? c.code, finding: { ...c.finding, selected: on || undefined } } : c
    )
  );
}

/** A finished review's findings, beside the person's comments. A new review
 *  by the same account replaces that account's earlier findings nobody
 *  picked: they were about the code as it was then. Picked ones stay. */
export function addFindings(sid: string, run: Omit<ReviewRun, "count" | "dropped" | "status" | "reply">, list: ParsedFinding[]) {
  const keep = reviewComments(sid).filter((c) => !c.finding || c.finding.selected || c.finding.profile !== run.profile);
  const fresh: ReviewComment[] = list.map((f) => ({
    id: newId(),
    path: f.path,
    line: f.line,
    side: "new",
    code: "",
    text: f.body,
    finding: { run: run.id, profile: run.profile, provider: run.provider, reviewer: run.reviewer, severity: f.severity, title: f.title },
  }));
  put(sid, [...keep, ...fresh]);
}

export function reviewRuns(sid: string): ReviewRun[] {
  const hit = runCache.get(sid);
  if (hit) return hit;
  const list = load(RUNS_KEY(sid), validRun);
  const out = list.length ? list : NO_RUNS;
  runCache.set(sid, out);
  return out;
}

function putRuns(sid: string, list: ReviewRun[]) {
  runCache.set(sid, list);
  store(RUNS_KEY(sid), list);
  subs.forEach((f) => f());
}

/** remembers a finished review (the newest MAX_RUNS) */
export function addReviewRun(sid: string, run: ReviewRun) {
  putRuns(sid, [...reviewRuns(sid).filter((r) => r.id !== run.id), run].slice(-MAX_RUNS));
}

/** the review a second-opinion message answered, if it was one */
export function reviewRunFor(runs: ReviewRun[], m: { role: string; kind: string; ts: number }): ReviewRun | null {
  if (m.role !== "agent" || m.kind !== "second") return null;
  return runs.find((r) => r.reply === m.ts) ?? null;
}

function subscribe(f: () => void) {
  subs.add(f);
  return () => subs.delete(f);
}

/** the session's comments; re-renders when any list changes */
export function useReview(sid: string): ReviewComment[] {
  return useSyncExternalStore(subscribe, () => reviewComments(sid));
}

/** the session's finished reviews */
export function useReviewRuns(sid: string): ReviewRun[] {
  return useSyncExternalStore(subscribe, () => reviewRuns(sid));
}

/** One request out of the comments, file by file in line order: the file
 *  as an @mention (run_turn resolves it to an absolute path), the line, its
 *  code and the comment. A reviewer's finding adds its severity and title,
 *  and the request says such items are another agent's, to be checked. */
export function reviewPrompt(comments: ReviewComment[]): string {
  const sorted = [...comments].sort(
    (a, b) =>
      // findings that name no file come last
      Number(!a.path) - Number(!b.path) ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      (a.side === b.side ? 0 : a.side === "old" ? -1 : 1)
  );
  const items = sorted.map((c, i) => {
    const where = !c.line
      ? ""
      : c.side === "old"
        ? tt("ws.review.prompt.removed", { line: c.line })
        : tt("ws.review.prompt.line", { line: c.line });
    const head = c.path ? [mentionToken(c.path), where].filter(Boolean).join(" ") : tt("dr.prompt.noFile");
    const code = c.code.trim().slice(0, 200);
    const f = c.finding;
    const title = f ? `${tt("dr.prompt.finding", { severity: tt(`dr.sev.${f.severity}`).toLowerCase() })}${f.title ? `: ${f.title}` : ""}` : "";
    const body = [title, c.text.trim()]
      .filter(Boolean)
      .join("\n")
      .split("\n")
      .map((l) => `   ${l}`)
      .join("\n");
    return `${i + 1}. ${head}\n${code ? `   > ${code}\n` : ""}${body}`;
  });
  const note = comments.some((c) => c.finding) ? `\n${tt("dr.prompt.note")}` : "";
  return `${tt("ws.review.prompt.head")}${note}\n\n${items.join("\n\n")}`;
}
