// The session list beside the rail: two-line rows and a
// grouping picker (by project, by status, by date). Pure: Sidebar.tsx draws.
import type { Attention, AttentionState } from "./attention";
import { lastActivity, type Activity } from "./session-row";

export type Grouping = "project" | "status" | "date";
export const GROUPINGS: readonly Grouping[] = ["project", "status", "date"];
export const GROUPING_KEY = "renviel-sidebar-grouping";

/** the person's grouping, kept per viewer; by project when none or unreadable */
export function loadGrouping(): Grouping {
  try {
    const v = localStorage.getItem(GROUPING_KEY);
    return GROUPINGS.includes(v as Grouping) ? (v as Grouping) : "project";
  } catch {
    return "project";
  }
}

export function saveGrouping(g: Grouping): void {
  try {
    localStorage.setItem(GROUPING_KEY, g);
  } catch {
    /* the choice lasts this run */
  }
}

/** By status: what waits on the person, what runs, what failed, the rest.
 *  The session board's rule (the board went 2026-11-26): the
 *  attention layer's states. */
export type StatusGroup = "needs" | "running" | "failed" | "recent";
export const STATUS_ORDER: readonly StatusGroup[] = ["needs", "running", "failed", "recent"];

export function statusGroup(state: AttentionState): StatusGroup {
  if (state === "needs-you") return "needs";
  if (state === "error") return "failed";
  if (state === "running") return "running";
  return "recent";
}

/** By date: calendar days in the viewer's time zone */
export type DateGroup = "today" | "yesterday" | "week" | "older";
export const DATE_ORDER: readonly DateGroup[] = ["today", "yesterday", "week", "older"];

export function dateGroup(at: number, now: number): DateGroup {
  const day = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return "week";
  return "older";
}

/** `list` in the groups `of` puts them in, in `order`, each newest first;
 *  empty groups left out. `atOf`: when a session counts as last active. */
export function groupBy<S extends Activity, K extends string>(
  list: readonly S[],
  of: (s: S) => K,
  order: readonly K[],
  atOf: (s: S) => number = lastActivity
): { key: K; sessions: S[] }[] {
  const out = new Map<K, S[]>();
  for (const s of list) out.set(of(s), [...(out.get(of(s)) ?? []), s]);
  return order.filter((k) => out.has(k)).map((key) => ({ key, sessions: out.get(key)!.sort((a, b) => atOf(b) - atOf(a)) }));
}

/** A group's sessions, the ones nobody touched for a week ("older" by date)
 *  apart: the list folds those into one line (owner, 2026-12-22). Never
 *  folded: what `keep` names (the open session, one that waits, runs, failed
 *  or wasn't read) and the group's newest, so a project left alone for a
 *  month still offers the session to go on with. One old session alone stays
 *  a row: the line would take the same room. The order is the list's own. */
export function foldOld<S>(list: readonly S[], atOf: (s: S) => number, now: number, keep: (s: S) => boolean): { shown: S[]; old: S[] } {
  let newest: S | null = null;
  for (const s of list) if (!newest || atOf(s) > atOf(newest)) newest = s;
  const isOld = (s: S) => s !== newest && !keep(s) && dateGroup(atOf(s), now) === "older";
  const old = list.filter(isOld);
  return old.length < 2 ? { shown: [...list], old: [] } : { shown: list.filter((s) => !isOld(s)), old };
}

/** A row's second line, the first that applies: what waits on the person
 *  (orange) or failed (red) in the attention layer's words, the step a turn
 *  is on, else the branch and the account. */
export interface SecondLine {
  tone: "warn" | "bad" | "muted";
  text: string;
  branch: string | null;
}

/** the row's second line: what waits or failed, the running step, else the
 *  branch and the start of the last reply (owner, 2026-11-27: it was the
 *  account, shown already by the provider mark and the group) */
export function secondLine(a: Attention, label: (a: Attention) => string, step: string | null, branch: string | null, reply: string): SecondLine {
  const b = branch ? branch.replace(/^renviel\//, "") : null;
  if (a.state === "needs-you") return { tone: "warn", text: label(a), branch: null };
  if (a.state === "error") return { tone: "bad", text: label(a), branch: null };
  if (a.state === "running") return { tone: "muted", text: step || label(a), branch: null };
  return { tone: "muted", text: reply, branch: b };
}

/** The list's view (owner, 2026-11-30, approved draft): "plain" = one line
 *  a session, a
 *  second only while it waits, failed or runs; "detail" = the chat's
 *  providers, the branch and the last message (two lines) under every title. */
export type ListView = "plain" | "detail";
export const LIST_VIEW_KEY = "renviel-sidebar-view";

export function loadListView(): ListView {
  try {
    return localStorage.getItem(LIST_VIEW_KEY) === "detail" ? "detail" : "plain";
  } catch {
    return "plain";
  }
}

export function saveListView(v: ListView): void {
  try {
    localStorage.setItem(LIST_VIEW_KEY, v);
  } catch {
    /* the choice lasts this run */
  }
}

/** A project's mark: its first letter on a tint of its own colour, else a hue
 *  the name always gets (so the same folder looks the same every day). */
export function projectHue(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return h;
}
