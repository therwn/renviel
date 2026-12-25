import { useEffect, useState, type RefObject } from "react";

/** Counts the times this canvas came back empty: the graphics process
 *  restarted (a driver update or timeout, sometimes a wake from sleep) and
 *  the browser cleared every canvas. What is painted once has to be painted
 *  again. `on`: what decides whether the canvas is there. */
export function useCanvasRestored(ref: RefObject<HTMLCanvasElement | null>, on: unknown = true): number {
  const [times, setTimes] = useState(0);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const again = () => setTimes((n) => n + 1);
    cv.addEventListener("contextrestored", again);
    return () => cv.removeEventListener("contextrestored", again);
  }, [ref, on]);
  return times;
}
