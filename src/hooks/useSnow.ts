import { createContext, useContext, useEffect, useState } from "react";
import type { Appearance } from "@/lib/appearance";
import { seasonOn } from "@/lib/season";

/** Whether the New Year look shows now (lib/season.ts), looked at again every
 *  half hour and when the window comes back, so it goes on its last day. */
export function useSeason(a: Pick<Appearance, "season" | "season_until">): boolean {
  const [, look] = useState(0);
  useEffect(() => {
    if (!a.season) return;
    const again = () => look((n) => n + 1);
    const id = window.setInterval(again, 30 * 60_000);
    window.addEventListener("focus", again);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", again);
    };
  }, [a.season]);
  return seasonOn(a, new Date());
}

/** true under the main window while it snows: the pieces that carry snow read it */
export const SnowContext = createContext(false);
export const useSnow = (): boolean => useContext(SnowContext);
