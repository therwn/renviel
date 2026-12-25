import { useEffect, useRef, useState } from "react";

/** A streamed answer is redrawn at most this often (ms): every delta used to
 *  re-parse, re-sanitize and re-insert the whole text, so the work grew with
 *  the square of the answer's length. */
export const STREAM_MS = 70;

/** How long a new value waits before it is drawn (ms, 0 = now): never when
 *  nothing was drawn yet (`last` null) or the last draw is `ms` or more ago,
 *  so the first words of an answer, and the first after a pause (a tool ran),
 *  show the moment they arrive; the rest of a stream lands at most every
 *  `ms`. `live` false = no waiting (the stream ended). */
export function throttleWait(last: number | null, ms: number, now: number, live = true): number {
  if (!live || last === null) return 0;
  return Math.max(0, last + ms - now);
}

/** `value`, but a change shows at most once per `ms` (leading edge after a
 *  quiet `ms`, `throttleWait`; trailing edge: the newest value always lands).
 *  The first value shows at once (the initial state: StreamBody mounts with
 *  the answer's first words and draws them in the same commit). `live`
 *  false = no waiting (the stream ended, the final text is shown at once). */
export function useThrottled<T>(value: T, ms: number, live: boolean): T {
  const [shown, setShown] = useState(value);
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (Object.is(shown, value)) return;
    const wait = throttleWait(last.current, ms, Date.now(), live);
    if (wait <= 0) {
      last.current = Date.now();
      setShown(value);
      return;
    }
    const h = setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(h);
  }, [value, ms, live, shown]);
  return shown;
}

/** the most frames a live answer waits before trying markdown again */
export const MAX_SKIP = 16;

/** When a live answer's render reached its deadline (a GC pause, a slow
 *  machine, a crafted text), the markdown already shown stays and the text
 *  after it shows plain; markdown is tried again after 1, 2, 4… frames (at
 *  most MAX_SKIP), so a render that can't finish in time doesn't take
 *  every frame's budget, and one that can is back at once. */
export class LiveRetry {
  private skip = 0;
  private wait = 0;
  /** whether this frame tries markdown */
  tryNow(): boolean {
    if (this.skip === 0) return true;
    this.skip--;
    return false;
  }
  /** the frame's render reached its deadline */
  missed(): void {
    this.wait = Math.min(Math.max(1, 2 * this.wait), MAX_SKIP);
    this.skip = this.wait;
  }
  /** the frame rendered in time */
  rendered(): void {
    this.wait = 0;
    this.skip = 0;
  }
}

/** Index of the first top-level part that differs between two renders of a
 *  growing answer; parts before it keep their DOM nodes (selection, a clicked
 *  "Show all", highlighted code) and only the rest is replaced. */
export function firstChanged(prev: readonly string[], next: readonly string[]): number {
  const n = Math.min(prev.length, next.length);
  let i = 0;
  while (i < n && prev[i] === next[i]) i++;
  return i;
}

/** True while the text ends inside a fenced code block (an odd number of
 *  fence lines) — that block is still being written, so it isn't highlighted
 *  yet (highlight.js on a growing fragment flickers and wastes CPU). */
export function endsInOpenFence(text: string): boolean {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!m) continue;
    const mark = m[1][0];
    if (open === null) open = mark;
    else if (open === mark) open = null;
  }
  return open !== null;
}
