import type { Session } from "../api";

// The chat's branch chip (SessionBranch): a session that hasn't started can
// move onto its own git branch (a worktree of its folder's repository) and
// back. Pure rules, tested.

/** A stem for a new branch — `renviel/<MMDD-HHMM>` — in the person's own
 *  clock, so the name matches the time they started. */
export function worktreeStamp(now: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`;
}

/** "renviel/0929-1512" → "0929-1512": the part that tells branches apart. */
export function branchLabel(branch: string): string {
  return branch.replace(/^renviel\//, "");
}

/** Only a session that hasn't begun can change where it works: no message
 *  and no CLI thread yet (a resumed thread belongs to the folder it began in
 *  — Claude keys its transcripts by it), not a side of a comparison (that is
 *  placed by the comparison), and nothing running. Mirrors
 *  `main.rs move_session_worktree`. */
export function canMoveToBranch(s: Pick<Session, "messages" | "cli_session_id" | "compare">, running: boolean): boolean {
  return !running && s.messages.length === 0 && !s.cli_session_id && !s.compare;
}
