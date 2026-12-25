import type { ChatMsg } from "../api";
import { ownWords } from "./quotes";
import { isRequestAt } from "./requests";

/** The message rail: one tick per request of the conversation, along the
 *  transcript's left edge. A conversation of a hundred requests can't be
 *  a hundred ticks, so the rail shows a window of them around the one in
 *  view: as many as fit (`railFit`), at most `RAIL_MAX`. */
export const RAIL_MAX = 16;

/** One tick's row: 8px (24, then 12 until 2026-12-25, read as separate marks
 *  rather than one rail). A row takes only its own clicks: areas reaching into
 *  the neighbours' rows gave the lower half of a row to the next tick. */
export const RAIL_PITCH = 8;

/** The rail's height cap: 70% of the pane, never past 24rem. */
export const RAIL_MAX_PX = 384;

/** How many ticks fit a pane `paneHeight` px tall (a cold mount, 0 = not
 *  measured yet, gets the most). Never fewer than two: the rail is drawn
 *  only with two requests or more, and the two ends must stay reachable. */
export function railFit(paneHeight: number): number {
  if (!(paneHeight > 0)) return RAIL_MAX;
  const room = Math.min(paneHeight * 0.7, RAIL_MAX_PX);
  return Math.max(2, Math.min(RAIL_MAX, Math.floor(room / RAIL_PITCH)));
}

/** The rail is only worth its space with this many requests. */
export const RAIL_MIN = 2;

/** Indexes (in `msgs`) of the person's requests. */
export function requestIndexes(msgs: ChatMsg[]): number[] {
  const out: number[] = [];
  msgs.forEach((m, i) => {
    if (m.role === "user" && m.text.trim()) out.push(i);
  });
  return out;
}

/** The slice of `total` ticks to draw when there are more than `max`: it
 *  holds `active` and keeps the ends reachable (the window sits against
 *  the first or the last tick when `active` is near one). */
export function railWindow(total: number, active: number, max = RAIL_MAX): { start: number; end: number } {
  if (total <= max) return { start: 0, end: total };
  const a = Math.min(Math.max(active, 0), total - 1);
  const start = Math.min(Math.max(a - Math.floor(max / 2), 0), total - max);
  return { start, end: start + max };
}

/** Tick length in px by its distance from the highlighted one: the
 *  highlighted tick is the longest and the rail tapers off from it. */
export function tickWidth(distance: number): number {
  return Math.max(6, 12 - Math.min(distance, 3) * 2);
}

/** Which request is "in view": the last whose top is at or above `line`
 *  (tops in document order). -1 when none is yet. */
export function activeRequest(tops: { idx: number; top: number }[], line: number): number {
  let cur = -1;
  for (const t of tops) {
    if (t.top <= line) cur = t.idx;
    else break;
  }
  return cur;
}

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1).trimEnd() + "…" : one;
};

/** A request's preview on hover: what the person asked (one line) and the
 *  start of the agent's answer to it (plain text: markup marks removed). */
export function railPreview(msgs: ChatMsg[], idx: number): { title: string; excerpt: string } {
  const title = clip(ownWords(msgs[idx]?.text ?? ""), 90);
  let excerpt = "";
  for (let i = idx + 1; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "user" && isRequestAt(msgs, i)) break;
    if (m.role === "agent" && m.kind !== "second" && m.text.trim()) {
      excerpt = clip(
        m.text
          .replace(/```[\s\S]*?```/g, " ")
          .replace(/[`*_#>~\[\]()]/g, "")
          .replace(/https?:\/\/\S+/g, ""),
        180
      );
      break;
    }
  }
  return { title, excerpt };
}
