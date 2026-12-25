// Which subagent's own transcript is open (components/SubagentThread.tsx):
// one at a time, for one session. The doors (the live agents card, the
// sidebar's subagent rows, a finished turn's subagent list) call
// `openSubagent`; the session's chat draws the drawer.
import { createContext, useSyncExternalStore } from "react";

export interface OpenSubagent {
  sessionId: string;
  id: string;
  name: string;
  description: string;
}

let open: OpenSubagent | null = null;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

export function openSubagent(o: OpenSubagent) {
  open = o;
  tell();
}

export function closeSubagent() {
  open = null;
  tell();
}

export function useOpenSubagent(): OpenSubagent | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => open
  );
}

/** the session the chat around a card belongs to (the live agents card has none of its own) */
export const SubagentSession = createContext<string | null>(null);

/** Tells a read's answer whether it is still the one wanted: each `begin()`
 *  (and each `invalidate()`, when the drawer moves to another subagent or
 *  closes) makes every earlier ticket stale, so a slow read of subagent A can't
 *  land in B's drawer. */
export function readTickets() {
  let seq = 0;
  return {
    begin: () => ++seq,
    current: (ticket: number) => ticket === seq,
    invalidate: () => {
      seq++;
    },
  };
}
