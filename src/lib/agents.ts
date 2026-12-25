// Faces, and the few voices that use them (2026-12-02: a single voice,
// plus Duo). Until then 19 named
// suggestion agents each had a topic; only 8 ever spoke and all learned the
// same three things. Now:
//  - the person's own avatar (lib/my-avatar.ts) is the app's one voice: an
//    optional suggestion — compact, a recap, a project check, notes from a
//    long session (2026-12-09), a task an
//    agent proposed, a message from another session — comes from it;
//  - what guards something (a permission, a usage limit, a folder's trust) is
//    a plain card with no face;
//  - Duo stays: a second opinion really is another account's model.
// A face is one of sixteen flat shapes drawn from the mark's geometry and two
// eyes (2026-11-26; eight more on 2026-12-02 for a wider
// choice, picked from 24 candidates by their 18 px silhouettes), in a colour
// of the person's: a hue and a saturation, the theme setting the lightness.
// Pure: AgentAvatar.tsx draws and moves them.

/** What a suggestion is about: what the person's answers are remembered
 *  under (lib/agent-memory.ts) and what its card's chip says. */
export type SuggestTopic = "context" | "reminders" | "checks" | "brief" | "notes" | "automations" | "handoff" | "usage" | "security" | "second";

/** the suggestions that may wait or be turned off (the rest guard something
 *  or bring what was asked for, and always show) */
export const OPTIONAL_TOPICS = ["context", "reminders", "checks", "brief", "notes"] as const satisfies readonly SuggestTopic[];

/** the sixteen shapes a face can have */
export type AgentShape =
  | "circle"
  | "squircle"
  | "capsule"
  | "hex"
  | "diamond"
  | "pebble"
  | "drop"
  | "cloud"
  | "tall"
  | "triangle"
  | "shield"
  | "slant"
  | "leaf"
  | "bean"
  | "mochi"
  | "bubble";

/** a face: AgentAvatar draws it (the person's avatar, Duo) */
export interface Face {
  shape: AgentShape;
  /** HSL hue */
  hue: number;
  /** HSL saturation: 0 for a grey face */
  sat: number;
}

/** the second opinion's own voice: the review another account gives */
export const DUO: Face & { name: string } = { name: "Duo", shape: "capsule", hue: 330, sat: 80 };

// ---- the shapes: a 24-unit box, one corner radius, flat fills -------------

const r2 = (x: number) => Math.round(x * 100) / 100;

/** a polygon with every corner rounded by `r` (arcs tangent to both edges) */
export function roundedPoly(pts: [number, number][], r: number): string {
  const n = pts.length;
  let d = "";
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2] = [pts[(i - 1 + n) % n], pts[i], pts[(i + 1) % n]];
    const v1 = [p0[0] - p1[0], p0[1] - p1[1]];
    const v2 = [p2[0] - p1[0], p2[1] - p1[1]];
    const l1 = Math.hypot(v1[0], v1[1]);
    const l2 = Math.hypot(v2[0], v2[1]);
    const ang = Math.acos((v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2));
    const t = Math.min(r / Math.tan(ang / 2), l1 / 2, l2 / 2);
    const rr = t * Math.tan(ang / 2);
    const a = [p1[0] + (v1[0] / l1) * t, p1[1] + (v1[1] / l1) * t];
    const b = [p1[0] + (v2[0] / l2) * t, p1[1] + (v2[1] / l2) * t];
    const sweep = v1[0] * v2[1] - v1[1] * v2[0] < 0 ? 1 : 0;
    d += `${i ? "L" : "M"}${r2(a[0])} ${r2(a[1])}A${r2(rr)} ${r2(rr)} 0 0 ${sweep} ${r2(b[0])} ${r2(b[1])}`;
  }
  return `${d}Z`;
}

/** a superellipse |x/a|^n + |y/b|^n = 1 (the soft square) */
function superellipse(cx: number, cy: number, a: number, b: number, n: number): string {
  let d = "";
  for (let k = 0; k <= 64; k++) {
    const t = (k / 64) * 2 * Math.PI;
    const [c, s] = [Math.cos(t), Math.sin(t)];
    d += `${k ? "L" : "M"}${r2(cx + a * Math.sign(c) * Math.abs(c) ** (2 / n))} ${r2(cy + b * Math.sign(s) * Math.abs(s) ** (2 / n))}`;
  }
  return `${d}Z`;
}

const hexPts = (cx: number, cy: number, rad: number): [number, number][] =>
  Array.from({ length: 6 }, (_, k) => {
    const t = (Math.PI / 180) * (60 * k - 90);
    return [cx + rad * Math.cos(t), cy + rad * Math.sin(t)] as [number, number];
  });

/** the corner radius the shapes share (the mark's corners, scaled) */
const R = 5.2;

export interface ShapeGeometry {
  /** the outline in a 24-unit box */
  d: string;
  /** the eyes' centre height and half spacing: the shape's visual centre */
  ey: number;
  ex: number;
  /** a point on its upper right edge: the state dot and the thought dots sit there */
  at: [number, number];
}

/** The sixteen shapes. The hexagon is the mark's own outline; the straight
 *  ones share its corner radius, the soft ones are drawn curves. Each was
 *  measured (scratch scripts, 2026-12-02): inside the box, an area of
 *  ~250–330 like the circle's 314, the eyes ≥ 2.2 units from the edge, `at`
 *  on the outline, and no two alike at 18 px (coverage IoU ≤ 0.85). */
export const SHAPES: Record<AgentShape, ShapeGeometry> = {
  circle: { d: "M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20Z", ey: 11.6, ex: 3.4, at: [19.1, 4.9] },
  squircle: { d: superellipse(12, 12, 10, 10, 4.2), ey: 11.6, ex: 3.6, at: [20.3, 3.7] },
  capsule: { d: roundedPoly([[2, 5.5], [22, 5.5], [22, 18.5], [2, 18.5]], 6.5), ey: 12, ex: 3.8, at: [19.8, 7.2] },
  hex: { d: roundedPoly(hexPts(12, 12, 11), R * 0.62), ey: 11.8, ex: 3.4, at: [18.4, 4.7] },
  diamond: { d: roundedPoly([[12, 0], [24, 12], [12, 24], [0, 12]], R * 0.85), ey: 12.2, ex: 3, at: [17.5, 6.3] },
  pebble: { d: roundedPoly([[3.2, 6.2], [17.8, 3.2], [21.6, 17.4], [5.6, 20.8]], R), ey: 12.4, ex: 3.4, at: [17.2, 4.1] },
  drop: { d: "M12 1.6C12 1.6 3 10.2 3 14.6a9 9 0 0 0 18 0C21 10.2 12 1.6 12 1.6Z", ey: 15, ex: 3.3, at: [16.3, 7.4] },
  cloud: { d: "M7.2 20.4a5.2 5.2 0 0 1-1-10.3A6.4 6.4 0 0 1 18.1 8.4a5.9 5.9 0 0 1-.6 12Z", ey: 14.4, ex: 3.4, at: [17.2, 4.6] },
  // the soft square stood upright, the capsule's tall partner
  tall: { d: superellipse(12, 12, 8.4, 10.8, 3.6), ey: 11.2, ex: 3.2, at: [19.38, 3.82] },
  triangle: { d: roundedPoly([[12, -2.71], [26.44, 22.29], [-2.44, 22.29]], R * 0.85), ey: 13.6, ex: 3, at: [17.97, 7.63] },
  shield: { d: roundedPoly([[2.6, 2.6], [21.4, 2.6], [21.4, 12.4], [12, 24.4], [2.6, 12.4]], R), ey: 10.6, ex: 3.4, at: [19.19, 3.41] },
  slant: { d: roundedPoly([[6.4, 3], [22.8, 3], [17.6, 21], [1.2, 21]], R * 0.85), ey: 11.8, ex: 3.4, at: [19.77, 4.03] },
  // a square with two big round corners on one diagonal
  leaf: { d: "M5.4 2.6L10.2 2.6A11.2 11.2 0 0 1 21.4 13.8L21.4 18.6A2.8 2.8 0 0 1 18.6 21.4L13.8 21.4A11.2 11.2 0 0 1 2.6 10.2L2.6 5.4A2.8 2.8 0 0 1 5.4 2.6Z", ey: 11.8, ex: 3.4, at: [18, 5.8] },
  bean: {
    d: "M10 4.86C10.95 4.59 11.93 4.35 13 4.21C14.07 4.06 15.25 4.01 16.5 4.21C17.76 4.41 19.09 4.88 20.15 5.76C21.21 6.64 21.9 7.91 22.28 9.25C22.66 10.58 22.75 12.03 22.3 13.33C21.84 14.63 20.92 15.74 19.84 16.47C18.77 17.2 17.55 17.55 16.48 17.69C15.41 17.83 14.53 17.8 13.77 18.01C13 18.23 12.27 18.73 11.29 19.18C10.31 19.63 9.09 19.98 7.79 19.92C6.49 19.87 5.12 19.43 4.05 18.57C2.97 17.7 2.28 16.43 1.9 15.09C1.52 13.76 1.43 12.31 1.86 11C2.3 9.7 3.17 8.59 4.13 7.76C5.09 6.93 6.11 6.34 7.1 5.9C8.08 5.45 9.04 5.14 10 4.86Z",
    ey: 11.9,
    ex: 3.4,
    at: [18.9, 5],
  },
  // a soft dome on a flat, wide base
  mochi: {
    d: "M12 3.9C13.21 3.9 14.43 4.02 15.64 4.37C16.85 4.72 18.06 5.3 19.12 6.16C20.18 7.02 21.07 8.15 21.67 9.43C22.26 10.71 22.54 12.11 22.6 13.5C22.69 14.89 22.92 16.4 22.33 17.67C21.74 18.95 20.05 19.6 18.58 19.84C17.11 20.07 15.88 20.08 14.84 20.09C13.79 20.1 12.9 20.1 12 20.1C11.1 20.1 10.21 20.1 9.16 20.09C8.12 20.08 6.89 20.07 5.42 19.84C3.95 19.6 2.26 18.95 1.67 17.67C1.08 16.4 1.31 14.89 1.4 13.5C1.46 12.11 1.74 10.71 2.33 9.43C2.93 8.15 3.82 7.02 4.88 6.16C5.94 5.3 7.15 4.72 8.36 4.37C9.57 4.02 10.79 3.9 12 3.9Z",
    ey: 12.1,
    ex: 3.6,
    at: [18.4, 5.7],
  },
  // a rounded square whose lower left corner becomes a short tail
  bubble: { d: "M2.51 9.07A5.9 5.9 0 0 1 8.4 2.8L16 2.8A5.9 5.9 0 0 1 21.9 8.7L21.9 12.2A5.9 5.9 0 0 1 16.2 18.1L10.03 18.3A2 2 0 0 0 8.51 19.09L6 22.41A1.5 1.5 0 0 1 3.3 21.59Z", ey: 10.8, ex: 3.6, at: [19.1, 3.6] },
};

/** the order the picker shows them in: similar outlines side by side */
export const SHAPE_ORDER: readonly AgentShape[] = [
  "circle",
  "squircle",
  "tall",
  "capsule",
  "hex",
  "triangle",
  "shield",
  "diamond",
  "slant",
  "pebble",
  "leaf",
  "bean",
  "mochi",
  "cloud",
  "drop",
  "bubble",
];

// ---- colours: a hue and a saturation; the theme sets the lightness ------
//
// 2026-12-02: ready swatches plus one the person mixes. A colour is stored
// as {hue, sat} only: the fill starts at today's 64 % (dark) / 56 % (light)
// lightness and moves only as far as it must so that, over every hue × sat
// (measured, src/agents.test.ts sweeps it), the eyes read at 3:1 on the fill
// and the fill at 3:1 on the surfaces a face sits on — the lightest dark one
// (the Settings stage, #1C1C1C) and the darkest light one (the rail, #F8F8F8).
// A full colour can't do both on both themes; a hex field would come back
// changed on the light theme, so there is none.

const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** CSS hsl() → sRGB channels 0..1 */
export function hslRgb(h: number, s: number, l: number): [number, number, number] {
  const sat = s / 100;
  const li = l / 100;
  const a = sat * Math.min(li, 1 - li);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return li - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
/** WCAG relative luminance of hsl(h s l) */
export function hslLum(h: number, s: number, l: number): number {
  const [r, g, b] = hslRgb(h, s, l);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
/** the HSL lightness nearest `l0` whose luminance is within [lo, hi] (it rises with L), to 0.1 */
function lightIn(h: number, s: number, l0: number, lo: number, hi: number): number {
  const y = hslLum(h, s, l0);
  if (y >= lo && y <= hi) return l0;
  const up = y < lo;
  let [a, b] = up ? [l0, 100] : [0, l0];
  const target = up ? lo : hi;
  for (let i = 0; i < 24; i++) {
    const m = (a + b) / 2;
    if (hslLum(h, s, m) < target) a = m;
    else b = m;
  }
  return up ? Math.ceil(b * 10) / 10 : Math.floor(a * 10) / 10;
}
/** the luminance that has `ratio` over / under `y` */
const need = (ratio: number, y: number) => ratio * (y + 0.05) - 0.05;
const allow = (ratio: number, y: number) => (y + 0.05) / ratio - 0.05;

/** the surfaces of the default palette a face sits on */
const SURFACE = { darkY: 0.01161, lightY: 0.93869 } as const;
/** 3:1 both, with room for 8-bit rounding */
export const MIN_EYE = 3.15;
export const MIN_FILL = 3.1;

/** the eyes' saturation: 35 % at the palette's 80, less for a quiet tone */
export const eyeSat = (s: number) => (s === 0 ? 0 : Math.min(35, Math.max(10, s * 0.45)));

const memo = new Map<string, { dark: number; light: number }>();
/** the fill's lightness on each theme */
export function fillL(f: Pick<Face, "hue" | "sat">): { dark: number; light: number } {
  const key = `${f.hue}/${f.sat}`;
  let v = memo.get(key);
  if (!v) {
    const eyeLo = need(MIN_EYE, hslLum(f.hue, eyeSat(f.sat), 10));
    v = {
      dark: lightIn(f.hue, f.sat, 64, Math.max(eyeLo, need(MIN_FILL, SURFACE.darkY)), 1),
      light: lightIn(f.hue, f.sat, 56, eyeLo, allow(MIN_FILL, SURFACE.lightY)),
    };
    memo.set(key, v);
  }
  return v;
}

/** AgentAvatar's colours: the fill on each theme and the eyes (CSS picks the fill) */
export function faceInk(f: Pick<Face, "hue" | "sat">): Record<"--c" | "--c-light" | "--eye", string> {
  const L = fillL(f);
  return { "--c": `hsl(${f.hue} ${f.sat}% ${L.dark}%)`, "--c-light": `hsl(${f.hue} ${f.sat}% ${L.light}%)`, "--eye": `hsl(${f.hue} ${eyeSat(f.sat)}% 10%)` };
}

/** the WCAG contrast of two luminances (tests) */
export const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
export const SURFACES = SURFACE;
