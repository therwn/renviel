// A dialog an AGENT raises (computer use, a picture, a new host in the agent's
// browser) can open while the person is typing in the message box: the next
// Enter or Space would answer it. Such dialogs start with the refusing button
// focused, and for a moment after they open those two keys do nothing
// (approval cards already avoid taking focus).
import { useEffect, useRef } from "react";
import type React from "react";

/** how long after opening Enter / Space are ignored, in ms */
export const EARLY_KEY_MS = 500;

/** Is this key press too soon after the dialog opened to be an answer? */
export function swallowEarlyKey(key: string, elapsedMs: number): boolean {
  return elapsedMs < EARLY_KEY_MS && (key === "Enter" || key === " " || key === "Spacebar");
}

/** Capture handlers for a dialog's content: Enter / Space in the first
 *  EARLY_KEY_MS after `shown` (the question on screen, null when none) turns
 *  into a new question reach no button. */
export function useEarlyKeyGuard(shown: unknown): {
  onKeyDownCapture: (e: React.KeyboardEvent) => void;
  onKeyUpCapture: (e: React.KeyboardEvent) => void;
} {
  const opened = useRef(0);
  useEffect(() => {
    if (shown) opened.current = performance.now();
  }, [shown]);
  const guard = (e: React.KeyboardEvent) => {
    if (swallowEarlyKey(e.key, performance.now() - opened.current)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  return { onKeyDownCapture: guard, onKeyUpCapture: guard };
}
