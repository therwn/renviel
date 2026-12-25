// Renviel's mark, drawn from the app icon (assets/app-icon.png): a rounded
// hexagon, point up, with a four-pointed star cut out of its middle and thin
// slits up to the top and bottom points. `draw` draws the outline first and
// fills it after (the relaunch, the launch install's last moment).
// `onMark` tells whether a point of its 24-unit box is on the mark, for the
// dots that form it (LaunchUpdate). RelaunchCover is the whole window going
// quiet with the mark while Renviel starts again after an update.
import { useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { useUpdate } from "@/lib/update";

/** the outline: a hexagon of radius 9 round (12, 12) with corners rounded at 2.1 */
export const MARK_HEX = (() => {
  const R = 9;
  const r = 2.1;
  const pts: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const t = (Math.PI / 180) * (60 * k - 90);
    pts.push([12 + R * Math.cos(t), 12 + R * Math.sin(t)]);
  }
  let d = "";
  for (let i = 0; i < 6; i++) {
    const p0 = pts[(i + 5) % 6];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % 6];
    const v1 = [p0[0] - p1[0], p0[1] - p1[1]];
    const v2 = [p2[0] - p1[0], p2[1] - p1[1]];
    const l1 = Math.hypot(v1[0], v1[1]);
    const l2 = Math.hypot(v2[0], v2[1]);
    const ang = Math.acos((v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2));
    const tl = r / Math.tan(ang / 2);
    const a = [p1[0] + (v1[0] / l1) * tl, p1[1] + (v1[1] / l1) * tl];
    const b = [p1[0] + (v2[0] / l2) * tl, p1[1] + (v2[1] / l2) * tl];
    d += `${i ? "L" : "M"}${a[0].toFixed(2)} ${a[1].toFixed(2)}A${r} ${r} 0 0 1 ${b[0].toFixed(2)} ${b[1].toFixed(2)}`;
  }
  return `${d}Z`;
})();
export const MARK_STAR = "M12 7.4Q12.85 11.15 16 12Q12.85 12.85 12 16.6Q11.15 12.85 8 12Q11.15 11.15 12 7.4Z";

/** Is (x, y), in the mark's 24-unit box, on the mark? (the hexagon less the
 *  star and the two slits) */
export function onMark(x: number, y: number): boolean {
  const dx = Math.abs(x - 12);
  const dy = Math.abs(y - 12);
  const R = 8.6;
  if (dx > (R * Math.sqrt(3)) / 2 || dy > R - dx / Math.sqrt(3)) return false;
  if (dx < 0.65 && dy > 3.6) return false;
  if (Math.pow(dx / 4.1, 0.62) + Math.pow(dy / 4.7, 0.62) <= 1) return false;
  return true;
}

export function RenvielMark({ size = 24, draw = false, className }: { size?: number; draw?: boolean; className?: string }) {
  const id = `rvm${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={cn("overflow-visible", className)} aria-hidden>
      <defs>
        <mask id={id}>
          <rect width="24" height="24" fill="#fff" />
          <path d={MARK_STAR} fill="#000" />
          <rect x="11.45" y="0" width="1.1" height="8.2" fill="#000" />
          <rect x="11.45" y="15.8" width="1.1" height="8.2" fill="#000" />
        </mask>
      </defs>
      {draw && <path className="rv-mark-line" d={MARK_HEX} />}
      <path className={draw ? "rv-mark-fill" : undefined} fill={draw ? undefined : "currentColor"} d={MARK_HEX} mask={`url(#${id})`} />
    </svg>
  );
}

/** how long the cover may take to fade away if its animationend never comes */
const RELAUNCH_OUT_FALLBACK_MS = 400;

/** The window going quiet before the relaunch: the background, the mark
 *  drawing itself in the middle (lib/update.ts waits RELAUNCH_MS for it).
 *  Not for the launch install (`auto`): LaunchUpdate's dots have gathered
 *  into the big mark there, and stay till the window goes. A relaunch that
 *  doesn't happen (it failed, or Windows' installer failed after
 *  `update-restarting`) lets the window back with a fade. */
export function RelaunchCover() {
  const u = useUpdate();
  const on = u.phase === "restarting" && !u.auto;
  const [shown, setShown] = useState(on);
  if (on && !shown) setShown(true);
  const leaving = shown && !on;
  useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(() => setShown(false), RELAUNCH_OUT_FALLBACK_MS);
    return () => window.clearTimeout(id);
  }, [leaving]);
  if (!shown) return null;
  return (
    <div
      className={cn("fixed inset-0 z-[300] grid place-items-center bg-background text-foreground", leaving ? "upd-cover-out" : "upd-cover")}
      onAnimationEnd={(e) => leaving && e.target === e.currentTarget && e.animationName === "upd-cover-out" && setShown(false)}
      data-relaunch-cover
    >
      <RenvielMark size={46} draw />
    </div>
  );
}
