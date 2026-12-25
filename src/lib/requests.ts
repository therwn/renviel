import type { ChatMsg } from "../api";

// Which user rows start a turn. A message the person sent while a turn ran
// and that the turn took in (Codex turn/steer, Claude's live steering) is a
// user row too, but it sits INSIDE that turn, among its steps: it is no
// rewind point, no History entry, and a walk back to "the turn's request"
// goes past it. The Rust twin is `model::is_steered_at` (keep them in step).

/** The kind a steered row is stored with (main.rs, `StreamEvent::Steered`). */
export const STEERED_KIND = "steered";

type Row = Pick<ChatMsg, "role" | "kind" | "turn" | "ts">;

/** A row a running turn files among its steps. */
function isStep(m: Row): boolean {
  return m.role === "tool" || m.role === "reasoning" || m.role === "plan" || (m.role === "system" && m.kind === "info");
}

/** Row `i` is a message that joined a running turn. Rows stored before steered
 *  rows had a kind of their own were plain user/text rows: one counts when it
 *  sits after an earlier user row and at least one turn step (no turn summary
 *  between), before a turn summary, and that turn began nearer the earlier
 *  row's time than its own (the summary's time less the turn's duration): a
 *  request after a turn that left no summary (an imported transcript's)
 *  started its own turn. One that came in before the turn's first step can't
 *  be told from a request and stays one. */
export function isSteeredAt(msgs: readonly Row[], i: number): boolean {
  const m = msgs[i];
  if (!m || m.role !== "user") return false;
  if (m.kind === STEERED_KIND) return true;
  if (m.kind !== "text") return false;
  let inside = false;
  for (let k = i - 1; k >= 0; k--) {
    const r = msgs[k];
    if (r.turn) return false;
    if (isStep(r)) {
      inside = true;
      continue;
    }
    if (r.role !== "user") return false;
    if (inside) {
      // the turn's request (or an earlier steer of it): the summary must follow
      let after = false;
      for (let j = i + 1; j < msgs.length; j++) {
        const n = msgs[j];
        if (n.turn) {
          const began = n.ts - Math.floor((n.turn.duration_ms ?? 0) / 1000);
          return Math.abs(r.ts - began) < Math.abs(m.ts - began);
        }
        if (n.role === "user" && after) return false;
        if (!isStep(n) && n.role !== "user") after = true;
      }
      return false;
    }
  }
  return false;
}

/** Row `i` is a request: a user row that started a turn (not a steer). */
export function isRequestAt(msgs: readonly Row[], i: number): boolean {
  return msgs[i]?.role === "user" && !isSteeredAt(msgs, i);
}

/** The last request's index (-1: none). A steered row is passed over: a
 *  resend, Retry or a switch sends the turn's own request, not the line that
 *  joined it. */
export function lastRequestIndex(msgs: readonly Row[]): number {
  for (let i = msgs.length - 1; i >= 0; i--) if (isRequestAt(msgs, i)) return i;
  return -1;
}

/** Where the turn holding row `idx` starts: the row after its request (0 with
 *  none). Steered rows are passed over. */
export function turnStart(msgs: readonly Row[], idx: number): number {
  let start = idx;
  while (start > 0 && !isRequestAt(msgs, start - 1)) start--;
  return start;
}
