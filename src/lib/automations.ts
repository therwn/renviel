import { turnErrorText } from "./turn-error";
import type { ChatMsg, Profile, Provider } from "../api";
import type { I18nKey } from "../i18n";
import { interactiveOnly, READ_ONLY_PROVIDERS } from "../providers";
import { worktreeStamp } from "./worktree";
import { cronDay, cronMinGap, parseCron } from "./cron";
import { normalizeCap, overCap } from "./budgets";

// Automations: a prompt that runs by itself on a schedule, on one account, in
// one folder, and leaves its result in an inbox. A run is ONE turn in a
// session of its own; the runner (automation-runner.ts) drives it, this file
// is the model and the pure rules — when a schedule is next due, which runs
// start now / are skipped / were missed, what an account may run, how a
// finished turn reads as a result. Nothing here touches the clock or the
// backend: `now` and the time zone come in, so the DST edges are testable.
//
// A run is deliberately not tied to schedules: `RunSpec` is "a prompt, an
// account, a folder, a mode and a budget", and an `AutomationRun` is its
// result record — whatever decides a run is due (a schedule, a person's "Run
// now", a queue of issues) starts one and shows up in the same inbox.

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/* ------------------------------------------------------------- constants */

/** the shortest interval; a schedule below it is refused (mirrors automations.rs) */
export const MIN_INTERVAL_MIN = 30;
/** the longest (a week — "weekly" is the schedule for anything slower) */
export const MAX_INTERVAL_MIN = 7 * 24 * 60;
/** a run that has gone this long is stopped */
export const RUN_BUDGET_MS = 30 * 60_000;
/** after Stop, how long the runner waits for the turn to end before it gives up on it */
export const STOP_GRACE_MS = 90_000;
/** unattended turns at once, all sources together */
export const MAX_CONCURRENT = 2;
/** a run due while Renviel was closed still runs when it is less late than this; later it is "missed" */
export const LATE_LIMIT_MS = 12 * 3_600_000;
/** the inbox keeps this many results (mirrors automations.rs) */
export const MAX_RUNS = 200;
export const MAX_AUTOMATIONS = 50;
export const MAX_PROMPT_CHARS = 8000;

const DAY = 86_400_000;

/* ----------------------------------------------------------------- types */

export type AutomationMode = "readonly" | "branch";

export type Schedule =
  | { kind: "every"; minutes: number }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; days: number[]; time: string }
  /** five-field cron in local time (lib/cron.ts) */
  | { kind: "cron"; expr: string };

export interface Automation {
  id: string;
  name: string;
  prompt: string;
  profile_id: string;
  /** a folder (`~/` allowed); "branch" mode needs a git repository with a commit */
  workdir: string;
  /** local time, "HH:MM"; weekly days are 0 = Sunday … 6 = Saturday */
  schedule: Schedule;
  mode: AutomationMode;
  enabled: boolean;
  /** ms: when its schedule last fired — a run started, was skipped or was
   *  missed (a person's "Run now" doesn't count). Only ever moves forward. */
  last_run_at?: number | null;
  /** ms: its schedule counts from here — set when it is created, switched on
   *  or its schedule changes, so a paused automation doesn't answer for the
   *  slots it slept through */
  armed_at?: number | null;
  /** tokens one run may use; past it the run is stopped like at its time
   *  limit (reason "tokens"). null / absent = no cap (lib/budgets.ts) */
  token_cap?: number | null;
  /** tokens this task's runs may use per local day; once they have, its later
   *  slots that day are skipped (reason "daybudget"). A person's Run now still runs. */
  day_token_cap?: number | null;
}

export type RunStatus = "running" | "finished" | "failed" | "limit" | "stopped" | "skipped" | "missed";
export type RunTrigger = "schedule" | "manual" | "queue";

/** What a run left behind: one row of the inbox. Kept in ~/.renviel/automation-runs.json. */
export interface AutomationRun {
  id: string;
  /** who asked for it: "automation", or another source (an issue queue) */
  source: string;
  /** that source's own id (an automation's id) */
  source_id: string;
  /** what the row is called — the automation's name when it was due */
  name: string;
  trigger: RunTrigger;
  status: RunStatus;
  mode: AutomationMode;
  /** ms: when the scheduler (or a person) made this record */
  created_at: number;
  /** ms: the slot it was due for (= created_at for a manual run) */
  due_at: number;
  started_at?: number | null;
  ended_at?: number | null;
  /** its session, in the normal session list */
  session_id?: string | null;
  profile_id?: string | null;
  provider?: Provider | null;
  /** the account's label when it ran */
  account?: string | null;
  /** the branch a "branch" run worked on */
  branch?: string | null;
  /** the reply's first lines */
  summary?: string | null;
  /** why it didn't finish / didn't run: a code from `REASONS` or free text */
  reason?: string | null;
  /** files the turn changed */
  files?: number;
  /** tokens the run's turn used (its turn record, else the last running read) */
  tokens?: number | null;
  /** USD at the app's prices (lib/pricing.ts), when it had one */
  cost_usd?: number | null;
  read: boolean;
  /** room for whatever a source wants to keep next to the row */
  meta?: unknown;
}

/** a run to start: what the runner needs, from whoever decided it is due */
export interface RunSpec {
  source: string;
  source_id: string;
  name: string;
  prompt: string;
  profile_id: string;
  workdir: string;
  mode: AutomationMode;
  /** wall-clock cap in ms (default `RUN_BUDGET_MS`); then Stop is sent */
  budget_ms?: number;
  /** token cap (none by default); past it Stop is sent the same way */
  token_cap?: number | null;
  /** the stem of a "branch" run's git branch */
  branch?: string;
  /** the session's title (default "Automation · name · date") */
  title?: string;
  /** what the agent's note calls the run (default `name`). A source whose name
   *  is somebody else's text (an issue's title) gives a label of its own here:
   *  the note is the app's voice and must not carry what other people wrote. */
  note_name?: string;
  trigger: RunTrigger;
  /** the slot it is for (default: now) */
  due_at?: number;
  meta?: unknown;
}

/* ------------------------------------------------------------ schedules */

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "9:05" / "09:05" → hours and minutes; null when it isn't a 24-hour time */
export function parseTime(s: string | undefined | null): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((s ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? { h, m: mi } : null;
}

export const fmtClock = (h: number, m: number) => `${pad2(h)}:${pad2(m)}`;

export type ScheduleProblem = "interval" | "time" | "days" | "cron";

/** what is wrong with a schedule, null when it is fine */
export function scheduleProblem(s: Schedule | null | undefined): ScheduleProblem | null {
  if (!s) return "time";
  if (s.kind === "every") {
    return Number.isInteger(s.minutes) && s.minutes >= MIN_INTERVAL_MIN && s.minutes <= MAX_INTERVAL_MIN ? null : "interval";
  }
  if (s.kind === "cron") {
    const c = typeof s.expr === "string" ? parseCron(s.expr) : null;
    if (!c) return "cron";
    return cronMinGap(c) >= MIN_INTERVAL_MIN ? null : "interval";
  }
  if (!parseTime(s.time)) return "time";
  if (s.kind === "weekly") {
    const ok = Array.isArray(s.days) && s.days.length > 0 && s.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    return ok ? null : "days";
  }
  return null;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** the zone's formatter; an unknown zone name falls back to this machine's */
function formatterFor(tz: string | undefined): Intl.DateTimeFormat {
  const key = tz ?? "";
  let f = formats.get(key);
  if (!f) {
    const opts: Intl.DateTimeFormatOptions = {
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    };
    try {
      f = new Intl.DateTimeFormat("en-US", { ...opts, timeZone: tz });
    } catch {
      f = new Intl.DateTimeFormat("en-US", opts);
    }
    formats.set(key, f);
  }
  return f;
}

/** the zone's wall clock at an instant */
function wallAt(epoch: number, tz: string | undefined) {
  const parts = formatterFor(tz).formatToParts(new Date(epoch));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: n("year"), mo: n("month"), d: n("day"), h: n("hour") % 24, mi: n("minute"), s: n("second") };
}

/** the zone's offset from UTC (ms) at an instant */
function offsetAt(epoch: number, tz: string | undefined): number {
  const w = wallAt(epoch, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(epoch / 1000) * 1000;
}

/** The instant a wall-clock time happens in `tz`, the way java.time reads it:
 *  a time that happens twice (the clocks go back) is its first occurrence, one
 *  that doesn't happen (the clocks go forward) is shifted on by the length of
 *  the gap — 02:30 on a spring-forward night in New York is 03:30. */
export function zonedEpoch(y: number, mo: number, d: number, h: number, mi: number, tz?: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const before = offsetAt(wall - DAY, tz);
  const after = offsetAt(wall + DAY, tz);
  const hits = [...new Set([before, after])]
    .map((o) => wall - o)
    .filter((t) => offsetAt(t, tz) === wall - t)
    .sort((a, b) => a - b);
  return hits.length ? hits[0] : wall - before;
}

const ALL_DAYS = new Set([0, 1, 2, 3, 4, 5, 6]);
const WEEKDAYS = new Set([1, 2, 3, 4, 5]);

/** The first time the schedule is due after `after` (ms), in the local time of
 *  `tz` (default: this machine's). An interval counts from `after`; the others
 *  are wall-clock times, so a day across a clock change is 23 or 25 hours long
 *  and the 09:00 slot stays 09:00. null for a schedule that is not valid. */
export function nextRunAt(s: Schedule, after: number, tz?: string): number | null {
  if (scheduleProblem(s)) return null;
  if (s.kind === "every") return after + s.minutes * 60_000;
  if (s.kind === "cron") return cronNext(s.expr, after, tz);
  const t = parseTime(s.time)!;
  const days = s.kind === "daily" ? ALL_DAYS : s.kind === "weekdays" ? WEEKDAYS : new Set(s.days);
  const w = wallAt(after, tz);
  for (let i = 0; i <= 8; i++) {
    const day = new Date(Date.UTC(w.y, w.mo - 1, w.d + i));
    if (!days.has(day.getUTCDay())) continue;
    const at = zonedEpoch(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), t.h, t.m, tz);
    if (at > after) return at;
  }
  return null;
}

/** The first time a cron expression is due after `after`, in `tz`'s local
 *  time: days are walked on the wall calendar (a year at most), each day's
 *  hours and minutes in order, through `zonedEpoch` (a time the clocks skip
 *  runs once the gap shifted it, a repeated one once). */
export function cronNext(expr: string, after: number, tz?: string): number | null {
  const c = parseCron(expr);
  if (!c) return null;
  const w = wallAt(after, tz);
  for (let i = 0; i <= 400; i++) {
    const day = new Date(Date.UTC(w.y, w.mo - 1, w.d + i));
    if (!cronDay(c, day.getUTCMonth() + 1, day.getUTCDate(), day.getUTCDay())) continue;
    for (const h of c.hours)
      for (const m of c.minutes) {
        const at = zonedEpoch(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, m, tz);
        if (at > after) return at;
      }
  }
  return null;
}

/** The latest time the schedule was due in (anchor, now], null when it wasn't.
 *  Several slots passed while nobody was looking count as one: the latest. */
export function lastDue(s: Schedule, anchor: number, now: number, tz?: string): number | null {
  if (s.kind === "every") {
    const t = nextRunAt(s, anchor, tz);
    return t != null && t <= now ? t : null;
  }
  // slots are at most a day apart (a week for one weekly day): only the last
  // days matter — what is older is "missed" whichever slot it was
  let cursor = Math.max(anchor, now - 8 * DAY);
  let last: number | null = null;
  // a cron may run every 30 minutes: 8 days of it is 384 slots
  const steps = s.kind === "cron" ? 400 : 64;
  for (let i = 0; i < steps; i++) {
    const t = nextRunAt(s, cursor, tz);
    if (t == null || t > now) break;
    last = t;
    cursor = t;
  }
  return last;
}

/** The time its schedule counts from: when it was armed, when it last fired,
 *  and the newest scheduled record in the inbox (a settings file that came back
 *  from an older copy must not make a slot fire twice). 0 = never armed. */
export function anchorOf(a: Automation, runs: AutomationRun[]): number {
  let t = Math.max(a.armed_at ?? 0, a.last_run_at ?? 0);
  for (const r of runs) {
    if (r.source === "automation" && r.source_id === a.id && r.trigger === "schedule" && r.created_at > t) t = r.created_at;
  }
  return t;
}

/** When the automation runs next, from what has happened so far (null when
 *  disabled or its schedule is invalid). A time already past means it is due
 *  and waits for the scheduler / a free slot. */
export function nextRunFor(a: Automation, runs: AutomationRun[], now: number, tz?: string): number | null {
  if (!a.enabled) return null;
  const anchor = anchorOf(a, runs) || now;
  return nextRunAt(a.schedule, anchor, tz);
}

/* --------------------------------------------------------------- what runs */

/** the account's permission asks the person before each action — a branch
 *  run has nobody to answer (Claude, Copilot and Grok Build "Ask", Codex "Supervised", Antigravity's
 *  Ask and Auto-edit: its agent asks before commands) */
export function asksForApproval(provider: Provider, perm: string): boolean {
  return (
    (provider === "claude" && perm === "default") ||
    (provider === "codex" && perm === "supervised") ||
    (provider === "copilot" && perm === "ask") ||
    (provider === "grok" && perm === "default") ||
    (provider === "antigravity" && (perm === "default" || perm === "auto_edit"))
  );
}

export type AutomationProblem =
  | "auto.err.name"
  | "auto.err.prompt"
  | "auto.err.folder"
  | "auto.err.account"
  | "auto.err.interactive"
  | "auto.err.interval"
  | "auto.err.time"
  | "auto.err.days"
  | "auto.err.cron"
  | "auto.err.noReadOnly"
  | "auto.err.asks";

/** Why this automation can't be saved / switched on (null = it can). The
 *  account must be signed in and one a person doesn't have to drive:
 *  OpenCode coding plans are for personal interactive use,
 *  every turn on them has to come from a person. */
export function automationProblem(
  a: Pick<Automation, "name" | "prompt" | "workdir" | "profile_id" | "schedule" | "mode">,
  profiles: Profile[],
  asks?: (p: Profile) => boolean
): AutomationProblem | null {
  if (!a.name.trim()) return "auto.err.name";
  if (!a.prompt.trim()) return "auto.err.prompt";
  if (!a.workdir.trim()) return "auto.err.folder";
  const p = profiles.find((x) => x.id === a.profile_id);
  if (!p || !p.account_hint) return "auto.err.account";
  if (interactiveOnly(p)) return "auto.err.interactive";
  const sp = scheduleProblem(a.schedule);
  if (sp) return `auto.err.${sp}`;
  if (a.mode === "readonly" && !READ_ONLY_PROVIDERS.includes(p.provider)) return "auto.err.noReadOnly";
  if (a.mode === "branch" && asks?.(p)) return "auto.err.asks";
  return null;
}

/** The accounts an automation can use: signed in, and not for interactive use only. */
export const automationAccounts = (profiles: Profile[]) => profiles.filter((p) => p.account_hint && !interactiveOnly(p));

export type SkipReason = "account" | "interactive" | "overlap" | "asks" | "readonly" | "daybudget" | "daycap";

export type Decision =
  /** never armed: counts from now on */
  | { kind: "arm"; automation: Automation }
  | { kind: "run"; automation: Automation; due_at: number }
  | { kind: "skip"; automation: Automation; due_at: number; reason: SkipReason }
  | { kind: "missed"; automation: Automation; due_at: number };

export interface DueContext {
  automations: Automation[];
  /** the inbox, every status */
  runs: AutomationRun[];
  profiles: Profile[];
  /** the account's permission asks before each action */
  asks?: (p: Profile) => boolean;
  /** the time zone the schedules are read in (default: this machine's) */
  tz?: string;
  /** unattended turns at once (default `MAX_CONCURRENT`) */
  cap?: number;
  /** the daily cap for all unattended work is reached today (and not lifted) */
  paused?: boolean;
  /** tokens an automation's runs have used today (lib/budgets.ts taskUsedToday) */
  dayUsed?: (automationId: string) => number;
}

/**
 * What the scheduler does at `now`, oldest slot first. For every enabled
 * automation whose schedule has come due since it last fired:
 *  - more than 12 hours late (Renviel was closed, the machine slept) → `missed`;
 *  - else the same automation still has a run going → `skip` (a person's "Run
 *    now" counts as that run);
 *  - the account is gone / signed out, or one a person must drive, or the
 *    mode can't work on it → `skip` with the reason;
 *  - the day's cap for all unattended work is used up (`daycap`), or this
 *    task's own day cap is (`daybudget`) → `skip`: the slot is spent, not kept;
 *  - else `run` — unless the cap of concurrent turns is used up: then nothing
 *    is decided and it stays due for the next tick.
 * Slots that passed together are one run (the latest). A disabled automation
 * is never touched, so it keeps no backlog; one that was never armed is armed
 * now. Nothing here changes anything: the caller records each decision.
 */
export function dueAutomations(ctx: DueContext, now: number): Decision[] {
  const out: Decision[] = [];
  let free = (ctx.cap ?? MAX_CONCURRENT) - ctx.runs.filter((r) => r.status === "running").length;
  const due: { a: Automation; at: number }[] = [];
  for (const a of ctx.automations) {
    if (!a.enabled) continue;
    const anchor = anchorOf(a, ctx.runs);
    if (!anchor) {
      out.push({ kind: "arm", automation: a });
      continue;
    }
    const at = lastDue(a.schedule, anchor, now, ctx.tz);
    if (at != null) due.push({ a, at });
  }
  due.sort((x, y) => x.at - y.at);
  for (const { a, at } of due) {
    if (now - at > LATE_LIMIT_MS) {
      out.push({ kind: "missed", automation: a, due_at: at });
      continue;
    }
    const p = ctx.profiles.find((x) => x.id === a.profile_id);
    const skip = (reason: SkipReason) => out.push({ kind: "skip", automation: a, due_at: at, reason });
    if (ctx.runs.some((r) => r.source === "automation" && r.source_id === a.id && r.status === "running")) skip("overlap");
    else if (!p || !p.account_hint) skip("account");
    else if (interactiveOnly(p)) skip("interactive");
    else if (a.mode === "readonly" && !READ_ONLY_PROVIDERS.includes(p.provider)) skip("readonly");
    else if (a.mode === "branch" && ctx.asks?.(p)) skip("asks");
    else if (ctx.paused) skip("daycap");
    else if (overCap(ctx.dayUsed?.(a.id) ?? 0, a.day_token_cap)) skip("daybudget");
    else if (free > 0) {
      free--;
      out.push({ kind: "run", automation: a, due_at: at });
    }
  }
  return out;
}

/* ----------------------------------------------------------- run results */

/** statuses that need the person's eye (everything but a run still going) */
export const isDone = (r: Pick<AutomationRun, "status">) => r.status !== "running";

export const unreadCount = (runs: AutomationRun[]) => runs.filter((r) => isDone(r) && !r.read).length;

/** The newest `max` rows (running ones always stay), newest first. */
export function trimRuns(runs: AutomationRun[], max = MAX_RUNS): AutomationRun[] {
  const sorted = [...runs].sort((a, b) => b.created_at - a.created_at);
  let kept = 0;
  return sorted.filter((r) => r.status === "running" || kept++ < max);
}

type OutcomeMsg = Pick<ChatMsg, "role" | "kind" | "text"> & { turn?: ChatMsg["turn"] };

export interface RunOutcome {
  status: "finished" | "failed" | "limit" | "stopped";
  /** the agent's last reply */
  reply: string;
  /** the error / usage-limit text */
  error: string;
  /** files the turn changed */
  files: number;
}

/**
 * How a run's turn ended, read from its session after `done`: the messages
 * between the run's request (the first user message) and the next one. A
 * usage limit or an error is a result of its own; a reply makes it finished;
 * nothing at all (Stop, the CLI went away) is "stopped". `timedOut` marks the
 * wall-clock cap having stopped it.
 */
export function runOutcome(messages: OutcomeMsg[], timedOut = false): RunOutcome {
  const start = messages.findIndex((m) => m.role === "user");
  let end = messages.findIndex((m, i) => i > start && m.role === "user");
  if (end < 0) end = messages.length;
  const seg = start < 0 ? [] : messages.slice(start + 1, end);
  const limit = seg.find((m) => m.role === "system" && m.kind === "usagelimit");
  const error = seg.find((m) => m.role === "system" && m.kind === "error");
  const reply = [...seg].reverse().find((m) => m.role === "agent" && m.kind !== "second" && m.text.trim());
  const turn = [...seg].reverse().find((m) => m.turn)?.turn;
  const files = turn ? (turn.files_total || turn.files?.length || 0) : 0;
  const base = { reply: reply?.text ?? "", files };
  if (limit) return { ...base, status: "limit", error: limit.text };
  if (error) return { ...base, status: "failed", error: error.text };
  if (reply) return { ...base, status: "finished", error: "" };
  return { ...base, status: "stopped", error: timedOut ? "timeout" : "" };
}

/** The reply's first lines as a plain note: markdown marks and code fences
 *  dropped, a few lines, a few hundred characters. */
export function summaryOf(text: string, maxChars = 360, maxLines = 4): string {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .filter((l) => !/^\s*(```|~~~)/.test(l))
    .map((l) =>
      l
        .replace(/^\s{0,3}(#{1,6}\s+|>\s?)/, "")
        .replace(/(\*\*|__|`)/g, "")
        .trim()
    )
    .filter(Boolean);
  const s = lines.slice(0, maxLines).join("\n");
  return s.length > maxChars ? `${s.slice(0, maxChars).trimEnd()}…` : s;
}

/** the reasons a run didn't run or didn't finish, as the codes the runner
 *  records; anything else in `reason` is an error text shown as it is */
export const REASONS = [
  "account",
  "interactive",
  "overlap",
  "asks",
  "readonly",
  "late",
  "timeout",
  "stopped",
  "interrupted",
  "giveup",
  "send",
  "busy",
  // the issue queue's (lib/issue-queue.ts SKIP_REASONS)
  "closed",
  "gone",
  "needs-tick",
  "unconfirmed",
  "changed",
  "branch-exists",
  // the backend's own "workdir does not exist" (main.rs, worktrees.rs, issue_queue.rs)
  "workdir",
  // token budgets (lib/budgets.ts): the run's cap, the task's day cap, the daily cap for all unattended work
  "tokens",
  "daybudget",
  "daycap",
] as const;

/** backend sentences that reach a run's reason as they are, by reason
 *  (they showed in English in a Turkish window) */
const RAW_REASONS: Record<string, (typeof REASONS)[number]> = {
  "workdir does not exist": "workdir",
  "workdir:missing": "workdir",
};

export function reasonKey(reason: string | null | undefined): I18nKey | null {
  const r = RAW_REASONS[(reason ?? "").trim()] ?? reason ?? "";
  return (REASONS as readonly string[]).includes(r) ? (`auto.reason.${r}` as I18nKey) : null;
}

/** the colour of a run's dot (AgentCard.tsx StatusBadge) */
export const RUN_TONE: Record<RunStatus, "amber" | "red" | "green" | "neutral"> = {
  running: "neutral",
  finished: "green",
  failed: "red",
  limit: "amber",
  stopped: "neutral",
  skipped: "neutral",
  missed: "amber",
};

/** the status as a word */
export const statusKey = (s: RunStatus): I18nKey => `auto.status.${s}` as I18nKey;

/** one line saying how a run ended, for a notification and a row: the status,
 *  then the changed files or the reason */
export function resultLine(r: AutomationRun, t: Tr): string {
  const head = t(statusKey(r.status));
  if (r.status === "finished") {
    const n = r.files ?? 0;
    return n > 0 ? `${head} · ${t(n === 1 ? "auto.files.one" : "auto.files.many", { n })}` : head;
  }
  const rk = reasonKey(r.reason);
  const why = rk ? t(rk) : turnErrorText(r.reason ?? "", t).split("\n")[0].slice(0, 140);
  return why ? `${head} · ${why}` : head;
}

/* ------------------------------------------------------------ run naming */

const TR_ASCII: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" };

/** a branch-safe stem of `s` (lowercase ASCII letters, digits, dashes) */
export function slugOf(s: string, max = 19): string {
  const out = s
    .toLowerCase()
    .replace(/[çğıöşü]/g, (c) => TR_ASCII[c])
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
  return out || "run";
}

/** the stem of the git branch a "branch" run works on: `auto-<name>-<MMDD-HHMM>`
 *  (the backend makes it `renviel/<…>`, at most 40 characters) */
export function automationBranch(name: string, at: number): string {
  return `auto-${slugOf(name)}-${worktreeStamp(new Date(at))}`;
}

/** "Automation · Morning check · Oct 3, 09:00" — the run's session title */
export function automationTitle(name: string, at: number, lang: string, prefix = "Automation"): string {
  const d = new Date(at);
  let when: string;
  try {
    when = `${d.toLocaleDateString(lang, { month: "short", day: "numeric" })}, ${d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
  } catch {
    when = d.toISOString().slice(0, 16).replace("T", " ");
  }
  const n = name.replace(/\s+/g, " ").trim();
  return `${prefix} · ${n.length > 40 ? `${n.slice(0, 39).trimEnd()}…` : n} · ${when}`;
}

/** The run an automation turns into when it is due (or a person asks). */
export function specFor(a: Automation, trigger: RunTrigger, at: number, dueAt: number): RunSpec {
  return {
    source: "automation",
    source_id: a.id,
    name: a.name,
    prompt: a.prompt,
    profile_id: a.profile_id,
    workdir: a.workdir,
    mode: a.mode,
    branch: a.mode === "branch" ? automationBranch(a.name, at) : undefined,
    ...(a.token_cap ? { token_cap: a.token_cap } : {}),
    trigger,
    due_at: dueAt,
  };
}

/* ---------------------------------------------------------- how it reads */

const upper = (s: string, lang: string) => (s ? s.charAt(0).toLocaleUpperCase(lang) + s.slice(1) : s);

/** A moment in the person's words: "Today 09:00", "Tomorrow 09:00", "Wed
 *  09:00" within a week, else "Oct 8, 09:00" — in the UI language, 24-hour. */
export function fmtWhen(at: number, lang: string, now: number): string {
  const d = new Date(at);
  try {
    const time = d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((midnight(d) - midnight(new Date(now))) / DAY);
    if (Math.abs(days) <= 1) return `${upper(new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(days, "day"), lang)} ${time}`;
    if (Math.abs(days) < 7) return `${d.toLocaleDateString(lang, { weekday: "short" })} ${time}`;
    return `${d.toLocaleDateString(lang, { month: "short", day: "numeric" })}, ${time}`;
  } catch {
    return d.toISOString();
  }
}

/** "3 min. ago" / "now" — short, in the UI language */
export function fmtAgo(at: number, now: number, lang: string): string {
  const s = Math.round((now - at) / 1000);
  try {
    const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "short" });
    if (s < 45) return rtf.format(0, "second");
    if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
    if (s < 86_400) return rtf.format(-Math.round(s / 3600), "hour");
    return rtf.format(-Math.round(s / 86_400), "day");
  } catch {
    return new Date(at).toISOString();
  }
}

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** "Every day at 09:00", "Weekdays at 09:00", "Every Mon, Wed at 09:00", "Every 2 hours" */
export function describeSchedule(s: Schedule, t: Tr, lang: string): string {
  if (s.kind === "every") {
    if (s.minutes % 60 === 0) {
      const h = s.minutes / 60;
      return h === 1 ? t("auto.sched.everyHour") : t("auto.sched.everyHours", { n: h });
    }
    return t("auto.sched.everyMinutes", { n: s.minutes });
  }
  if (s.kind === "cron") return t("auto.sched.cron", { expr: s.expr.trim() });
  const time = parseTime(s.time);
  const clock = time ? fmtClock(time.h, time.m) : s.time;
  if (s.kind === "daily") return t("auto.sched.daily", { time: clock });
  if (s.kind === "weekdays") return t("auto.sched.weekdays", { time: clock });
  const names = WEEK_ORDER.filter((d) => s.days.includes(d)).map((d) => weekdayName(d, lang));
  return t("auto.sched.weekly", { days: names.join(", "), time: clock });
}

/** a weekday's short name (0 = Sunday), in the UI language */
export function weekdayName(day: number, lang: string): string {
  // 2026-10-04 is a Sunday
  try {
    return new Date(Date.UTC(2026, 9, 4 + day)).toLocaleDateString(lang, { weekday: "short", timeZone: "UTC" });
  } catch {
    return String(day);
  }
}

/** the weekdays in the order a week reads (Monday first), for the editor's picker */
export const WEEK_DAYS = WEEK_ORDER;

/** A new automation's starting point: every weekday morning, read-only. */
export function blankAutomation(id: string, profileId: string, workdir: string): Automation {
  return {
    id,
    name: "",
    prompt: "",
    profile_id: profileId,
    workdir,
    schedule: { kind: "weekdays", time: "09:00" },
    mode: "readonly",
    enabled: true,
  };
}

/** A settings.json `automations` entry as the app expects it, or null. */
export function normalizeAutomation(raw: unknown): Automation | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Partial<Automation>;
  if (typeof a.id !== "string" || typeof a.name !== "string" || typeof a.prompt !== "string") return null;
  if (typeof a.profile_id !== "string" || typeof a.workdir !== "string") return null;
  if (a.mode !== "readonly" && a.mode !== "branch") return null;
  if (!a.schedule || scheduleProblem(a.schedule as Schedule)) return null;
  return {
    id: a.id,
    name: a.name,
    prompt: a.prompt,
    profile_id: a.profile_id,
    workdir: a.workdir,
    schedule: a.schedule as Schedule,
    mode: a.mode,
    enabled: a.enabled !== false,
    last_run_at: typeof a.last_run_at === "number" ? a.last_run_at : null,
    armed_at: typeof a.armed_at === "number" ? a.armed_at : null,
    // (no cap = no key: an old entry reads as it always did)
    ...(normalizeCap(a.token_cap) != null ? { token_cap: normalizeCap(a.token_cap) } : {}),
    ...(normalizeCap(a.day_token_cap) != null ? { day_token_cap: normalizeCap(a.day_token_cap) } : {}),
  };
}
