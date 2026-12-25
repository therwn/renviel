// What a sidebar session row shows besides its title (owner 2026-10-18): when
// the session was last active, the providers it ran on, and — for sessions on
// their own branch — the branch node they hang under. Pure: Sidebar.tsx draws.
import type { Provider, Session } from "../api";
import { msgProvider } from "./msg-provider";

/** when the session last did something (epoch ms): its newest message, else
 *  `updated_at` (which also moves on renames, undo… — only a fallback) */
/** What the list knows of a session's rows: a list entry's `last_ts`
 *  (main::summary), or a full session's rows themselves. */
export type Activity = Pick<Session, "updated_at"> & ({ last_ts: number } | Pick<Session, "messages">);

export function lastActivity(s: Activity): number {
  if ("last_ts" in s) return (s.last_ts || s.updated_at) * 1000;
  let ts = 0;
  for (const m of s.messages) if (m.ts > ts) ts = m.ts;
  return (ts || s.updated_at) * 1000;
}

/** "now", "5m", "3h", "2d", then a date — short enough for a sidebar row */
export function shortAgo(at: number, now: number, lang: "en" | "tr"): string {
  const min = Math.floor((now - at) / 60_000);
  const tr = lang === "tr";
  if (min < 1) return tr ? "şimdi" : "now";
  if (min < 60) return tr ? `${min}dk` : `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return tr ? `${h}sa` : `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return tr ? `${d}g` : `${d}d`;
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(tr ? "tr-TR" : "en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "2-digit" }) });
}

/** the providers a session ran on, in the order they first answered; a session
 *  nothing answered yet shows its own account's provider */
export function sessionProviders(s: { providers: string[] } | Pick<Session, "messages">, own: Provider | null): Provider[] {
  // a list entry: summed up in Rust by the same rule (main::summary)
  const out: Provider[] = "providers" in s ? (s.providers as Provider[]).slice() : [];
  for (const m of "messages" in s ? s.messages : []) {
    const p = msgProvider(m);
    if (p && (m.role === "agent" || m.role === "system") && !out.includes(p)) out.push(p);
  }
  if (!out.length && own) out.push(own);
  return out;
}

/** One entry of a space's list: a session on the folder itself, a branch
 *  (a worktree) with the sessions working on it, or the scheduled runs. */
export type SpaceEntry<S> =
  | { kind: "session"; session: S; at: number }
  | { kind: "branch"; branch: string; sessions: S[]; at: number }
  | { kind: "runs"; sessions: S[]; at: number };

/** A space's sessions with the worktree ones gathered under their branch, the
 *  most recently active first (a branch by its newest session). Sessions
 *  `isRun` picks (a scheduled task's quiet runs) go into one "runs" entry, so a
 *  task that runs every hour doesn't push the person's own sessions down.
 *  `atOf`: when a session counts as last active (the list holds it still
 *  under the pointer, lib/list-hold.ts). */
export function spaceEntries<S extends Activity & Pick<Session, "worktree">>(
  list: readonly S[],
  isRun: (s: S) => boolean = () => false,
  atOf: (s: S) => number = lastActivity
): SpaceEntry<S>[] {
  const out: SpaceEntry<S>[] = [];
  const branches = new Map<string, Extract<SpaceEntry<S>, { kind: "branch" }>>();
  let runs: Extract<SpaceEntry<S>, { kind: "runs" }> | null = null;
  for (const s of list) {
    const at = atOf(s);
    if (isRun(s)) {
      if (!runs) out.push((runs = { kind: "runs", sessions: [], at }));
      runs.sessions.push(s);
      runs.at = Math.max(runs.at, at);
      continue;
    }
    const b = s.worktree?.branch;
    if (!b) {
      out.push({ kind: "session", session: s, at });
      continue;
    }
    let e = branches.get(b);
    if (!e) {
      e = { kind: "branch", branch: b, sessions: [], at };
      branches.set(b, e);
      out.push(e);
    }
    e.sessions.push(s);
    e.at = Math.max(e.at, at);
  }
  for (const e of [...branches.values(), ...(runs ? [runs] : [])]) e.sessions.sort((a, b) => atOf(b) - atOf(a));
  return out.sort((a, b) => b.at - a.at);
}
