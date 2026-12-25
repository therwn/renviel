import type { PrDetail, PrPanelData, ReviewFeedback, ReviewThread, SessionInfo, FailedCheck } from "../api";
import { tt, type I18nKey } from "../i18n";
import { addToDraft } from "./drafts";
import { failingChecksPrompt, reviewFeedbackPrompt } from "./pr";

// "Watch" on the pull-request panel (PrPanel.tsx): while Renviel is open, a
// watched session's pull request is read every few minutes, and when a check
// fails, changes are requested or a new review comment arrives, the person is
// told and the "Send failing checks" / "Send review comments" text goes into
// that session's message box. Nothing is ever sent: the person reads it and
// sends it (the owner's rule: nothing goes to an agent by itself).
//
// What is watched is a per-viewer choice kept in localStorage (like a folded
// block), with the last state read, so changes that came while Renviel was
// closed are noticed at the next read. The diff between two reads is pure
// (`watchEvents`) and so is one pass over the watched sessions (`watchTick`,
// its git / gh reads and its effects passed in), so both are tested without a
// window (src/pr-watch.test.ts).

/** how often a watched pull request is read again */
export const WATCH_EVERY_MS = 5 * 60_000;
/** review comments remembered per pull request (newest kept) */
const MAX_COMMENTS = 300;
const STORE = "renviel-pr-watch";

/** What one read of a pull request leaves to compare the next one with. */
export interface WatchSnap {
  /** the pull request's number (another one = a new start) */
  pr: number;
  /** the failing checks, `workflow<TAB>name` */
  failing: string[];
  /** GitHub's review decision (GitLab: none) */
  decision: string | null;
  /** a key per review thread (its link and how many comments it holds, so a
   *  reply in an old thread is news) and per review (its link); null = they
   *  couldn't be read */
  comments: string[] | null;
}

export type WatchEvent =
  | { kind: "checks"; names: string[] }
  | { kind: "changes" }
  | { kind: "comments"; n: number };

// a tab can be in neither a workflow's name nor a check's (both are one line)
const checkKey = (c: { workflow: string; name: string }) => `${c.workflow}\t${c.name}`;
/** a check as a person reads it: its name */
const checkName = (key: string) => key.slice(key.indexOf("\t") + 1);

/** A thread as the watch remembers it: its link and its number of comments
 *  (GitHub's whole count; a build without it, the comments read), so a reply
 *  in a thread already seen counts as a new comment. */
export const threadKey = (t: ReviewThread): string => (t.url ? `${t.url}#${t.comments ?? 1 + t.replies.length}` : "");

/** The snapshot of one read: null when there is no open pull request to watch
 *  (none yet, merged, closed, gh missing or signed out). */
export function snapOf(panel: PrPanelData | null, fb: ReviewFeedback | null): WatchSnap | null {
  const pr = panel?.pr;
  if (!pr || pr.state !== "OPEN") return null;
  const failing = [...new Set(panel.checks.filter((c) => c.bucket === "fail").map(checkKey))].sort();
  const comments = fb ? [...new Set([...fb.threads.map(threadKey), ...fb.reviews.map((r) => r.url)].filter(Boolean))].slice(-MAX_COMMENTS) : null;
  return { pr: pr.number, failing, decision: pr.review_decision ?? null, comments };
}

/** What changed between two reads: a check that is failing now and wasn't
 *  failing before (a re-run that fails again counts), changes requested
 *  where they weren't, review comments not seen before. The first read of a
 *  pull request (nothing before, or another number) says nothing: watching
 *  starts from what is there. */
export function watchEvents(prev: WatchSnap | null, next: WatchSnap): WatchEvent[] {
  if (!prev || prev.pr !== next.pr) return [];
  const out: WatchEvent[] = [];
  const before = new Set(prev.failing);
  const names = next.failing.filter((k) => !before.has(k));
  if (names.length) out.push({ kind: "checks", names });
  if (next.decision === "CHANGES_REQUESTED" && prev.decision !== "CHANGES_REQUESTED") out.push({ kind: "changes" });
  if (prev.comments && next.comments) {
    const seen = new Set(prev.comments);
    const n = next.comments.filter((c) => !seen.has(c)).length;
    if (n) out.push({ kind: "comments", n });
  }
  return out;
}

/** Comments that couldn't be read this time keep the last known list, so the
 *  next read doesn't take every old comment for a new one. */
export function carryComments(prev: WatchSnap | null, next: WatchSnap): WatchSnap {
  return next.comments === null && prev && prev.pr === next.pr ? { ...next, comments: prev.comments } : next;
}

/** Only what a pass found new, so the draft never gets the same text twice:
 *  the threads whose key wasn't in the last read (a new thread, or one with a
 *  new reply: the whole thread goes, for its context) and the reviews whose
 *  link wasn't. Changes requested with no new text of their own bring the
 *  reviews that ask for them. */
export function newFeedback(prev: WatchSnap | null, fb: ReviewFeedback, events: WatchEvent[]): ReviewFeedback {
  const seen = new Set(prev?.comments ?? []);
  const none = !prev?.comments || !events.some((e) => e.kind === "comments");
  const threads = none ? [] : fb.threads.filter((t) => t.url && !seen.has(threadKey(t)));
  let reviews = none ? [] : fb.reviews.filter((r) => r.url && !seen.has(r.url));
  if (events.some((e) => e.kind === "changes") && !threads.length && !reviews.length) {
    reviews = fb.reviews.filter((r) => r.state === "CHANGES_REQUESTED");
  }
  return { ...fb, threads, reviews };
}

/** The checks that just started failing (`names`, `workflow<TAB>name`). A
 *  check whose log rides on another check of the same run gets that log. */
export function newFailures(failed: FailedCheck[], names: string[]): FailedCheck[] {
  const want = new Set(names);
  const run = (link: string) => /\/runs\/(\d+)/.exec(link)?.[1] ?? null;
  return failed
    .filter((f) => want.has(checkKey(f)))
    .map((f) => {
      if (f.log || f.note !== "same-run") return f;
      const r = run(f.link);
      const carrier = r ? failed.find((o) => o.log && run(o.link) === r) : undefined;
      return carrier ? { ...f, log: carrier.log, note: null } : f;
    });
}

/* ------------------------------------------------------------- the store */

interface Entry {
  snap: WatchSnap | null;
}
type Store = Record<string, Entry>;

const listeners = new Set<() => void>();
let cache: Store | null = null;

function load(): Store {
  if (cache) return cache;
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    cache = v && typeof v === "object" && !Array.isArray(v) ? (v as Store) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function save(next: Store) {
  cache = next;
  try {
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch {
    /* kept for this run only */
  }
  for (const l of listeners) l();
}

export const isWatched = (sid: string): boolean => sid in load();
export const watchedIds = (): string[] => Object.keys(load());
export const watchSnap = (sid: string): WatchSnap | null => load()[sid]?.snap ?? null;

/** Watch a session's pull request, or stop (its last read goes with it). */
export function setWatched(sid: string, on: boolean, snap: WatchSnap | null = null) {
  const cur = load();
  if (on === (sid in cur) && !snap) return;
  const next = { ...cur };
  if (on) next[sid] = { snap: snap ?? cur[sid]?.snap ?? null };
  else delete next[sid];
  save(next);
}

export function putSnap(sid: string, snap: WatchSnap | null) {
  const cur = load();
  if (!(sid in cur)) return;
  save({ ...cur, [sid]: { snap } });
}

/** Sessions that are gone stop being watched. */
export function pruneWatched(alive: ReadonlySet<string>) {
  const cur = load();
  const gone = Object.keys(cur).filter((id) => !alive.has(id));
  if (!gone.length) return;
  const next = { ...cur };
  for (const id of gone) delete next[id];
  save(next);
}

export function onWatchChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** for tests: forget what was read from localStorage */
export function resetWatchCache() {
  cache = null;
}

/* ------------------------------------------------------------- one pass */

export interface WatchDeps {
  sessions: () => readonly SessionInfo[];
  /** a turn runs in the session (its files and branch are in flux) */
  running: (sid: string) => boolean;
  panel: (sid: string) => Promise<PrPanelData | null>;
  feedback: (sid: string) => Promise<ReviewFeedback | null>;
  failing: (sid: string) => Promise<FailedCheck[]>;
  /** the repository's top (review paths are relative to it) */
  root: (sid: string) => Promise<string | null>;
  /** puts text into the session's message box (lib/drafts.ts addToDraft) */
  draft: (sid: string, text: string) => void;
  /** tells the person (a toast, and the OS when the window is away) */
  tell: (session: SessionInfo, pr: PrDetail, events: WatchEvent[]) => void;
  tr?: (key: I18nKey, vars?: Record<string, string | number>) => string;
}

/** One pass over the watched sessions, one at a time: read the pull request
 *  (and its review comments), compare with the last read, put what is new in
 *  the session's message box and tell the person. A session whose turn runs
 *  is left for the next pass. Never sends anything. */
export async function watchTick(d: WatchDeps): Promise<void> {
  const tr = d.tr ?? tt;
  const sessions = d.sessions();
  pruneWatched(new Set(sessions.map((s) => s.id)));
  for (const sid of watchedIds()) {
    const session = sessions.find((s) => s.id === sid);
    if (!session || d.running(sid)) continue;
    const panel = await d.panel(sid).catch(() => null);
    const pr = panel?.pr;
    if (!panel || !pr || pr.state !== "OPEN") {
      // nothing open to watch now: a later pull request starts afresh
      if (panel && panel.status !== "error") putSnap(sid, null);
      continue;
    }
    const prev = watchSnap(sid);
    const fb = await d.feedback(sid).catch(() => null);
    const next = carryComments(prev, snapOf(panel, fb)!);
    const events = watchEvents(prev, next);
    putSnap(sid, next);
    if (!events.length) continue;
    // only what is new goes into the draft: an earlier event's logs and
    // comments are already there (addToDraft appends)
    const parts: string[] = [];
    const checks = events.find((e) => e.kind === "checks");
    if (checks?.kind === "checks") {
      const failed = newFailures(await d.failing(sid).catch(() => []), checks.names);
      if (failed.length) parts.push(failingChecksPrompt(pr, failed, tr));
    }
    const asked = fb && events.some((e) => e.kind !== "checks") ? newFeedback(prev, fb, events) : null;
    if (asked && (asked.threads.length || asked.reviews.length)) {
      const root = await d.root(sid).catch(() => null);
      parts.push(reviewFeedbackPrompt(pr, asked, { root, workdir: session.workdir }, tr));
    }
    for (const p of parts) d.draft(sid, p);
    d.tell(session, pr, events);
  }
}

/** What a toast / notification says about one pass's events. */
export function eventText(pr: Pick<PrDetail, "number">, events: WatchEvent[], tr = tt): string {
  return events
    .map((e) =>
      e.kind === "checks"
        ? tr(e.names.length === 1 ? "arv.event.check" : "arv.event.checks", { n: pr.number, count: e.names.length, name: checkName(e.names[0]) })
        : e.kind === "changes"
          ? tr("arv.event.changes", { n: pr.number })
          : tr(e.n === 1 ? "arv.event.comment" : "arv.event.comments", { n: pr.number, count: e.n })
    )
    .join(" ");
}

/** the app's own draft path, for App */
export const draftInto = (sid: string, text: string) => void addToDraft(sid, text);
