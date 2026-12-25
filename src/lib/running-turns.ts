// One poll of `running_turns` for everything in this window that shows the
// turns in flight (the Tasks panel, the overview, Compare): each polled on
// its own timer. The poll runs while someone
// listens, at the shortest interval asked for, and skips while the window is
// hidden.
import { useEffect, useState } from "react";
import { api, type RunningTurn } from "../api";

export const NO_TURNS: RunningTurn[] = [];

type Sub = { every: number; set: (l: RunningTurn[]) => void };
const subs = new Set<Sub>();
let current: RunningTurn[] = NO_TURNS;
let timer: ReturnType<typeof setInterval> | null = null;

function poll() {
  if (typeof document !== "undefined" && document.hidden) return;
  api
    .runningTurns()
    .then((l) => {
      current = l;
      for (const s of subs) s.set(l);
    })
    .catch(() => {});
}

function restart() {
  if (timer) clearInterval(timer);
  timer = null;
  if (!subs.size) return;
  poll();
  timer = setInterval(poll, Math.min(...[...subs].map((s) => s.every)));
}

/** the polling clock's listeners (tests) */
export const runningTurnsListeners = () => subs.size;

/** The turns running in any session, read every `every` ms while `on`. */
export function useRunningTurns(on: boolean, every = 2000): RunningTurn[] {
  const [list, setList] = useState<RunningTurn[]>(current);
  useEffect(() => {
    if (!on) return;
    const s: Sub = { every, set: setList };
    subs.add(s);
    setList(current);
    restart();
    return () => {
      subs.delete(s);
      restart();
    };
  }, [on, every]);
  return on ? list : NO_TURNS;
}
