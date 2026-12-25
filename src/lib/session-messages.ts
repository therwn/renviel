// Messages agents left for sessions (session_messages.rs): they wait here,
// per receiving session, until the person sends one, moves it to the
// message box or ignores it. Every window keeps its own copy, filled from
// the backend once and by the `session-message` event.
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type SessionMessage } from "../api";

let list: SessionMessage[] = [];
let listening = false;
let fetched = false;
let fetching = false;
const listeners = new Set<() => void>();

function set(next: SessionMessage[]) {
  list = next;
  for (const l of listeners) l();
}

/** listens once; reads what is waiting until a read succeeds (a card that
 *  mounts before the backend answers asks again) */
function start() {
  if (!listening) {
    listening = true;
    void listen<SessionMessage>("session-message", (e) => set(mergeMessages(list, [e.payload])));
  }
  if (fetched || fetching) return;
  fetching = true;
  api
    .sessionMessagesPending()
    .then((l) => {
      fetched = true;
      set(mergeMessages(list, l));
    })
    .catch(() => {})
    .finally(() => {
      fetching = false;
    });
}

/** `add` joined into `cur`, each id once, oldest first */
export function mergeMessages(cur: SessionMessage[], add: SessionMessage[]): SessionMessage[] {
  const seen = new Set(cur.map((m) => m.id));
  return [...cur, ...add.filter((m) => !seen.has(m.id))].sort((a, b) => a.at - b.at);
}

const EMPTY: SessionMessage[] = [];
let lastFor = new Map<string, SessionMessage[]>();

/** the messages waiting for `sessionId` */
export function useSessionMessages(sessionId: string): SessionMessage[] {
  return useSyncExternalStore(
    (l) => {
      start();
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => {
      const mine = list.filter((m) => m.to === sessionId);
      if (mine.length === 0) return EMPTY;
      // a stable array while nothing changed (useSyncExternalStore compares)
      const prev = lastFor.get(sessionId);
      if (prev && prev.length === mine.length && prev.every((m, i) => m === mine[i])) return prev;
      lastFor = new Map(lastFor).set(sessionId, mine);
      return mine;
    }
  );
}

/** the person dealt with it */
export function dropMessage(id: string) {
  set(list.filter((m) => m.id !== id));
  void api.sessionMessageDone(id).catch(() => {});
}

/** what goes to the receiving agent (English, like the other agent-facing
 *  texts) */
export function messagePrompt(m: SessionMessage): string {
  return `A message from the Renviel session "${m.from_title || m.from}" (another agent working for the person):\n\n${m.text}`;
}
