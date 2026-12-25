// Which state each session is in, for grouping the sidebar's sessions by status.
// The rule was the session board's columns (lib/board.ts; the board was removed
// on 2026-11-26, owner's call); it moved here unchanged so the sidebar's "by
// status" grouping can reuse it. Pure, so the rules are held by tests without a
// DOM.
//
// It invents no state of its own. What needs the person, runs or failed is
// the attention layer's answer (lib/attention.ts: approval and question cards,
// held queues, paused workflows, how a turn ended while nobody was looking);
// "Has changes" is the latest turn's file list in the stored transcript (the
// same TurnMeta the turn footer and the Changes panel read).
import type { Session } from "../api";
import { IDLE, wantsLook, type Attention } from "./attention";
import { lastActivity } from "./session-row";
import { latestChanges, type TurnChanges } from "./session-history";

/** The groups, in order — also the order a session is tried against them: the
 *  first that matches takes it, so it shows exactly once. */
export const STATUS_GROUPS = ["needs-you", "running", "failed", "changes", "done"] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

/** How far back "Has changes" and "Done" reach, in days. What needs the person,
 *  runs or failed unseen is shown whatever its age: it is current by nature,
 *  while a session whose last turn edited files a month ago is not news (most
 *  turns edit files, so without a window that group would hold every session
 *  ever made). */
export const STATUS_RECENT_DAYS = 14;
const DAY_MS = 86_400_000;

/** The status group a session goes in, or null for none: the attention layer's
 *  loud states first, then — only for a session active lately — whether its
 *  latest turn left files changed. A seen error or limit is the person's to
 *  decide about (lib/attention.ts), so it isn't "Failed": it lands by its
 *  files like any finished session. */
export function statusGroupOf(attention: Attention, changes: TurnChanges | null, recent: boolean): StatusGroup | null {
  if (attention.state === "needs-you") return "needs-you";
  if (attention.state === "running") return "running";
  if (attention.state === "error") return "failed";
  if (!recent) return null;
  return changes ? "changes" : "done";
}

export interface StatusEntry {
  session: Session;
  attention: Attention;
  /** when the session last did something (ms; `lastActivity`) */
  at: number;
  /** what its latest turn left changed (null = nothing known) */
  changes: TurnChanges | null;
}

export type StatusGroups = Record<StatusGroup, StatusEntry[]>;

/** Every session in its status group, each group the most recently active first.
 *  `isRun` picks the sessions a scheduled task's runs made (the automations
 *  inbox): left out unless they want a look (needs-you or failed), like the
 *  sidebar folds the quiet ones away. A session with no message yet has seen
 *  no activity: it needs nothing and isn't "done" either. */
export function groupByStatus(
  sessions: readonly Session[],
  byId: ReadonlyMap<string, Attention>,
  isRun: (s: Session) => boolean,
  now: number
): StatusGroups {
  const groups = Object.fromEntries(STATUS_GROUPS.map((c) => [c, [] as StatusEntry[]])) as StatusGroups;
  const since = now - STATUS_RECENT_DAYS * DAY_MS;
  for (const session of sessions) {
    const attention = byId.get(session.id) ?? IDLE;
    // an archived session is put away; it comes back with its next turn
    if (session.archived_at) continue;
    if (isRun(session) && !wantsLook(attention.state)) continue;
    const at = lastActivity(session);
    const quiet = attention.state === "idle" || attention.state === "done-unread";
    const recent = session.messages.length > 0 && at >= since;
    // an old quiet session is dropped before its transcript is read
    if (quiet && !recent) continue;
    const changes = latestChanges(session);
    const group = statusGroupOf(attention, changes, recent);
    if (group) groups[group].push({ session, attention, at, changes });
  }
  for (const c of STATUS_GROUPS) groups[c].sort((a, b) => b.at - a.at || a.session.id.localeCompare(b.session.id));
  return groups;
}
