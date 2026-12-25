// The live stream of the session on screen, outside React state: it was
// App state, so every streamed piece (about 20 a
// second while a turn runs) drew the whole app: the sidebar, the docks, the
// palette and every closed dialog. Now only what shows the stream reads it
// (the chat and the Tasks panel, `useLiveEvents`).
import { useSyncExternalStore } from "react";
import type { StreamEvent } from "../api";
import { appendLive } from "./live";

export const NO_LIVE: StreamEvent[] = [];

type Snap = { sid: string; events: StreamEvent[] } | null;

let snap: Snap = null;
const subs = new Set<() => void>();

export const liveStore = {
  get: (): Snap => snap,
  /** the buffer tagged with the session it belongs to (only that session's
   *  view shows it); the events array is replaced, never changed in place */
  set(next: Snap) {
    snap = next;
    for (const f of subs) f();
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
};

/** The live events of session `sid` when it is the one on screen; `given`
 *  wins (a session window or the split pane feeds its own). */
export function useLiveEvents(sid: string | null | undefined, given?: StreamEvent[]): StreamEvent[] {
  const fromStore = useSyncExternalStore(liveStore.subscribe, () => (sid && snap?.sid === sid ? snap.events : NO_LIVE));
  return given ?? fromStore;
}

// A second opinion's stream (asked in the chat, a diff review, a workflow's
// review step), per session, outside React state too. It was App state, so
// each streamed piece drew the whole app even with the session off screen,
// and the card re-parsed the whole answer each time (2026-12-09, WKWebView,
// 400 pieces with an 80-row chat: ~6.7 ms per piece in Chat alone). Now only
// its live card (SecondOpinionLive, through StreamBody) reads it; App keeps
// who answers (provider, account) in its state, which changes only at the
// start and the end.
const secondEvents = new Map<string, StreamEvent[]>();
const secondSubs = new Set<() => void>();
const pingSeconds = () => {
  for (const f of secondSubs) f();
};

export const secondLive = {
  /** session `sid`'s second opinion so far (replaced, never changed in place) */
  get: (sid: string): StreamEvent[] => secondEvents.get(sid) ?? NO_LIVE,
  /** one streamed event: deltas grow the text they continue (`appendLive`) */
  add(sid: string, ev: StreamEvent) {
    secondEvents.set(sid, appendLive(secondEvents.get(sid) ?? NO_LIVE, ev));
    pingSeconds();
  },
  /** at its start (nothing of an earlier one stays) and its end */
  clear(sid: string) {
    if (secondEvents.delete(sid)) pingSeconds();
  },
  subscribe(f: () => void) {
    secondSubs.add(f);
    return () => {
      secondSubs.delete(f);
    };
  },
};

/** The streamed events of session `sid`'s second opinion. */
export function useSecondEvents(sid: string): StreamEvent[] {
  return useSyncExternalStore(secondLive.subscribe, () => secondLive.get(sid));
}
