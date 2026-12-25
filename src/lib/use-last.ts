import { useRef } from "react";

/** The last non-null value, for a dialog or sheet whose content comes from
 *  the value that closes it (`open={!!request}`): Radix keeps the closing
 *  content on screen while it fades out (styles.css animate-out), and drawn
 *  from the null it showed an empty title, no buttons, or a blank transcript.
 *  Open with the live value, draw with this one. */
export function useLast<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(value ?? null);
  if (value != null) last.current = value;
  return last.current;
}
