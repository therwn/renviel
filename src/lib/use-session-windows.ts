import { useEffect, useRef, useState } from "react";
import { api, onSessionSaved, onSessionWindows } from "../api";
import { sameIds } from "./session-window";

// The main window's side of session windows: which sessions have one (the
// sidebar marks them) and a session that a session window changed (a rename, a
// switch, a model…) — the main window's copy of it is read again. It only
// listens: opening and closing windows is the backend's (session_window.rs).

const NONE: ReadonlySet<string> = new Set();
/** A burst of writes is one read. */
const SAVED_DEBOUNCE_MS = 150;

/** `beside` = the sessions in the main window's side-by-side panes: their
 *  hosts write from this window but outside its chat, so their saves are heard
 *  too. */
export function useSessionWindows(onChanged: (sessionId: string) => void, beside?: () => readonly string[]): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(NONE);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const besideRef = useRef(beside);
  besideRef.current = beside;
  useEffect(() => {
    let alive = true;
    const set = (list: string[]) =>
      setIds((cur) => (sameIds(cur, list) ? cur : list.length ? new Set(list) : NONE));
    api
      .sessionWindows()
      .then((list) => alive && set(list))
      .catch(() => {});
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const unWindows = onSessionWindows(set);
    const unSaved = onSessionSaved((sid) => {
      // only a session that has a window, or a pane's, can have been changed from elsewhere
      if (!idsRef.current.has(sid) && !besideRef.current?.().includes(sid)) return;
      clearTimeout(timers.get(sid));
      timers.set(
        sid,
        setTimeout(() => {
          timers.delete(sid);
          if (alive) changed.current(sid);
        }, SAVED_DEBOUNCE_MS),
      );
    });
    return () => {
      alive = false;
      for (const t of timers.values()) clearTimeout(t);
      void unWindows.then((f) => f());
      void unSaved.then((f) => f());
    };
  }, []);
  return ids;
}
