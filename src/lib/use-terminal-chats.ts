// The chats started in the terminal, for the folders the person has in the
// session list (lib/projects.ts). Read only while there is such a folder: at
// first, when the window comes back (at most once a minute), and when `sig`
// changes (a session was made or removed: a chat became one, or is free again).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type TerminalProject } from "../api";

const EVERY_MS = 60_000;

export function useTerminalChats(on: boolean, sig: string): TerminalProject[] {
  const [found, setFound] = useState<TerminalProject[]>([]);
  const last = useRef(0);
  const turn = useRef(0);
  const read = useCallback(() => {
    last.current = Date.now();
    const mine = ++turn.current;
    api
      .terminalProjects()
      .then((r) => mine === turn.current && setFound(r))
      .catch(() => {}); // the rows it has stay
  }, []);
  useEffect(() => {
    if (on) read();
    else {
      turn.current++;
      setFound([]);
    }
  }, [on, sig, read]);
  useEffect(() => {
    if (!on) return;
    const back = () => {
      if (!document.hidden && Date.now() - last.current > EVERY_MS) read();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [on, read]);
  return found;
}
