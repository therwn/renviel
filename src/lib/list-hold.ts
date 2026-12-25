// The session list keeps still under the pointer (owner, 2026-12-22): a reply
// that landed while someone was about to click sent its session to the top, and
// the click opened another one. While the pointer moves over the list, what
// decides a row's place and height is read from the moment the pointer came;
// its dot, its time and its words are drawn from the session as it is now.
// Leaving the list lets it settle, and so does a pointer left lying on it; a
// menu opened from a row keeps it still until the menu closes.
// What the person does there (archive, pin, delete, a new session) shows at once.
import type { SubagentItem } from "../api";
import type { AttentionState } from "./attention";

/** how long a pointer may rest without moving before the list settles under
 *  it: time to read a row's peek card, short of keeping new sessions away
 *  (it also ends a hold whose "left the list" never came: another app in front) */
export const HOLD_IDLE_MS = 15_000;

/** what a row's place and height come from */
export interface RowPlace {
  /** last active, and last changed (Pinned's order), epoch ms / s */
  at: number;
  updated: number;
  state: AttentionState;
  /** it is on screen */
  open: boolean;
  /** a scheduled task's run */
  run: boolean;
  /** the last message (the detail view gives it up to two lines) */
  reply: string;
  agents: readonly SubagentItem[];
}

/** the list as it stood when the pointer came */
export interface HeldList {
  /** the clock the day groups and the fold read */
  now: number;
  /** by session id, in the list's own order then */
  places: ReadonlyMap<string, RowPlace>;
}

/** The sessions a held list shows, in the order they had: activity counts in
 *  seconds, so two that tie would swap when the live list does. One that came
 *  by itself meanwhile waits for the list to settle (it would push the rows
 *  down); one on screen doesn't. */
export function heldSessions<S extends { id: string }>(held: HeldList | null, list: readonly S[], onScreen: (id: string) => boolean): readonly S[] {
  if (!held) return list;
  const rank = new Map([...held.places.keys()].map((id, i) => [id, i]));
  return list.filter((s) => rank.has(s.id) || onScreen(s.id)).sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
}

/** a row's state gives it a second line (the plain view has one line otherwise) */
export const twoLines = (state: AttentionState): boolean => state === "needs-you" || state === "error" || state === "running";

/** The subagent rows under a held session: the ones there when the pointer
 *  came, as they are now; one that is gone went with its turn, so it is done. */
export function heldAgents(then: readonly SubagentItem[], now: readonly SubagentItem[]): SubagentItem[] {
  return then.map((a) => now.find((x) => x.id === a.id) ?? { ...a, status: a.status === "running" ? "done" : a.status });
}

/** A session opened while the list is held is part of it from then on: opening
 *  another must not take its row away again. */
export const admit = (held: HeldList, id: string, place: RowPlace): HeldList =>
  held.places.has(id) ? held : { ...held, places: new Map([[id, place], ...held.places]) };

/** Tells when a hold starts and ends. `move`: the pointer moved over the list;
 *  `scroll`: it was scrolled (keeps a hold, starts none: a trackpad's momentum
 *  still reaches the list after the pointer left); `leave`: the pointer is
 *  elsewhere, which ends the hold unless a menu opened from the list is open
 *  (`menuOpen`: its row must not move or go from under it), as does a rest. */
export function holdWhileMoving(o: { start: () => void; end: () => void; menuOpen: () => boolean; idleMs?: number }) {
  let on = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(leave, o.idleMs ?? HOLD_IDLE_MS);
  };
  const stop = () => {
    clearTimeout(timer);
    if (!on) return;
    on = false;
    o.end();
  };
  const leave = () => {
    if (on && o.menuOpen()) wait();
    else stop();
  };
  return {
    move() {
      wait();
      if (on) return;
      on = true;
      o.start();
    },
    scroll() {
      if (on) wait();
    },
    leave,
    stop,
  };
}
