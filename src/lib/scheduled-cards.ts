import {
  RUN_BUDGET_MS,
  blankAutomation,
  isDone,
  type Automation,
  type AutomationMode,
  type AutomationRun,
  type RunStatus,
  type Schedule,
} from "./automations";
import type { I18nKey } from "../i18n";

// What the Scheduled tasks page's cards show (ScheduledPage.tsx, owner's
// approved draft, 2026-11-27; a neutral mark per task since
// 2026-12-02, no character): the
// last seven runs as bars, a small ring counting down to the next run, and a
// running task's progress as the time so far against how long it usually
// takes. Pure, so the page and its tests share it.

/** one bar of a task's last runs */
export type BarTone = "ok" | "bad" | "warn" | "skip" | "none";

export const barTone = (s: RunStatus): BarTone =>
  s === "finished" ? "ok" : s === "failed" ? "bad" : s === "limit" || s === "missed" ? "warn" : s === "running" ? "none" : "skip";

/** the last `n` finished-one-way-or-another runs of a task, oldest first, with
 *  empty slots in front so the newest is always the rightmost bar */
export function lastRuns(automationId: string, runs: readonly AutomationRun[], n = 7): BarTone[] {
  const mine = runs
    .filter((r) => r.source === "automation" && r.source_id === automationId && isDone(r))
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, n)
    .reverse()
    .map((r) => barTone(r.status));
  return [...Array<BarTone>(n - mine.length).fill("none"), ...mine];
}

/** how far the wait for the next run has come, 0…1: from the last time its
 *  schedule fired (or it was switched on) to the next slot */
export function waitFraction(a: Pick<Automation, "last_run_at" | "armed_at">, next: number | null, now: number): number {
  if (next == null) return 0;
  const from = Math.max(a.last_run_at ?? 0, a.armed_at ?? 0);
  if (!from || from >= next) return 0;
  return Math.min(1, Math.max(0, (now - from) / (next - from)));
}

/** how long a task's finished runs took, the middle one; null with none */
export function usualDuration(sourceId: string, runs: readonly AutomationRun[]): number | null {
  const d = runs
    .filter((r) => r.source_id === sourceId && r.status === "finished" && r.started_at && r.ended_at && r.ended_at > r.started_at)
    .map((r) => (r.ended_at as number) - (r.started_at as number))
    .sort((a, b) => a - b);
  if (!d.length) return null;
  const mid = Math.floor(d.length / 2);
  return d.length % 2 ? d[mid] : Math.round((d[mid - 1] + d[mid]) / 2);
}

/** A running task's bar. A CLI reports no percentage, so it is the time so far
 *  against the usual run (or the run's time limit when there is no past run),
 *  held under 95% until the turn really ends. */
export function runProgress(run: Pick<AutomationRun, "started_at" | "created_at">, usual: number | null, now: number): { elapsed: number; of: number; usual: boolean; pct: number } {
  const elapsed = Math.max(0, now - (run.started_at ?? run.created_at));
  const of = usual ?? RUN_BUDGET_MS;
  return { elapsed, of, usual: usual != null, pct: Math.min(95, Math.round((elapsed / of) * 100)) };
}

/** "1 min 53 s" / "1 dk 53 sn" */
export function fmtDuration(ms: number, lang: string): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const tr = lang.startsWith("tr");
  if (m === 0) return tr ? `${s} sn` : `${s} s`;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return tr ? `${h} sa ${m % 60} dk` : `${h} h ${m % 60} min`;
  }
  return tr ? `${m} dk ${String(s % 60).padStart(2, "0")} sn` : `${m} min ${String(s % 60).padStart(2, "0")} s`;
}

/** "in 3 days", "3 gün sonra" */
export function fmtIn(at: number, now: number, lang: string): string {
  const d = at - now;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  const min = Math.round(d / 60_000);
  if (Math.abs(min) < 60) return rtf.format(Math.max(1, min), "minute");
  const h = Math.round(d / 3_600_000);
  if (Math.abs(h) < 24) return rtf.format(h, "hour");
  return rtf.format(Math.round(d / 86_400_000), "day");
}

/** the tasks by folder, the project's name first: one heading each */
export function byFolder(list: readonly Automation[]): { folder: string; name: string; tasks: Automation[] }[] {
  const m = new Map<string, Automation[]>();
  for (const a of list) {
    const k = a.workdir.trim();
    m.set(k, [...(m.get(k) ?? []), a]);
  }
  return [...m.entries()]
    .map(([folder, tasks]) => ({ folder, name: folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || folder, tasks }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------ templates */

/** a ready-made task: its words are `auto.tpl.<id>.name|desc|prompt` */
export interface TaskTemplate {
  id: "morning" | "prs" | "deps" | "flaky" | "ci" | "fixtests";
  schedule: Schedule;
  mode: AutomationMode;
}

export const TEMPLATES: readonly TaskTemplate[] = [
  { id: "morning", schedule: { kind: "weekdays", time: "08:30" }, mode: "readonly" },
  { id: "prs", schedule: { kind: "weekdays", time: "09:30" }, mode: "readonly" },
  { id: "deps", schedule: { kind: "weekly", days: [1], time: "09:15" }, mode: "readonly" },
  { id: "flaky", schedule: { kind: "weekly", days: [1], time: "09:50" }, mode: "readonly" },
  { id: "ci", schedule: { kind: "daily", time: "07:45" }, mode: "readonly" },
  { id: "fixtests", schedule: { kind: "daily", time: "02:00" }, mode: "branch" },
];

export const tplKey = (t: TaskTemplate, part: "name" | "desc" | "prompt") => `auto.tpl.${t.id}.${part}` as I18nKey;

/** the editor's form, filled from a template: the person still picks the
 *  folder and the account and saves it themselves */
export function fromTemplate(tpl: TaskTemplate, id: string, profileId: string, workdir: string, tr: (k: I18nKey) => string): Automation {
  return {
    ...blankAutomation(id, profileId, workdir),
    name: tr(tplKey(tpl, "name")),
    prompt: tr(tplKey(tpl, "prompt")),
    schedule: structuredClone(tpl.schedule),
    mode: tpl.mode,
  };
}
