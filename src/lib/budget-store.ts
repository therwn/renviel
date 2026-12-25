import { useSyncExternalStore } from "react";
import {
  addUsage,
  dayState,
  localDay,
  NO_PREFS,
  normalizeCap,
  normalizeLedger,
  normalizePrefs,
  noticedOn,
  withNoticed,
  type BudgetPrefs,
  type Ledger,
  type UsageEntry,
} from "./budgets";

// Where the budgets live (2026-12-09): the caps the person set outside a
// scheduled task's own record (the daily cap for all unattended work, "lifted
// for today", each workflow's cap; a workflow's record is the backend's and
// has no room for it), what was already said today, and the per-day tally of
// what unattended runs used, all in this computer's localStorage (Settings →
// Data's export, import and reset carry the caps: lib/budgets.ts budgetsFile), read fresh on every use (the
// Settings page and the main window share them; another window's write arrives
// as a `storage` event). Plus, in memory, the tokens of runs still going
// (`setLive`): the daily cap counts them before they are in the tally.
//
// A scheduled task's own caps are on the task (settings.json, automations.rs).

export const PREFS_KEY = "renviel-budgets";
export const LEDGER_KEY = "renviel-unattended-usage";

const subs = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  subs.forEach((f) => f());
};

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === PREFS_KEY || e.key === LEDGER_KEY) emit();
  });
}

function read(key: string): unknown {
  try {
    const s = localStorage.getItem(key);
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

function write(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // blocked storage: the caps work for this window's life
  }
  emit();
}

export const readPrefs = (): BudgetPrefs => normalizePrefs(read(PREFS_KEY) ?? NO_PREFS);
export const readLedger = (): Ledger => normalizeLedger(read(LEDGER_KEY));

export function setDailyCap(cap: number | null) {
  write(PREFS_KEY, { ...readPrefs(), dailyCap: normalizeCap(cap) });
}

/** the person lifts the daily cap until tomorrow */
export function liftForToday(now: number) {
  write(PREFS_KEY, { ...readPrefs(), liftedDay: localDay(now) });
}

export function setWorkflowCap(id: string, cap: number | null) {
  const p = readPrefs();
  const workflows = { ...p.workflows };
  const n = normalizeCap(cap);
  if (n == null) delete workflows[id];
  else workflows[id] = n;
  write(PREFS_KEY, { ...p, workflows });
}

export const workflowCap = (id: string): number | null => readPrefs().workflows[id] ?? null;

/** the caps as a whole (Settings → Data's import and reset) */
export function writePrefs(p: BudgetPrefs) {
  write(PREFS_KEY, p);
}

/** whether `key` was said today already (the daily budget's notice, a task's skipped slot) */
export const told = (key: string, day: string) => noticedOn(readPrefs(), key, day);

/** `key` is said for `day`: it won't be again that day, whatever happens to the inbox */
export function tell(key: string, day: string) {
  write(PREFS_KEY, withNoticed(readPrefs(), key, day));
}

/** a run (or a step of one) ended: its tokens join the day's tally */
export function recordUsage(e: UsageEntry, now: number = Date.now()) {
  write(LEDGER_KEY, addUsage(readLedger(), e, now));
}

/* ------------------------------------------------- tokens of runs going */

const live = new Map<string, number>();

/** a run still going has used this much so far (key: whatever the runner calls it) */
export function setLive(key: string, tokens: number) {
  const n = Math.max(0, Math.round(tokens || 0));
  if (live.get(key) === n) return;
  live.set(key, n);
  emit();
}

export function clearLive(key: string) {
  if (live.delete(key)) emit();
}

export const liveTotal = () => [...live.values()].reduce((a, b) => a + b, 0);

/** re-renders whenever a cap, the tally or a running run's count changes */
export function useBudgetsVersion(): number {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    () => version,
  );
}

/** the budgets as the runners take them (lib/automation-runner.ts RunnerBudget) */
export const storeBudget = {
  prefs: readPrefs,
  ledger: readLedger,
  record: (e: UsageEntry) => recordUsage(e),
  told,
  tell,
  setLive,
  clearLive,
  live: liveTotal,
};

/** today's budget for all unattended work is used up and not lifted */
export const pausedToday = (now: number = Date.now()) => dayState(readPrefs(), readLedger(), liveTotal(), now).paused;

export function subscribeBudgets(cb: () => void) {
  subs.add(cb);
  return () => void subs.delete(cb);
}
