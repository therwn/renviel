import type { Profile, Session, SessionInfo } from "../api";
import { interactiveOnly } from "../providers";
import { sessionTurns } from "./session-history";

// Compare = the same task on two to four providers, each session in its own
// git worktree (main.rs create_worktree_session with a shared `compare`
// group); the Compare view shows them side by side and keeps one. Pure rules,
// tested.

/** the most sides one comparison runs */
export const MAX_SIDES = 4;

export type CompareProblem =
  | "ws.compare.err.task"
  | "ws.compare.err.pick"
  | "ws.compare.err.sameProvider"
  | "ws.compare.err.interactive";

/** Accounts that can run one more side next to `picked`: signed in, ANOTHER
 *  provider than every side already picked (two accounts of one provider on
 *  one task read as getting around its limits), and not a
 *  personal-interactive-only plan (an OpenCode
 *  coding-plan key — like workflows, a run the person didn't type). */
export function compareCandidates(profiles: Profile[], picked: Profile | readonly (Profile | null)[] | null): Profile[] {
  const taken = (Array.isArray(picked) ? picked : [picked]).filter((p): p is Profile => !!p);
  return profiles.filter(
    (p) => p.account_hint && !interactiveOnly(p) && !taken.some((t) => t.id === p.id || t.provider === p.provider)
  );
}

/** What stops these sides from starting: 2 to MAX_SIDES, all picked, all
 *  of different providers, none interactive-only. */
export function compareSidesProblem(sides: readonly (Profile | null)[], task: string): CompareProblem | null {
  if (!task.trim()) return "ws.compare.err.task";
  if (sides.length < 2 || sides.length > MAX_SIDES || sides.some((p) => !p)) return "ws.compare.err.pick";
  const picked = sides as Profile[];
  if (picked.some((p, i) => picked.some((q, j) => j < i && p.provider === q.provider))) return "ws.compare.err.sameProvider";
  if (picked.some(interactiveOnly)) return "ws.compare.err.interactive";
  return null;
}

export function compareProblem(a: Profile | null, b: Profile | null, task: string): CompareProblem | null {
  return compareSidesProblem([a, b], task);
}

/** The sessions of a comparison group, in the order they were started
 *  (main.rs `side_started` keeps their times apart; sides made before it can
 *  share one, and then their ids decide: never the list's own order, which
 *  changes as they work and swapped A and B). */
export function compareGroup<S extends SessionInfo>(sessions: S[], group: string): S[] {
  return sessions.filter((s) => s.compare === group).sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
}

export type SideStatus = "running" | "done" | "error" | "limit" | "waiting";

/** Where one side stands: its latest request's outcome (or running). */
export function sideStatus(s: Session, running: boolean): SideStatus {
  if (running) return "running";
  const last = sessionTurns(s).at(-1);
  if (!last) return "waiting";
  if (last.outcome === "ok") return "done";
  if (last.outcome === "limit") return "limit";
  if (last.outcome === "error") return "error";
  return "waiting";
}

/** The side's latest answer (what the Compare view shows as its reply). */
export function lastReply(s: Session): string {
  for (let i = s.messages.length - 1; i >= 0; i--) {
    const m = s.messages[i];
    if (m.role === "user") return "";
    if (m.role === "agent" && m.kind !== "second" && m.text.trim()) return m.text;
  }
  return "";
}

/** Branch names for every side: renviel/<MMDD-HHMM>-<provider>. */
export function compareBranchName(stamp: string, provider: string): string {
  return `${stamp}-${provider}`;
}
