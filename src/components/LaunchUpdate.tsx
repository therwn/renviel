// The update an earlier run already saw installs by itself at the next launch
// (lib/update.ts `updateFound`), over the whole window (owner, 2026-12-01):
// a field of dots that a soft wave fills from the left as the download
// goes, a large rolling percent in the middle, one line under it. When it is
// full the dots gather into Renviel's mark, and the window starts again with
// that mark on screen (RelaunchCover stays away from the launch install, so
// the gathered mark isn't swapped for a smaller one). A failure says so here,
// with Try again and Continue (the card in the session list takes over). When
// the app stays (Continue, or the restart left for a click) the cover fades
// away over what it last showed (`upd-cover-out`) instead of going in one
// frame.
import { useEffect, useRef, useState } from "react";
import { useT } from "@/i18n";
import { dismissFailure, startInstall, UPDATE_NEEDS_OWNER, updateProgress, useEasedFill, useUpdate } from "@/lib/update";
import { reducedMotion } from "@/lib/appearance";
import { frameLoop, type FrameLoop } from "@/lib/frame-loop";
import { frontSeconds } from "@/lib/window-front";
import { DotBatch, alphaStep, loneInk } from "@/lib/dot-batch";
import { onMark } from "./RenvielMark";
import { PILL } from "./AgentCard";
import { RollingNumber } from "./UpdateCard";

/** frames a second while the field moves (it drew at the display's rate,
 *  60 or 120, before 2026-12-09) */
export const FIELD_FPS = 30;

/** How far the shown progress eases toward the real one in `dt` seconds:
 *  8 % of the gap per 60th of a second, as it did a frame at 60 Hz, whatever
 *  the frame rate (all of it under reduced motion). */
export function easeShown(shown: number, target: number, dt: number, still: boolean): number {
  if (still) return target;
  return shown + (target - shown) * (1 - Math.pow(0.92, Math.max(0, dt) * 60));
}

/** How far the dots have gathered into the mark (0–1), `ms` after it began:
 *  900 ms of motion, all of it at once under reduced motion. Clamped: an
 *  animation frame's time can come before the moment the gathering began
 *  (it is the display's refresh time), and a still field draws only the one
 *  frame, which must be the gathered one. */
export function gatherAt(gather: boolean, ms: number, still: boolean): number {
  if (!gather) return 0;
  if (still) return 1;
  return Math.min(1, Math.max(0, ms / 900));
}

/** a full dot (filled) and a faint one (still to fill), each alone in a cell
 *  of the field's lattice, as patterns that tile the canvas from its corner */
export interface FieldTiles {
  full: CanvasPattern;
  faint: CanvasPattern;
}

/** The field's two plain dots as tiles, drawn the way a dot was always drawn
 *  (its own path, an arc to 6.283, the alpha as is), so a run of them looks
 *  the same dot for dot. Null where the lattice's pitch isn't a whole number
 *  of bitmap px (a tile would land between pixels) or there's no canvas. */
export function fieldTiles(D: number, ink: string): FieldTiles | null {
  const pitch = 12 * D;
  if (!Number.isInteger(pitch) || typeof document === "undefined") return null;
  const tile = (a: number, r: number) => {
    const c = document.createElement("canvas");
    c.width = pitch;
    c.height = pitch;
    const g = c.getContext("2d");
    if (!g) return null;
    g.fillStyle = ink;
    g.globalAlpha = a;
    g.beginPath();
    g.arc(pitch / 2, pitch / 2, r, 0, 6.283);
    g.fill();
    return g.createPattern(c, "repeat");
  };
  const full = tile(0.5, 1.35 * D);
  const faint = tile(0.1, 0.9 * D);
  return full && faint ? { full, faint } : null;
}

/** One frame of the field in a `W`×`H` bitmap at `D` bitmap px per CSS px,
 *  in the canvas's fill colour: `t` seconds of the wave, `shown` the progress
 *  on screen (0–1), `e` how far the dots have gathered into the mark (0–1,
 *  eased). Measured 2026-12-09 in WKWebView at 1500×950, 2×, 30 fps: a path
 *  and a fill per dot (~9,900 dots) kept ~32 % of a core busy. Now the plain
 *  dots on either side of the wave, outside the calm middle, are runs of
 *  `tiles` (one rectangle each), and the rest (the wave, the middle, the
 *  gathering) are gathered in `batch` and drawn one fill per alpha
 *  (lib/dot-batch.ts). Without tiles every dot goes in the batch. */
export function drawField(
  g: CanvasRenderingContext2D,
  W: number,
  H: number,
  D: number,
  t: number,
  shown: number,
  e: number,
  still: boolean,
  batch: DotBatch,
  tiles: FieldTiles | null,
): void {
  g.clearRect(0, 0, W, H);
  const ink = g.fillStyle;
  const pitch = 12 * D;
  const cx = W / 2;
  const cy = H / 2;
  const S = (Math.min(W, H) * 0.3) / 24;
  const edge = shown * (W + 80 * D) - 40 * D;
  const plain = tiles && e === 0 ? tiles : null;
  batch.clear();
  for (let y = pitch / 2; y < H; y += pitch) {
    const wob = still ? 0 : Math.sin(y * 0.012 / D + t * 2.2) * 22 * D;
    // a run of plain dots in this row: its kind and where it starts
    let run: CanvasPattern | null = null;
    let from = 0;
    for (let x = pitch / 2; x < W + pitch; x += pitch) {
      const dd = edge - x + wob;
      if (plain) {
        const kind = x >= W ? null : dd > 0 ? plain.full : dd <= -70 * D ? plain.faint : null;
        // a plain dot only outside the calm middle (where calm is 1)
        const calmed = Math.hypot((x - cx) / (W * 0.22), (y - cy) / (H * 0.16)) < 1;
        const next = calmed ? null : kind;
        if (next !== run) {
          if (run) {
            g.fillStyle = run;
            g.fillRect(from, y - pitch / 2, x - pitch / 2 - from, pitch);
          }
          run = next;
          from = x - pitch / 2;
        }
        if (run) continue;
      }
      if (x >= W) break;
      let a = 0.1;
      let r = 0.9 * D;
      if (dd > 0) {
        a = 0.5;
        r = 1.35 * D;
      } else if (dd > -70 * D) {
        const k = 1 + dd / (70 * D);
        a = 0.1 + 0.6 * k * k;
        r = (0.9 + 1.1 * k * k) * D;
      }
      // the middle stays calm behind the number
      const fx = (x - cx) / (W * 0.22);
      const fy = (y - cy) / (H * 0.16);
      const calm = Math.min(1, Math.hypot(fx, fy));
      a *= 0.25 + 0.75 * calm;
      let px = x;
      let py = y;
      if (e > 0) {
        const on = onMark((x - cx) / S + 12, (y - cy) / S + 12);
        px = x + (cx - x) * e * 0.06;
        py = y + (cy - y) * e * 0.06;
        if (on) {
          a = a + (1 - a) * e;
          r = r + (2.4 * D - r) * e;
        } else a *= 1 - e;
      }
      if (a < 0.01) continue;
      // with the ink it had filled on its own (an arc to 6.283)
      batch.add(px, py, r, alphaStep(a * loneInk(r, 6.283)));
    }
  }
  g.fillStyle = ink;
  batch.draw(g, (A) => (g.globalAlpha = A / 255));
  g.globalAlpha = 1;
}

function Field({ progress, gather }: { progress: number; gather: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // `gathered`: a frame of the dots fully in the mark has been drawn
  const live = useRef({ p: progress, gather, at: 0, gathered: false });
  live.current.p = progress;
  if (gather && !live.current.gather) {
    live.current.at = performance.now();
    live.current.gathered = false;
  }
  live.current.gather = gather;
  const loopRef = useRef<FrameLoop | null>(null);
  useEffect(() => {
    const c = ref.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;
    // the wave's clock: the time the window was in front since the field came up
    const t0 = frontSeconds();
    let shown = 0;
    let last = -1;
    // the dots' colour (text-foreground), read again on a theme change only
    let ink = "";
    // the frame's dots, kept from frame to frame, and the plain dots' tiles
    // for this scale and colour
    const batch = new DotBatch(256, 16384);
    let tiles: FieldTiles | null = null;
    let tilesFor = "";
    const draw = (now: number) => {
      const D = Math.min(2, window.devicePixelRatio || 1);
      const W = Math.round(c.clientWidth * D);
      const H = Math.round(c.clientHeight * D);
      if (W && H && (c.width !== W || c.height !== H)) {
        c.width = W;
        c.height = H;
      }
      const still = reducedMotion();
      const t = frontSeconds(now) - t0;
      // the shown progress eases toward the real one, so the wave never jumps
      // (by the time since the last frame: a frame held while the window was
      // behind catches up at once)
      shown = easeShown(shown, live.current.p, last < 0 ? 1 / 60 : Math.min(1, (now - last) / 1000), still);
      last = now;
      const ee = gatherAt(live.current.gather, now - live.current.at, still);
      if (ee >= 1) live.current.gathered = true;
      const e = ee * ee * (3 - 2 * ee);
      if (!ink) ink = getComputedStyle(c).color;
      if (tilesFor !== `${D} ${ink}`) {
        tilesFor = `${D} ${ink}`;
        tiles = fieldTiles(D, ink);
      }
      g.fillStyle = ink;
      drawField(g, W, H, D, t, shown, e, still, batch, tiles);
    };
    // ≤ 30 fps while the window is in front; behind it, a frame only when the
    // download moves on (below), so the field still shows how far it is, and
    // the dots gathering into the mark play until a frame of them gathered
    // has been drawn (by the frames drawn, not the clock: a late frame would
    // leave them half way)
    const gathering = () => live.current.gather && !live.current.gathered;
    const loop = frameLoop({ fps: FIELD_FPS, moving: () => !reducedMotion(), draw, el: c, behind: gathering });
    loopRef.current = loop;
    // a new size: at once (the old bitmap would show stretched)
    const ro = new ResizeObserver(() => loop.redraw(true));
    ro.observe(c);
    const mo = new MutationObserver(() => {
      ink = "";
      loop.redraw(true);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => {
      loop.stop();
      loopRef.current = null;
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  // the download moved on or the dots gather: drawn even when the loop holds
  // (at most FIELD_FPS a second: the eased fill changes every display frame)
  useEffect(() => loopRef.current?.redraw(), [progress, gather]);
  return <canvas ref={ref} aria-hidden className="absolute inset-0 size-full text-foreground" />;
}

/** how long the cover may take to fade away if its animationend never comes
 *  (a hidden window runs no animations) */
export const COVER_OUT_FALLBACK_MS = 400;

/** what the cover shows, kept while it fades away */
type CoverView = { version: string; failed: boolean; gather: boolean; error: string | null };

export function LaunchUpdate() {
  const t = useT();
  const u = useUpdate();
  // eased: a fast download climbs instead of jumping (lib/update.ts)
  const p = useEasedFill(updateProgress(u.phase, u.got, u.total), reducedMotion());
  const on = u.auto && !!u.info && u.phase !== "idle" && u.phase !== "installed";
  // drawn until its way out ends: Continue hands the window to the card at
  // once (dismissFailure), and the cover fades over what it last showed
  const [shown, setShown] = useState(on);
  if (on && !shown) setShown(true);
  const view = useRef<CoverView | null>(null);
  if (on && u.info)
    view.current = {
      version: u.info.version,
      failed: u.phase === "failed",
      gather: u.phase === "installing" || u.phase === "restarting",
      error: u.error,
    };
  const leaving = shown && !on;
  useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(() => setShown(false), COVER_OUT_FALLBACK_MS);
    return () => window.clearTimeout(id);
  }, [leaving]);
  if (!shown || !view.current) return null;
  const { version, failed, gather, error } = view.current;
  const pct = Math.round(p * 100);
  return (
    <div
      className={leaving ? "upd-cover-out fixed inset-0 z-[250] bg-background text-foreground" : "upd-cover fixed inset-0 z-[250] bg-background text-foreground"}
      onAnimationEnd={(e) => leaving && e.target === e.currentTarget && e.animationName === "upd-cover-out" && setShown(false)}
      data-launch-update
      role="dialog"
      aria-modal
      aria-label={t("update.launch.title", { version })}
    >
      {!failed && <Field progress={p} gather={gather} />}
      <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
        {failed ? (
          <>
            <p className="text-title font-semibold tracking-tight">{t("update.launch.failed")}</p>
            <p className="mt-2 max-w-[38ch] text-body text-muted-foreground" title={error ?? undefined}>
              {t(error === UPDATE_NEEDS_OWNER ? "update.card.needsOwner" : "update.launch.failedLead")}
            </p>
            <div className="mt-5 flex gap-2">
              <button type="button" className={PILL.quiet} onClick={() => dismissFailure()}>
                {t("update.launch.skip")}
              </button>
              <button type="button" className={PILL.primary} onClick={() => void startInstall(true)} autoFocus>
                {t("update.launch.retry")}
              </button>
            </div>
          </>
        ) : (
          <div className={gather ? "opacity-0 transition-opacity duration-300" : "transition-opacity duration-300"}>
            <p
              className="upd-big font-semibold tabular-nums"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <RollingNumber value={pct} />
              <span className="upd-big-unit ml-1 align-top font-medium text-muted-foreground">%</span>
            </p>
            <p className="mt-3 text-label text-muted-foreground">{t("update.launch.title", { version })}</p>
            <p className="mt-1 max-w-[42ch] text-label text-muted-foreground/80">{t("update.launch.lead")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
