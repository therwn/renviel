import type { ChatMsg } from "../api";
import type { AutomationRun } from "./automations";
import { compactTokens, turnTokens } from "./goal-loop";
import { turnCost } from "./pricing";

// Token budgets for unattended work, pure side (2026-12-09). Scheduled tasks
// cap a run's tokens and a day's; a workflow caps one run's; one daily cap
// covers everything Renviel starts unattended (scheduled tasks, the issue
// queue, a workflow's steps after the first; the goal loop keeps its own
// budget, its turns count here too). Nothing is capped unless the person sets
// a number. The tokens are the turn records' own (`TurnMeta` in + out, the
// reply-length guess where a CLI reported none: `turnTokens`, what the goal
// loop counts) and, while a turn runs, the running-turns read; each run adds
// what it used to a small per-day tally (`Ledger`) that the caps and Settings
// → Usage read. The tally is this file's arithmetic; lib/budget-store.ts keeps
// it on disk (localStorage) and the runners feed it.

/** the smallest cap a field takes (below it nothing useful runs) */
export const MIN_CAP = 1_000;
export const MAX_CAP = 1_000_000_000;
/** days of tally kept: Settings → Usage shows the last 30 */
export const KEEP_DAYS = 35;
/** the windows Settings → Usage offers */
export const USAGE_WINDOWS = [7, 30] as const;

export type UsageKind = "automation" | "workflow" | "queue" | "goal";

/** what one source used on one local day */
export interface UsageRow {
  /** local day, "YYYY-MM-DD" */
  day: string;
  kind: UsageKind;
  /** the automation's / workflow's id ("queue" / "goal" for those) */
  id: string;
  /** its name when it last ran (a deleted task keeps its line) */
  name: string;
  tokens: number;
  /** USD at the app's prices (lib/pricing.ts), 0 = nothing priced */
  cost: number;
  runs: number;
}

export type Ledger = UsageRow[];

/** one run's (or one workflow step's) use, as the runners report it */
export interface UsageEntry {
  kind: UsageKind;
  id: string;
  name: string;
  /** epoch ms: the day it counts for */
  at: number;
  tokens: number;
  cost: number | null;
  /** a new run (false: another step of a run already counted) */
  run?: boolean;
}

export interface BudgetPrefs {
  /** tokens all unattended work may use per local day; null = no cap */
  dailyCap: number | null;
  /** the day the person lifted the cap for ("YYYY-MM-DD") */
  liftedDay: string | null;
  /** a workflow run's cap, by workflow id */
  workflows: Record<string, number>;
  /** what was already said and on which day ("YYYY-MM-DD"), by what it was:
   *  "daycap" = the daily budget's notice, "daycap:<task id>" / "daybudget:<task
   *  id>" = a task's skipped slot. Kept here, not read from the inbox: Clear and
   *  the inbox's trim must not make it said again. Only today's entries stay. */
  noticed: Record<string, string>;
}

export const NO_PREFS: BudgetPrefs = { dailyCap: null, liftedDay: null, workflows: {}, noticed: {} };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `key` was said on `day` already */
export const noticedOn = (prefs: BudgetPrefs, key: string, day: string) => prefs.noticed[key] === day;

/** the prefs with `key` said on `day` (entries of other days dropped) */
export function withNoticed(prefs: BudgetPrefs, key: string, day: string): BudgetPrefs {
  const noticed: Record<string, string> = {};
  for (const [k, v] of Object.entries(prefs.noticed)) if (v === day) noticed[k] = v;
  noticed[key] = day;
  return { ...prefs, noticed };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** the local day of an instant, "YYYY-MM-DD" (sorts like the dates it names) */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** the local day `n` calendar days from the day of `ms` (setDate: a DST day stays one day) */
export function dayFrom(ms: number, n: number): string {
  const d = new Date(ms);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return localDay(d.getTime());
}

/** local midnight after `ms`: when a paused day ends */
export function nextMidnight(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** a cap as stored: a whole number in range, else none (0, blank, junk = off) */
export function normalizeCap(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(MAX_CAP, Math.max(MIN_CAP, Math.round(n)));
}

/**
 * What the person typed in a cap field: "" = no cap, "200k", "1.5M", "1,5M",
 * "250000", "250,000" or "250.000" (thousands either way). `ok: false` for
 * anything else, and for a number under `MIN_CAP` (it would stop every run at
 * once).
 */
export function parseCap(text: string): { ok: true; value: number | null } | { ok: false } {
  const s = text.trim().toLowerCase().replace(/[\s_]/g, "");
  if (!s) return { ok: true, value: null };
  let n: number;
  const unit = /^(\d+(?:[.,]\d+)?)([km])$/.exec(s);
  if (unit) n = Number(unit[1].replace(",", ".")) * (unit[2] === "k" ? 1_000 : 1_000_000);
  else if (/^\d{1,3}([.,]\d{3})+$/.test(s)) n = Number(s.replace(/[.,]/g, ""));
  else if (/^\d+$/.test(s)) n = Number(s);
  else return { ok: false };
  if (!Number.isFinite(n) || n < MIN_CAP || n > MAX_CAP) return { ok: false };
  return { ok: true, value: Math.round(n) };
}

/** a cap in a field and a line: "200k", "1.5M" */
export const fmtCap = (n: number) => compactTokens(n);

/** reached: a count at or past its cap (the goal loop's `>=`); no cap is never reached */
export const overCap = (tokens: number, cap: number | null | undefined) => cap != null && cap > 0 && tokens >= cap;

type UsageMsg = Pick<ChatMsg, "ts" | "turn"> & Partial<Pick<ChatMsg, "role" | "kind">>;

/**
 * The tokens and the cost of the turns in a transcript from `sinceSec` (epoch
 * seconds) on: every turn record (a second opinion's included: a review step
 * is one). `cost` is null when no turn had a price.
 */
export function usageOf(messages: UsageMsg[], sinceSec = 0): { tokens: number; cost: number | null } {
  let tokens = 0;
  let cost: number | null = null;
  for (const m of messages) {
    if (!m.turn || m.ts < sinceSec) continue;
    tokens += turnTokens(m.turn);
    const c = turnCost(m.turn, m.ts * 1000);
    if (c != null) cost = (cost ?? 0) + c;
  }
  return { tokens, cost };
}

/**
 * What one workflow step used. A run step: the turn records after its own
 * request (the newest user message sent at `sinceSec` or later, 2 s of slack
 * like `turnOutcome`), never the step before's, which may have ended in the
 * same seconds. A review step: the newest second opinion since `sinceSec`.
 */
export function stepUsage(messages: UsageMsg[], sinceSec: number, mode: "run" | "review"): { tokens: number; cost: number | null } {
  if (mode === "review") {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.ts < sinceSec - 2) break;
      if (m.role === "agent" && m.kind === "second" && m.turn) return usageOf([m]);
    }
    return { tokens: 0, cost: null };
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") return m.ts >= sinceSec - 2 ? usageOf(messages.slice(i + 1).filter((x) => x.kind !== "second")) : { tokens: 0, cost: null };
  }
  return { tokens: 0, cost: null };
}

/** The tally with one more entry (merged into its day's row), days older than
 *  `KEEP_DAYS` dropped. A new array; the old one is left as it was. */
export function addUsage(ledger: Ledger, e: UsageEntry, now: number): Ledger {
  const day = localDay(e.at);
  const oldest = dayFrom(now, -KEEP_DAYS);
  const tokens = Math.max(0, Math.round(e.tokens || 0));
  const cost = e.cost != null && e.cost > 0 ? e.cost : 0;
  const runs = e.run === false ? 0 : 1;
  let found = false;
  const out = ledger
    .filter((r) => r.day >= oldest)
    .map((r) => {
      if (r.day !== day || r.kind !== e.kind || r.id !== e.id) return r;
      found = true;
      return { ...r, name: e.name || r.name, tokens: r.tokens + tokens, cost: r.cost + cost, runs: r.runs + runs };
    });
  if (!found && day >= oldest) out.push({ day, kind: e.kind, id: e.id, name: e.name, tokens, cost, runs });
  return out;
}

/** the tokens counted for a day, all sources or the ones `match` keeps */
export function usedOn(ledger: Ledger, day: string, match?: (r: UsageRow) => boolean): number {
  let n = 0;
  for (const r of ledger) if (r.day === day && (!match || match(r))) n += r.tokens;
  return n;
}

/** what a scheduled task used today */
export const taskUsedToday = (ledger: Ledger, automationId: string, now: number) =>
  usedOn(ledger, localDay(now), (r) => r.kind === "automation" && r.id === automationId);

export interface DayState {
  cap: number | null;
  /** today's tally plus the turns still running */
  used: number;
  reached: boolean;
  /** the person lifted it for today */
  lifted: boolean;
  /** reached and not lifted: nothing unattended starts until tomorrow */
  paused: boolean;
}

/** The daily cap for all unattended work, today. `live` = tokens of runs still going. */
export function dayState(prefs: BudgetPrefs, ledger: Ledger, live: number, now: number): DayState {
  const today = localDay(now);
  const used = usedOn(ledger, today) + Math.max(0, live);
  const cap = prefs.dailyCap;
  const reached = overCap(used, cap);
  const lifted = prefs.liftedDay === today;
  return { cap, used, reached, lifted, paused: reached && !lifted };
}

export interface UsageLine {
  kind: UsageKind;
  id: string;
  name: string;
  tokens: number;
  cost: number;
  runs: number;
}

/** Per source of one kind over the last `days` local days (today included),
 *  the most tokens first; the newest name a source ran under. */
export function usageBy(ledger: Ledger, kind: UsageKind, days: number, now: number): UsageLine[] {
  const from = dayFrom(now, -(days - 1));
  const to = localDay(now);
  const by = new Map<string, UsageLine & { last: string }>();
  for (const r of ledger) {
    if (r.kind !== kind || r.day < from || r.day > to) continue;
    const x = by.get(r.id);
    if (!x) by.set(r.id, { kind, id: r.id, name: r.name, tokens: r.tokens, cost: r.cost, runs: r.runs, last: r.day });
    else {
      x.tokens += r.tokens;
      x.cost += r.cost;
      x.runs += r.runs;
      if (r.day >= x.last) {
        x.last = r.day;
        x.name = r.name || x.name;
      }
    }
  }
  return [...by.values()]
    .map(({ last: _last, ...l }) => l)
    .sort((a, b) => b.tokens - a.tokens || b.runs - a.runs || a.name.localeCompare(b.name));
}

const KINDS: UsageKind[] = ["automation", "workflow", "queue", "goal"];

/** the tally as stored, broken rows dropped */
export function normalizeLedger(raw: unknown): Ledger {
  if (!Array.isArray(raw)) return [];
  const out: Ledger = [];
  for (const r of raw as Partial<UsageRow>[]) {
    if (!r || typeof r !== "object") continue;
    if (typeof r.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) continue;
    if (!KINDS.includes(r.kind as UsageKind) || typeof r.id !== "string" || !r.id) continue;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
    out.push({
      day: r.day,
      kind: r.kind as UsageKind,
      id: r.id,
      name: typeof r.name === "string" ? r.name.slice(0, 120) : "",
      tokens: Math.round(num(r.tokens)),
      cost: num(r.cost),
      runs: Math.round(num(r.runs)),
    });
  }
  return out;
}

/** the caps as stored */
export function normalizePrefs(raw: unknown): BudgetPrefs {
  if (!raw || typeof raw !== "object") return { ...NO_PREFS, workflows: {}, noticed: {} };
  const p = raw as Partial<BudgetPrefs>;
  const workflows: Record<string, number> = {};
  if (p.workflows && typeof p.workflows === "object") {
    for (const [id, v] of Object.entries(p.workflows)) {
      const cap = normalizeCap(v);
      if (cap != null && id) workflows[id] = cap;
    }
  }
  const noticed: Record<string, string> = {};
  if (p.noticed && typeof p.noticed === "object") {
    for (const [k, v] of Object.entries(p.noticed)) if (k && typeof v === "string" && DAY_RE.test(v)) noticed[k] = v;
  }
  return {
    dailyCap: normalizeCap(p.dailyCap),
    liftedDay: typeof p.liftedDay === "string" && DAY_RE.test(p.liftedDay) ? p.liftedDay : null,
    workflows,
    noticed,
  };
}

/* ------------------------------------------ Settings → Data: export, import, reset */

/** The budgets a settings file carries (Settings → Data): the daily budget and
 *  each workflow's. Not the counts, not "lifted for today", not what was said. */
export interface BudgetsFile {
  daily_cap: number | null;
  workflows: Record<string, number>;
}

export const budgetsFile = (p: BudgetPrefs): BudgetsFile => ({ daily_cap: p.dailyCap, workflows: { ...p.workflows } });

/** A settings file's `budgets`, read: null when it has none (an older file
 *  changes nothing). Broken values are dropped like on load. */
export function readBudgetsFile(raw: unknown): BudgetsFile | null {
  if (!raw || typeof raw !== "object") return null;
  const f = raw as Partial<BudgetsFile>;
  const p = normalizePrefs({ dailyCap: f.daily_cap, workflows: f.workflows });
  return { daily_cap: p.dailyCap, workflows: p.workflows };
}

/** the prefs after importing a file's budgets: its daily budget, its workflows' budgets over the ones here */
export const importBudgets = (cur: BudgetPrefs, f: BudgetsFile): BudgetPrefs => ({
  ...cur,
  dailyCap: f.daily_cap,
  workflows: { ...cur.workflows, ...f.workflows },
});

/** the prefs after Settings → Data → Reset: no daily budget; the workflows stay, and their budgets with them */
export const resetBudgets = (cur: BudgetPrefs): BudgetPrefs => ({ ...cur, dailyCap: null, liftedDay: null });

/* ------------------------------------------ scheduled tasks' use, from the inbox */

const NOT_SENT = new Set(["skipped", "missed"]);

/**
 * What scheduled tasks' runs used per local day, read from what is on disk:
 * each inbox row of a task's run (Results) and, when its session is still
 * there, that session's turn records between the run's start and its end (a
 * person may go on in the session afterwards: that isn't the task's). A run
 * whose session went (a branch run that changed nothing) counts what its row
 * kept. One row per task per day, like the tally's.
 */
export function taskUsageFromRuns(runs: AutomationRun[], messagesOf: (sid: string) => UsageMsg[] | undefined, now: number): Ledger {
  let out: Ledger = [];
  for (const r of runs) {
    if (r.source !== "automation" || NOT_SENT.has(r.status)) continue;
    const start = r.started_at ?? r.created_at;
    const msgs = r.session_id ? messagesOf(r.session_id) : undefined;
    let tokens = r.tokens ?? 0;
    let cost = r.cost_usd ?? null;
    if (msgs) {
      const end = (r.ended_at ?? now) / 1000 + 2;
      const use = usageOf(msgs.filter((m) => m.ts <= end), Math.floor(start / 1000) - 2);
      tokens = Math.max(tokens, use.tokens);
      cost = use.cost ?? cost;
    } else if (!r.session_id && !tokens) continue;
    out = addUsage(out, { kind: "automation", id: r.source_id, name: r.name, at: start, tokens, cost }, now);
  }
  return out;
}

/**
 * Two counts of the same runs, one: per source and day the larger of each
 * (the inbox and its sessions know runs from before the tally existed or from
 * another window; the tally keeps what Clear took from the inbox). Neither is
 * added to the other, so a run in both counts once.
 */
export function mergeUsage(a: Ledger, b: Ledger): Ledger {
  const key = (r: UsageRow) => `${r.day}\u0000${r.kind}\u0000${r.id}`;
  const by = new Map(a.map((r) => [key(r), { ...r }]));
  for (const r of b) {
    const x = by.get(key(r));
    if (!x) by.set(key(r), { ...r });
    else
      by.set(key(r), {
        ...x,
        name: x.name || r.name,
        tokens: Math.max(x.tokens, r.tokens),
        cost: Math.max(x.cost, r.cost),
        runs: Math.max(x.runs, r.runs),
      });
  }
  return [...by.values()];
}
