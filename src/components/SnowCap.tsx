// Snow that has settled (the New Year look, lib/season.ts): on the top edge of
// what it is put in (the message box, the avatar's balloon) or on the avatar's
// head, painted by lib/snow-paint.ts. Drawn once, and again on a resize or a
// theme; it takes no click and moves no layout.
import { useEffect, useRef } from "react";
import { SHAPES, type AgentShape } from "@/lib/agents";
import { useTheme } from "@/lib/theme";
import { useCanvasRestored } from "@/hooks/useCanvasRestored";
import { useDpr } from "@/hooks/useDpr";
import { useSnow } from "@/hooks/useSnow";
import { vnoise } from "@/lib/dot-pictures";
import { paintSettled, snowDepth } from "@/lib/snow-paint";

function sized(cv: HTMLCanvasElement, w: number, h: number, dpr: number): CanvasRenderingContext2D | null {
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = `${w}px`;
  cv.style.height = `${h}px`;
  return cv.getContext("2d");
}

/** px over the edge, and under it (the rounded corners, the shadow) */
const UP = 20;
const DOWN = 30;

/** Snow on the top edge of the positioned element it is in. `most`: how deep, px. */
export function SnowCap({ most = 14, seed = 11 }: { most?: number; seed?: number }) {
  const snow = useSnow();
  const dark = useTheme().resolved === "dark";
  const dpr = useDpr();
  const ref = useRef<HTMLCanvasElement>(null);
  const back = useCanvasRestored(ref, snow);
  useEffect(() => {
    const cv = ref.current;
    const box = cv?.parentElement;
    if (!cv || !box) return;
    let raf = 0;
    let drawn = "";
    const draw = () => {
      // the element's own size, not its box on screen: it may be growing in
      const w = box.offsetWidth;
      const h = box.offsetHeight;
      const style = getComputedStyle(box);
      const rad = Math.min(parseFloat(style.borderTopLeftRadius) || 0, h / 2);
      const key = `${w} ${rad}`;
      // a box that only grows downward keeps its snow
      if (!w || key === drawn) return;
      drawn = key;
      const c = sized(cv, w, UP + DOWN, dpr);
      if (!c) return;
      // laid out from inside the border
      cv.style.left = `${-parseFloat(style.borderLeftWidth) || 0}px`;
      cv.style.top = `${-UP - (parseFloat(style.borderTopWidth) || 0)}px`;
      const edge = (x: number) => {
        const d = Math.min(x, w - x);
        return d >= rad ? 0 : rad - Math.sqrt(Math.max(0, rad * rad - (rad - d) * (rad - d)));
      };
      paintSettled(c, w, UP + DOWN, dpr, (x) => {
        const deep = snowDepth(x, w, most, seed);
        return { y: UP + edge(x), deep, lip: 0.4 + deep * (0.08 + 0.32 * vnoise(x / 21 + seed, 9)) };
      }, dark, seed);
    };
    const again = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    };
    draw();
    const ro = new ResizeObserver(again);
    ro.observe(box);
    window.addEventListener("resize", again);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", again);
    };
  }, [snow, dark, dpr, most, seed, back]);
  if (!snow) return null;
  return <canvas ref={ref} aria-hidden data-snow-cap className="pointer-events-none absolute z-[1] block max-w-none" />;
}

/** Snow on a face's head, whatever its shape: its outline's top, found on the
 *  24-unit drawing. Goes inside the avatar's moving layers (`cap`), so it
 *  leans and breathes with the head. */
export function HeadSnow({ shape, size }: { shape: AgentShape; size: number }) {
  const snow = useSnow();
  const dark = useTheme().resolved === "dark";
  const dpr = useDpr();
  const ref = useRef<HTMLCanvasElement>(null);
  const back = useCanvasRestored(ref, snow);
  const pad = Math.round(size * 0.25);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const c = sized(cv, size, size + pad, dpr);
    if (!c || typeof Path2D === "undefined") return;
    const path = new Path2D(SHAPES[shape].d);
    // the outline's top, every quarter of its 24 units, or null past its sides
    const STEP = 0.25;
    const tops: (number | null)[] = [];
    for (let x = 0; x <= 24; x += STEP) {
      let y = 0;
      while (y < 24 && !c.isPointInPath(path, x, y)) y += STEP / 2;
      tops.push(y < 24 ? y : null);
    }
    const high = Math.min(...tops.map((y) => y ?? 24));
    // only where the head is nearly level: snow slides off its sides
    const on = tops.map((y) => y !== null && y - high < 24 * 0.2);
    const l = on.indexOf(true) * STEP;
    const r = on.lastIndexOf(true) * STEP;
    if (r - l < 1) return;
    const k = size / 24;
    paintSettled(c, size, size + pad, dpr, (px) => {
      const x = px / k;
      if (x <= l || x >= r) return null;
      const i = Math.floor(x / STEP);
      const a = tops[i];
      const b = tops[Math.min(tops.length - 1, i + 1)];
      if (a === null || b === null) return null;
      const f = (x - l) / (r - l);
      // deepest in the middle, one side a little more: a cap, not a stripe
      const dome = Math.pow(Math.sin(Math.PI * f), 0.62);
      return {
        y: pad + (a + (b - a) * (x / STEP - i)) * k,
        deep: size * dome * (0.15 + 0.022 * Math.sin(f * 7 + 1)),
        // its lower edge comes a little down over the head, uneven
        lip: size * dome * (0.055 + 0.028 * Math.sin(f * 10 + 0.6)),
      };
    }, dark, 3);
  }, [snow, dark, dpr, shape, size, pad, back]);
  if (!snow) return null;
  return <canvas ref={ref} aria-hidden data-snow-cap className="pointer-events-none absolute left-0 block max-w-none" style={{ top: -pad }} />;
}
