import { useInsertionEffect, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { useT } from "../i18n";

// Renviel mark as dot matrices — two hexagon halves split by a channel that
// opens into the 4-pointed star. LARGE (18×18) is sampled from the real
// icon (src-tauri/icons) so the star reads clearly; SMALL (12×12) keeps the
// silhouette legible at 12–24px with a deliberately widened star.
const GRID_LG = [
  "000000110011000000",
  "000011110011110000",
  "000111110011111000",
  "011111110011111110",
  "111111110011111111",
  "111111110011111111",
  "111111110011111111",
  "111111100001111111",
  "111110000000011111",
  "111110000000011111",
  "111111100001111111",
  "111111110011111111",
  "111111110011111111",
  "111111110011111111",
  "011111110011111110",
  "000111110011111000",
  "000011110011110000",
  "000000110011000000",
];
const GRID_SM = [
  "000010010000",
  "001110011100",
  "011110011110",
  "111110011111",
  "111100001111",
  "110000000011",
  "110000000011",
  "111100001111",
  "111110011111",
  "011110011110",
  "001110011100",
  "000010010000",
];

type Variant = "think" | "work";
type Grid = "lg" | "sm";
const GRIDS: Record<Grid, string[]> = { lg: GRID_LG, sm: GRID_SM };

function cellsOf(grid: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (let y = 0; y < grid.length; y++)
    for (let x = 0; x < grid.length; x++) if (grid[y][x] === "1") out.push([x, y]);
  return out;
}

/** Dots bucketed into wave groups. Each group is ONE <path> animated as a
 *  unit, so the whole mark is a handful of animated nodes, not ~200.
 *  - think: concentric rings from the exact centre (calm radial ripple)
 *  - work:  diagonal sweep top-left → bottom-right (a busier "scan") */
function groups(grid: string[], variant: Variant): [number, number][][] {
  const c = (grid.length - 1) / 2;
  const key =
    variant === "think"
      ? (x: number, y: number) => Math.round(Math.hypot(x - c, y - c))
      : (x: number, y: number) => Math.round((x + y) / 2);
  const out: [number, number][][] = [];
  for (const [x, y] of cellsOf(grid)) (out[key(x, y)] ??= []).push([x, y]);
  return out.filter(Boolean);
}

// one path of circles per group (arc pairs) — viewBox units = cells
const pathFor = (dots: [number, number][], r: number) =>
  dots
    .map(
      ([x, y]) =>
        `M${x + 0.5 - r} ${y + 0.5}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`,
    )
    .join("");
// path strings are static per (grid, variant, dot radius) — build once
const PATHS = new Map<string, string[]>();
const pathsFor = (grid: Grid, variant: Variant, r: number) => {
  const k = `${grid}:${variant}:${r}`;
  let v = PATHS.get(k);
  if (!v) PATHS.set(k, (v = groups(GRIDS[grid], variant).map((g) => pathFor(g, r))));
  return v;
};

// Styles live with the component (global styles.css is owned elsewhere).
// Opacity-only keyframes on a handful of SVG groups: no layout, no per-frame
// JS/React work, tiny paint area.
const CSS = `
.dmx{display:inline-block;flex-shrink:0;vertical-align:middle;line-height:0}
.dmx>svg{display:block;width:100%;height:100%;overflow:visible}
.dmx-g{opacity:var(--dmx-lo);animation:dmx-wave var(--dmx-dur) cubic-bezier(.45,0,.55,1) infinite both}
@keyframes dmx-wave{0%,100%{opacity:var(--dmx-lo)}30%{opacity:1}60%{opacity:var(--dmx-lo)}}
.dmx[data-mode=once] .dmx-g{opacity:1;animation:dmx-reveal .7s cubic-bezier(.2,.7,.2,1) both}
@keyframes dmx-reveal{from{opacity:0}to{opacity:1}}
@keyframes dmx-breathe{0%,100%{opacity:.5}50%{opacity:1}}
:root[data-motion=reduce] .dmx .dmx-g,:root[data-motion=reduce] .dmx[data-mode=once] .dmx-g{animation:none;opacity:1}
:root[data-motion=reduce] .dmx[data-mode=loop]>svg{animation:dmx-breathe 3.2s ease-in-out infinite}`;
const STYLE_ID = "dmx-loader-styles";

export default function DotMatrixLoader({
  size = 44,
  className,
  variant = "think",
  once = false,
  label,
}: {
  size?: number;
  className?: string;
  /** "think" = radial ripple (default), "work" = diagonal scan, e.g. while a
   *  tool runs */
  variant?: Variant;
  /** play a one-shot centre-out reveal then rest fully lit (logo use —
   *  no idle animation cost) */
  once?: boolean;
  /** accessible status text; defaults to "Working…". Pass "" to render the
   *  mark as purely decorative (aria-hidden, no live region). */
  label?: string;
}) {
  const t = useT();
  useInsertionEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }, []);

  // ≥40px: the 18×18 logo sample (star clearly visible); smaller: the
  // 12×12 mark with fatter dots. The floor opacity stays high enough that
  // the silhouette — and the star cut out of it — never dissolves mid-wave.
  const grid: Grid = size >= 40 ? "lg" : "sm";
  const n = GRIDS[grid].length;
  const small = size <= 20;
  const r = grid === "lg" ? 0.34 : small ? 0.42 : 0.38;
  const dur = variant === "work" ? 1500 : 2600;
  const paths = pathsFor(grid, variant, r);
  const step = dur / (paths.length + 3);
  const text = label ?? t("shell.loading");
  const decorative = text === "";

  return (
    <span
      role={decorative ? undefined : "status"}
      aria-hidden={decorative || undefined}
      data-mode={once ? "once" : "loop"}
      className={cn("dmx text-foreground", className)}
      style={
        {
          width: size,
          height: size,
          "--dmx-dur": `${dur}ms`,
          "--dmx-lo": small ? 0.45 : 0.38,
        } as CSSProperties
      }
    >
      <svg viewBox={`0 0 ${n} ${n}`} aria-hidden focusable="false">
        {paths.map((d, i) => (
          <path
            key={i}
            className="dmx-g"
            fill="currentColor"
            d={d}
            style={{
              // loop: negative delays start mid-wave (no dead first beat);
              // once: positive delays so rings light up centre-outward
              animationDelay: once
                ? `${i * 70}ms`
                : `${Math.round(i * step - dur)}ms`,
            }}
          />
        ))}
      </svg>
      {!decorative && <span className="sr-only">{text}</span>}
    </span>
  );
}
