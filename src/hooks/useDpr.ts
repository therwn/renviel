import { useEffect, useState } from "react";

/** The screen's pixel ratio, kept current: a window moved to another screen
 *  (or a zoom) changes it without a resize, and what is painted for the old
 *  one would stay blurred. */
export function useDpr(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const m = window.matchMedia(`(resolution: ${dpr}dppx), (-webkit-device-pixel-ratio: ${dpr})`);
    const read = () => setDpr(window.devicePixelRatio || 1);
    // it may have changed before this listened
    read();
    m.addEventListener("change", read);
    // …and where the query stays silent: at the latest when it is clicked there
    window.addEventListener("resize", read);
    window.addEventListener("focus", read);
    return () => {
      m.removeEventListener("change", read);
      window.removeEventListener("resize", read);
      window.removeEventListener("focus", read);
    };
  }, [dpr]);
  return dpr;
}
