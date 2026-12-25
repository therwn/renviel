import { useLayoutEffect, useRef, type RefObject } from "react";
import { reducedMotion } from "@/lib/appearance";

/** how long another session's view takes to come in */
export const SWITCH_FADE_MS = 180;

/** Another session put on screen in the same view (a tab, a row, ⌃Tab)
 *  comes in with a short fade instead of in one frame (2026-12-08:
 *  the change was abrupt); the tabs' widths slide with it
 *  (SessionTabs). The first session a view shows just appears. */
export function useSwitchFade(ref: RefObject<HTMLElement | null>, id: string | undefined) {
  const shown = useRef(id);
  useLayoutEffect(() => {
    if (shown.current === id) return;
    shown.current = id;
    if (reducedMotion()) return;
    ref.current?.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: SWITCH_FADE_MS, easing: "ease-out" });
  }, [id, ref]);
}
