import type { PrPanelData, SessionInfo } from "../api";

// Archive: a session put away (out of the sidebar's lists, into the sidebar's
// Archive group). With Settings → Data → "Archive a branch
// session when its pull request closes" on, App looks every so often at the
// sessions that work on their own branch and archives the ones whose pull
// request was merged or closed. Nothing is deleted or stopped.

/** how often the pull requests are looked at (a gh call per session) */
export const ARCHIVE_EVERY_MS = 10 * 60_000;

/** The sessions worth asking GitHub about: on their own branch, not archived,
 *  not running, not one side of a comparison still being compared. */
export function archiveCandidates<S extends SessionInfo>(sessions: readonly S[], running: ReadonlySet<string>): S[] {
  return sessions.filter((s) => s.worktree && !s.archived_at && !running.has(s.id) && !s.compare);
}

/** "merged" / "closed" when the panel's pull request is over, else null. */
export function closedPr(panel: Pick<PrPanelData, "status" | "pr"> | null | undefined): "merged" | "closed" | null {
  if (!panel || panel.status !== "ok" || !panel.pr) return null;
  const state = panel.pr.state.toUpperCase();
  return state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : null;
}
