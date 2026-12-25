// Settings → Usage: the year at a glance, one square a day (a calendar
// heatmap). Pure: the page draws what these return.
//
// Days are local calendar days and events are dated per message, exactly as
// in the Activity chart (lib/usage-stats.ts), so the two never disagree.
import type { Session } from "../api";
import { Attribute, dayStart, sessionEvents } from "./usage-stats";

export interface DayActivity {
  /** user messages sent that day */
  msgs: number;
  tokens: number;
  /** USD at API list prices (priced turns only) */
  cost: number;
  /** sessions with activity that day */
  sessions: number;
}

/** What happened on each local day from `from` (epoch ms) on, keyed by the
 *  day's local midnight. `keep` narrows to some breakdown keys (the provider
 *  filter); days with nothing kept are absent. */
export function dailyActivity(
  sessions: Session[],
  from: number,
  attribute: Attribute,
  keep?: (key: string) => boolean
): Map<number, DayActivity> {
  const out = new Map<number, DayActivity>();
  for (const s of sessions) {
    const seen = new Set<number>();
    for (const e of sessionEvents(s)) {
      if (e.ts < from) continue;
      if (keep && !keep(attribute(s, e))) continue;
      const day = dayStart(e.ts);
      let d = out.get(day);
      if (!d) out.set(day, (d = { msgs: 0, tokens: 0, cost: 0, sessions: 0 }));
      if (e.user) d.msgs++;
      d.tokens += e.tokens;
      d.cost += e.cost ?? 0;
      if (!seen.has(day)) {
        seen.add(day);
        d.sessions++;
      }
    }
  }
  return out;
}

/** `weeks` columns of seven local days each (top = `weekStart`, 0 = Sunday,
 *  1 = Monday), the last column holding today. Days after today are null. */
export function heatmapWeeks(now: number, weeks: number, weekStart: 0 | 1): (number | null)[][] {
  const today = dayStart(now);
  const back = (new Date(today).getDay() - weekStart + 7) % 7;
  const first = dayStart(today, -back - (weeks - 1) * 7);
  return Array.from({ length: weeks }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const day = dayStart(first, w * 7 + d);
      return day > today ? null : day;
    })
  );
}

/** Four shade levels above "nothing": thresholds at the quartiles of the
 *  days that had something, so one huge day doesn't wash every other day out
 *  (token counts are heavy-tailed). */
export function levelThresholds(values: number[]): [number, number, number] {
  const xs = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (!xs.length) return [Infinity, Infinity, Infinity];
  const q = (p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))];
  return [q(0.25), q(0.5), q(0.75)];
}

/** 0 = nothing, 1–4 = darker and darker */
export function levelOf(v: number, [a, b, c]: [number, number, number]): 0 | 1 | 2 | 3 | 4 {
  if (v <= 0) return 0;
  if (v > c) return 4;
  if (v > b) return 3;
  if (v > a) return 2;
  return 1;
}

/** Runs of consecutive active days: the longest one, and the one reaching
 *  today (or yesterday — today isn't over yet, so a run isn't broken by it). */
export function streaks(active: Set<number>, now: number): { current: number; longest: number } {
  let longest = 0;
  for (const day of active) {
    if (active.has(dayStart(day, -1))) continue; // not the start of a run
    let n = 1;
    while (active.has(dayStart(day, n))) n++;
    longest = Math.max(longest, n);
  }
  let end = dayStart(now);
  if (!active.has(end)) end = dayStart(now, -1);
  let current = 0;
  while (active.has(dayStart(end, -current))) current++;
  return { current, longest };
}
