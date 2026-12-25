import { useLayoutEffect, type RefObject } from "react";

/** Does this engine size a textarea to its content by itself (`field-sizing:
 *  content`: Chromium 123+, Safari 26+)? WKWebView before macOS 26 doesn't:
 *  the composer stayed two rows tall with a scrollbar inside. */
export function sizesItself(): boolean {
  try {
    return typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
  } catch {
    return false;
  }
}

/** The height a textarea needs for `scrollHeight` of content, within its
 *  CSS min / max (px; max 0 = none). */
export function grownHeight(scrollHeight: number, min: number, max: number): number {
  const h = Math.max(scrollHeight, min);
  return max > 0 ? Math.min(h, max) : h;
}

/** JS fallback for `field-sizing: content`: grows the first textarea under
 *  `root` with `value`. Does nothing where CSS already does it. */
export function useAutoGrow(root: RefObject<HTMLElement | null>, value: string) {
  useLayoutEffect(() => {
    if (sizesItself()) return;
    const ta = root.current?.querySelector("textarea");
    if (!ta) return;
    const cs = getComputedStyle(ta);
    ta.style.height = "auto";
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const max = parseFloat(cs.maxHeight);
    ta.style.height = `${grownHeight(ta.scrollHeight + border, parseFloat(cs.minHeight) || 0, Number.isFinite(max) ? max : 0)}px`;
  }, [root, value]);
}
