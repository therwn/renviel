// The daily brief (2026-12-09): one answer to "what needs me", built from what
// the app already knows, by no model and with nothing sent. Its lines, the
// most urgent first:
//   1. sessions waiting on the person (an approval, a question, a paused
//      workflow, a held queue: lib/attention.ts "needs-you");
//   2. sessions whose turn failed while nobody looked;
//   3. scheduled runs that didn't finish or didn't run (skipped: signed out,
//      an overlap; a timeout), not opened yet (the inbox);
//   4. scheduled runs the runner stopped at their token budget, not opened yet;
//   5. pull requests with failing checks (a watched one's last read,
//      lib/pr-watch.ts, or the pull-request panel's last read, lib/pr-seen.ts);
//   6. pull requests waiting for the person's review (the pull-request
//      inbox's last list, lib/pr-seen.ts);
//   7. sessions finished but not read;
//   8. scheduled results not opened yet;
//   9. usage: a limit the person was near that has reset since (in the last
//      12 hours), or one that resets within the hour.
// Each line says how many and opens the first of them (a session, the
// scheduled tasks, a session's pull-request panel, the pull-request inbox,
// Settings → Usage). Every line carries the keys of what it counts, so "Got
// it" can hide the card until something new arrives (`hasNew`); a key that
// ends in `@<n>` is news only when n grows (failing checks).
//
// Pure: hooks/useBrief.ts feeds it the app's state; StartView's card and the
// avatar's flyout (MyAvatar.tsx) draw it; src/brief.test.ts holds the rules.
import type { I18nKey } from "../i18n";
import type { Profile, Quota } from "../api";
import { IDLE, type Attention } from "./attention";
import { resetAtMs } from "../components/usage-ui";
import { QUOTA_WARN_AT, warnKey } from "./quota-warn";
import { providerAccountName } from "./account-name";

export type BriefKind = "waiting" | "failed" | "runFailed" | "runBudget" | "ciFailing" | "review" | "unread" | "results" | "usageReset" | "usageSoon";

/** the order of the lines, the most urgent first */
export const BRIEF_ORDER: readonly BriefKind[] = ["waiting", "failed", "runFailed", "runBudget", "ciFailing", "review", "unread", "results", "usageReset", "usageSoon"];

/** where a line goes when clicked; nothing is sent or changed */
export type BriefTarget =
  | { to: "session"; id: string }
  /** the scheduled tasks page (its inbox) */
  | { to: "tasks" }
  /** a session's Changes panel, where its pull request is */
  | { to: "pr"; sessionId: string }
  /** the pull-request inbox, read through this session's repository */
  | { to: "prInbox"; sessionId: string }
  /** Settings → Usage */
  | { to: "usage" };

export interface BriefItem {
  kind: BriefKind;
  /** how many things the line counts */
  count: number;
  /** the line's words for one (`.one`, with `vars`) or more (`.many`, `{n}`) */
  label: I18nKey;
  vars: Record<string, string | number>;
  /** a time the line names (ms): a usage reset */
  at?: number;
  target: BriefTarget;
  /** a key per thing counted, with what makes it new (a session's latest row,
   *  a run's id, a check count): "Got it" remembers them */
  keys: string[];
  /** the sessions a session line counts (waiting, failed, unread) */
  ids?: string[];
}

export interface BriefSession {
  id: string;
  title: string;
  archived_at?: number | null;
  /** epoch seconds of the newest row */
  last_ts?: number;
  updated_at?: number;
}

export interface BriefRun {
  id: string;
  name: string;
  status: string;
  /** why it didn't finish ("timeout", "account", …) */
  reason?: string | null;
  read: boolean;
  session_id?: string | null;
}

/** a pull request with failing checks, as last read */
export interface BriefPr {
  sessionId: string;
  number: number;
  /** the pull request itself (its link), so two sessions on one branch count it once */
  id?: string;
  /** how many checks failed */
  failing: number;
}

/** the pull-request inbox's last "review" list */
export interface BriefReviews {
  sessionId: string;
  rows: readonly { repo: string; number: number; title: string }[];
}

export interface BriefInputs {
  /** newest first */
  sessions: readonly BriefSession[];
  attention: ReadonlyMap<string, Attention>;
  /** the sessions scheduled runs made: their outcome is the run's line */
  runSessions?: ReadonlySet<string>;
  runs: readonly BriefRun[];
  prs: readonly BriefPr[];
  reviews: BriefReviews | null;
  profiles: readonly (Pick<Profile, "id" | "provider" | "label" | "account_hint"> & { quota?: readonly Quota[] | null })[];
  now: number;
}

/** a limit that reset longer ago than this is no longer news */
export const RESET_FRESH_MS = 12 * 3600e3;
/** a limit that resets within this is worth a line */
export const RESET_SOON_MS = 3600e3;
/** a run that didn't finish or didn't run: failed, hit a limit, missed its
 *  slot, skipped (the account signed out or interactive-only, an overlap), or
 *  timed out. A run the person stopped is not news. */
export const runFailed = (r: Pick<BriefRun, "status" | "reason">): boolean =>
  r.status === "failed" || r.status === "limit" || r.status === "missed" || r.status === "skipped" || (r.status === "stopped" && r.reason === "timeout");
/** a run the runner stopped at its token budget (automation-runner.ts: status
 *  "stopped", reason "tokens"): the runner stopped it, not the person, so it
 *  is news, with its own line */
export const runOverBudget = (r: Pick<BriefRun, "status" | "reason">): boolean => r.status === "stopped" && r.reason === "tokens";

const stamp = (s: BriefSession) => s.last_ts ?? s.updated_at ?? 0;

function item(kind: BriefKind, count: number, one: Record<string, string | number>, target: BriefTarget, keys: string[], at?: number): BriefItem {
  return { kind, count, label: `brief.${kind}.${count === 1 ? "one" : "many"}` as I18nKey, vars: count === 1 ? one : { n: count }, target, keys, ...(at != null ? { at } : {}) };
}

/** what the brief says now, the most urgent line first; [] when nothing needs the person */
export function buildBrief(i: BriefInputs): BriefItem[] {
  const out: BriefItem[] = [];
  const runs = i.runSessions ?? new Set<string>();

  // sessions, by the attention ladder
  const by: Record<"waiting" | "failed" | "unread", BriefSession[]> = { waiting: [], failed: [], unread: [] };
  for (const s of i.sessions) {
    const a = i.attention.get(s.id) ?? IDLE;
    if (a.state === "needs-you") by.waiting.push(s);
    // a scheduled run's session says how it ended through its run (below)
    else if (runs.has(s.id)) continue;
    else if (a.state === "error") by.failed.push(s);
    // an archived session that needs nothing is out of sight
    else if (a.state === "done-unread" && !s.archived_at) by.unread.push(s);
  }
  for (const kind of ["waiting", "failed"] as const) {
    const list = by[kind];
    if (list.length)
      out.push({
        ...item(kind, list.length, { title: list[0].title }, { to: "session", id: list[0].id }, list.map((s) => `${kind}:${s.id}:${stamp(s)}:${(i.attention.get(s.id) ?? IDLE).reason ?? ""}`)),
        ids: list.map((s) => s.id),
      });
  }

  // scheduled runs not opened yet
  const unreadRuns = i.runs.filter((r) => r.status !== "running" && !r.read);
  const failedRuns = unreadRuns.filter(runFailed);
  const budgetRuns = unreadRuns.filter(runOverBudget);
  // a run the person stopped tells nothing new
  const results = unreadRuns.filter((r) => !runFailed(r) && r.status !== "stopped");
  if (failedRuns.length) out.push(item("runFailed", failedRuns.length, { name: failedRuns[0].name }, { to: "tasks" }, failedRuns.map((r) => `run:${r.id}`)));
  if (budgetRuns.length) out.push(item("runBudget", budgetRuns.length, { name: budgetRuns[0].name }, { to: "tasks" }, budgetRuns.map((r) => `run:${r.id}`)));

  // pull requests: failing checks, then reviews asked of the person
  const alive = new Set(i.sessions.map((s) => s.id));
  // one line per pull request, however many sessions read it (a fork on the same branch)
  const byPr = new Map<string, BriefPr>();
  for (const p of i.prs) {
    if (p.failing <= 0 || !alive.has(p.sessionId)) continue;
    const id = p.id ?? `${p.sessionId}#${p.number}`;
    const had = byPr.get(id);
    if (!had || p.failing > had.failing) byPr.set(id, had ? { ...p, sessionId: had.sessionId } : p);
  }
  const prs = [...byPr.entries()];
  // the failing count is a level: fewer failing checks are not news (`hasNew`)
  if (prs.length) out.push(item("ciFailing", prs.length, { pr: prs[0][1].number }, { to: "pr", sessionId: prs[0][1].sessionId }, prs.map(([id, p]) => `ci:${id}@${p.failing}`)));
  const rev = i.reviews && alive.has(i.reviews.sessionId) ? i.reviews.rows : [];
  if (rev.length && i.reviews)
    out.push(item("review", rev.length, { pr: rev[0].number, title: rev[0].title }, { to: "prInbox", sessionId: i.reviews.sessionId }, rev.map((r) => `review:${r.repo}#${r.number}`)));

  const unread = by.unread;
  if (unread.length) out.push({ ...item("unread", unread.length, { title: unread[0].title }, { to: "session", id: unread[0].id }, unread.map((s) => `unread:${s.id}:${stamp(s)}`)), ids: unread.map((s) => s.id) });
  if (results.length) out.push(item("results", results.length, { name: results[0].name }, { to: "tasks" }, results.map((r) => `run:${r.id}`)));

  // usage: per signed-in account, its most used window near the line
  const reset: { name: string; key: string; at: number }[] = [];
  const soon: { name: string; key: string; at: number }[] = [];
  for (const p of i.profiles) {
    if (!p.account_hint) continue;
    const near = (p.quota ?? [])
      .filter((w) => Number.isFinite(Number(w.used_percent)) && Number(w.used_percent) / 100 >= QUOTA_WARN_AT - 1e-9)
      .map((w) => ({ w, at: resetAtMs(w.resets_at) }))
      .filter((x): x is { w: Quota; at: number } => x.at !== null)
      .sort((a, b) => b.w.used_percent - a.w.used_percent || b.at - a.at);
    const name = providerAccountName(p, i.profiles);
    const done = near.find((x) => x.at <= i.now && i.now - x.at <= RESET_FRESH_MS);
    const next = near.find((x) => x.at > i.now && x.at - i.now <= RESET_SOON_MS);
    if (done) reset.push({ name, key: `reset:${warnKey(p.id, done.w)}`, at: done.at });
    else if (next) soon.push({ name, key: `soon:${warnKey(p.id, next.w)}`, at: next.at });
  }
  if (reset.length) out.push(item("usageReset", reset.length, { name: reset[0].name }, { to: "usage" }, reset.map((x) => x.key), reset[0].at));
  if (soon.length) {
    soon.sort((a, b) => a.at - b.at);
    out.push(item("usageSoon", soon.length, { name: soon[0].name }, { to: "usage" }, soon.map((x) => x.key), soon[0].at));
  }

  return out.sort((a, b) => BRIEF_ORDER.indexOf(a.kind) - BRIEF_ORDER.indexOf(b.kind));
}

/** The lines the avatar's flyout adds under "Today": what its session list
 *  (`shown`, the rows it draws) doesn't already show. A session line stays
 *  out while every session it counts has its own row; with more sessions
 *  than the list draws, it comes back so nothing goes untold. */
export function todayItems(items: readonly BriefItem[], shown: ReadonlySet<string>): BriefItem[] {
  return items.filter((it) => !it.ids || it.ids.some((id) => !shown.has(id)));
}

/** The lines beside a notice about session `sid` (the avatar's balloon): the
 *  same ones, without that session in the line of those that wait. */
export function briefBeside(items: readonly BriefItem[], sid: string, titleOf: (id: string) => string): BriefItem[] {
  return items.flatMap((it) => {
    if (it.kind !== "waiting" || !it.ids?.includes(sid)) return [it];
    const ids = it.ids.filter((id) => id !== sid);
    if (!ids.length) return [];
    const one = ids.length === 1;
    return [{ ...it, ids, count: ids.length, label: one ? "brief.waiting.one" : "brief.waiting.many", vars: one ? { title: titleOf(ids[0]) } : { n: ids.length }, target: { to: "session", id: ids[0] } }];
  });
}

type T = (k: I18nKey, v?: Record<string, string | number>) => string;

/** a line's words; `time` words a reset time ("14:00") */
export function briefLine(it: BriefItem, t: T, time: (at: number) => string): string {
  return t(it.label, { ...it.vars, ...(it.at != null ? { time: time(it.at) } : {}) });
}

/** the counts in one sentence, for the notification: "2 waiting · 1 failed" */
export function briefCounts(items: readonly BriefItem[], t: T): string {
  return items.map((it) => t(`brief.short.${it.kind}.${it.count === 1 ? "one" : "many"}` as I18nKey, { n: it.count })).join(" · ");
}

// ---- "Got it": the keys the person has seen ------------------------------

/** every key of what the brief says now */
export const briefKeys = (items: readonly BriefItem[]): string[] => items.flatMap((it) => it.keys);

/** a key's level: `ci:…@3` → ["ci:…", 3]; a key without one → [key, null] */
function level(k: string): [string, number | null] {
  const m = /^(.*)@(\d+)$/.exec(k);
  return m ? [m[1], Number(m[2])] : [k, null];
}

/** something the person hasn't said "Got it" to. A key with a level
 *  (`…@<n>`) is seen when a seen key of the same thing had that level or more:
 *  checks that got better don't bring the card back, more failing ones do. */
export function hasNew(items: readonly BriefItem[], seen: ReadonlySet<string>): boolean {
  const top = new Map<string, number>();
  for (const k of seen) {
    const [b, n] = level(k);
    if (n !== null) top.set(b, Math.max(n, top.get(b) ?? -1));
  }
  return items.some((it) =>
    it.keys.some((k) => {
      if (seen.has(k)) return false;
      const [b, n] = level(k);
      return n === null || (top.get(b) ?? -1) < n;
    })
  );
}

export const SEEN_KEY = "renviel-brief-seen";
const EVENT = "renviel-brief";
/** keys kept, at most */
const KEEP = 500;

export function loadSeen(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** "Got it": what the brief says now is seen (only that: what left it is forgotten) */
export function markSeen(items: readonly BriefItem[]): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(briefKeys(items).slice(0, KEEP)));
  } catch {
    /* this run only */
  }
  window.dispatchEvent(new Event(EVENT));
}

// ---- the notification when the person comes back (off by default) ----------

export const NOTICE_KEY = "renviel-brief-notify";
/** when the window was last left, and the day it last said anything */
export const AWAY_KEY = "renviel-brief-away";
/** away at least this long counts as coming back */
export const AWAY_MS = 2 * 3600e3;

export function noticeOn(): boolean {
  try {
    return localStorage.getItem(NOTICE_KEY) === "on";
  } catch {
    return false;
  }
}

export function setNoticeOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(NOTICE_KEY, "on");
    else localStorage.removeItem(NOTICE_KEY);
  } catch {
    /* this run only */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** the brief's own stores changed (this window or another) */
export function onBrief(fn: () => void): () => void {
  const st = (e: StorageEvent) => (e.key === SEEN_KEY || e.key === NOTICE_KEY) && fn();
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", st);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", st);
  };
}

export interface Away {
  /** ms the window was last hidden or left; null = it is in front */
  leftAt: number | null;
  /** the local day ("2026-12-09") the app was last in front */
  day: string;
}

/** the local day of a time, "YYYY-MM-DD" */
export const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Is this a coming back? `launch`: the app just started (the first launch of
 *  a new day counts); otherwise the window came to the front again (away two
 *  hours or more counts). */
export function comesBack(prev: Away | null, now: number, launch: boolean): boolean {
  if (!prev) return launch;
  if (launch) return prev.day !== dayOf(now) || (prev.leftAt != null && now - prev.leftAt >= AWAY_MS);
  return prev.leftAt != null && now - prev.leftAt >= AWAY_MS;
}

/** What the window just did, for `awayStep`:
 *  - `launch`: the app started (`front`: its window is in front);
 *  - `leave`: the main window went behind or hid;
 *  - `inApp`: it is behind, but another Renviel window (a session window) is
 *    in front, so the person is still here;
 *  - `back`: the main window is in front again. */
export type AwayEvent = { kind: "launch"; front: boolean } | { kind: "leave" } | { kind: "inApp" } | { kind: "back" };

/** The notice's state machine: the next record, and whether to say the brief
 *  now. Time in a session window counts as being here (`inApp` moves the
 *  leaving forward), so only time outside Renviel adds up to coming back. */
export function awayStep(prev: Away | null, ev: AwayEvent, now: number): { next: Away; say: boolean } {
  const today = dayOf(now);
  switch (ev.kind) {
    case "launch":
      return { next: { leftAt: ev.front ? null : now, day: today }, say: comesBack(prev, now, true) };
    case "leave":
      return { next: prev?.leftAt != null ? prev : { leftAt: now, day: prev?.day ?? today }, say: false };
    case "inApp":
      // still in the app: it was in front today, and the leaving starts again from now
      return { next: prev?.leftAt != null ? { leftAt: now, day: today } : (prev ?? { leftAt: null, day: today }), say: false };
    case "back":
      return { next: { leftAt: null, day: today }, say: comesBack(prev, now, false) };
  }
}

export function loadAway(): Away | null {
  try {
    const v = JSON.parse(localStorage.getItem(AWAY_KEY) ?? "null");
    if (!v || typeof v !== "object" || typeof v.day !== "string") return null;
    return { leftAt: typeof v.leftAt === "number" ? v.leftAt : null, day: v.day };
  } catch {
    return null;
  }
}

export function saveAway(a: Away): void {
  try {
    localStorage.setItem(AWAY_KEY, JSON.stringify(a));
  } catch {
    /* this run only */
  }
}
