// Settings → Appearance beyond light / dark: a ready-made palette, an accent
// colour, a code (and terminal) theme, the code font, the chat column's width
// and text size, and an in-app "reduce motion". Everything here becomes CSS
// custom properties set on <html> (inline, so they win over styles.css's
// :root / .dark tokens) and a few data attributes. The values are data in this
// file so `appearance.test.ts` can hold each one to the app's rules: opaque
// text colours, the sidebar / panel / chat surfaces kept apart, and enough
// contrast for text, the accent and code.
//
// Every window of the app (main, session windows, tray, island) loads
// index.html, whose pre-paint script applies the cached result before the
// first frame; `installAppearance` (main.tsx) keeps it current in each window.

import type { Settings } from "../api";
import { installWindowFront } from "./window-front";

export type Rgb = readonly [number, number, number];

export interface Appearance {
  palette: PaletteId;
  accent: AccentId;
  /** "system" follows the OS's reduced-motion setting; "reduce" stills the app regardless */
  motion: "system" | "reduce";
  chat_width: ChatWidth;
  /** text size of the chat transcript and composer, a factor of the default */
  chat_text: number;
  /** "auto" = the palette's own code theme when it has one, else the app's */
  code_theme: CodeThemeId;
  code_font: CodeFontId;
  code_ligatures: boolean;
  /** the background behind the app, made of dots (owner, 2026-11-30; since
   *  2026-12-07 "Backgrounds": scenes and kinds the person tunes; lib/dot-pictures.ts) */
  /** the New Year look over the background (lib/season.ts), and the day it goes */
  season: "" | "snow";
  season_until: string;
  bg_picture: BgPicture;
  /** the background the switch turns back on: the last one picked, "" = none
   *  yet ("none" is the switch's off, not a tile; owner, 2026-12-08) */
  bg_last: Exclude<BgPicture, "none"> | "";
  bg_start: boolean;
  bg_chat: boolean;
  bg_ground: boolean;
  bg_color: "mono" | "tint" | "full";
  bg_tint: number;
  bg_pitch: number;
  bg_size: number;
  bg_amount: number;
  bg_motion: "still" | "slow" | "lively";
  /** the gradient: straight (along an angle) or round (from a centre), its two hues */
  bg_grad_shape: "linear" | "radial";
  bg_grad_angle: number;
  bg_grad_x: number;
  bg_grad_y: number;
  bg_grad_from: number;
  bg_grad_to: number;
  /** lines, a grid or contours; dots between two lines; the lines' direction */
  bg_lines_kind: "lines" | "grid" | "contours";
  bg_lines_gap: number;
  bg_lines_angle: number;
  /** film grain (flickers) or paper (still); the share of dots lit */
  bg_grain_kind: "film" | "paper";
  bg_grain_density: number;
  /** your own picture: a small JPEG/PNG/WebP data URL made in lib/bg-image.ts
   *  ("" = none chosen yet); its contrast; bright parts small dots */
  bg_image: string;
  bg_image_contrast: number;
  bg_image_invert: boolean;
}

/** "none", the kinds the person tunes, then the scenes (an id stored before
 *  2026-12-07 loads unchanged) */
export const BG_PICTURES = ["none", "gradient", "lines", "grain", "image", "mountains", "sunset", "night", "waves", "nebula", "dunes", "flow"] as const;
export type BgPicture = (typeof BG_PICTURES)[number];
export const BG_TINTS = [200, 150, 28, 330, 262, 46] as const;

export const PALETTE_IDS = ["default", "contrast", "oled", "warm", "nord", "catppuccin", "solarized"] as const;
export type PaletteId = (typeof PALETTE_IDS)[number];
/** in the order the swatches show: the two that follow something, then round the colour wheel */
export const ACCENT_IDS = [
  "default",
  "system",
  "rose",
  "red",
  "orange",
  "amber",
  "green",
  "mint",
  "teal",
  "sky",
  "blue",
  "indigo",
  "violet",
  "fuchsia",
  "pink",
] as const;
export type AccentId = (typeof ACCENT_IDS)[number];
export const CODE_THEME_IDS = ["auto", "app", "github", "one", "solarized", "nord", "catppuccin"] as const;
export type CodeThemeId = (typeof CODE_THEME_IDS)[number];
export const CHAT_WIDTHS = ["narrow", "medium", "wide", "full"] as const;
export type ChatWidth = (typeof CHAT_WIDTHS)[number];
export const CHAT_TEXT_SIZES = [0.9, 1, 1.1, 1.2, 1.3] as const;

export const CHAT_MAX: Record<ChatWidth, string> = {
  narrow: "44rem",
  medium: "56rem", // max-w-4xl, what the chat always had
  wide: "72rem",
  full: "none",
};

export const DEFAULT_APPEARANCE: Appearance = {
  palette: "default",
  accent: "default",
  motion: "system",
  chat_width: "medium",
  chat_text: 1,
  code_theme: "auto",
  code_font: "system",
  code_ligatures: true,
  season: "",
  season_until: "",
  bg_picture: "none",
  bg_last: "",
  bg_start: true,
  bg_chat: false,
  bg_ground: true,
  // owner, 2026-11-30: one colour, 1px dots 6px apart, at 25 %, lively
  bg_color: "tint",
  bg_tint: 200,
  bg_pitch: 6,
  bg_size: 1,
  bg_amount: 0.25,
  bg_motion: "lively",
  bg_grad_shape: "linear",
  bg_grad_angle: 135,
  bg_grad_x: 0.5,
  bg_grad_y: 0.35,
  bg_grad_from: 200,
  bg_grad_to: 330,
  bg_lines_kind: "grid",
  bg_lines_gap: 8,
  bg_lines_angle: 0,
  bg_grain_kind: "film",
  bg_grain_density: 0.45,
  bg_image: "",
  bg_image_contrast: 1.2,
  bg_image_invert: false,
};

/** your own background picture as kept in the settings: at most this many
 *  characters (appearance.rs `BG_IMAGE_STORED_MAX` says the same) */
export const BG_IMAGE_MAX_CHARS = 98_304;
const STORED_IMAGE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
/** a stored picture Renviel made itself: a small base64 JPEG / PNG / WebP data
 *  URL, nothing else (no path, no address: it never loads from anywhere) */
export const isStoredBgImage = (v: unknown): v is string => typeof v === "string" && v.length <= BG_IMAGE_MAX_CHARS && STORED_IMAGE.test(v);

const inRange = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);

const oneOf = <T extends string>(ids: readonly T[], v: unknown, d: T): T =>
  typeof v === "string" && (ids as readonly string[]).includes(v) ? (v as T) : d;

/** A stored value made safe to use: anything unknown falls back to the default. */
export function normalizeAppearance(raw: unknown): Appearance {
  const x = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_APPEARANCE;
  const size = typeof x.chat_text === "number" && (CHAT_TEXT_SIZES as readonly number[]).includes(x.chat_text) ? x.chat_text : d.chat_text;
  return {
    palette: oneOf(PALETTE_IDS, x.palette, d.palette),
    accent: oneOf(ACCENT_IDS, x.accent, d.accent),
    motion: x.motion === "reduce" ? "reduce" : "system",
    chat_width: oneOf(CHAT_WIDTHS, x.chat_width, d.chat_width),
    chat_text: size,
    code_theme: oneOf(CODE_THEME_IDS, x.code_theme, d.code_theme),
    code_font: oneOf(CODE_FONT_IDS, x.code_font, d.code_font),
    code_ligatures: typeof x.code_ligatures === "boolean" ? x.code_ligatures : d.code_ligatures,
    season: oneOf(["", "snow"] as const, x.season, d.season),
    season_until: typeof x.season_until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.season_until) ? x.season_until : "",
    bg_picture: oneOf(BG_PICTURES, x.bg_picture, d.bg_picture),
    bg_last: x.bg_last === "none" ? "" : oneOf(["", ...BG_PICTURES] as const, x.bg_last, "") as Appearance["bg_last"],
    bg_start: bool(x.bg_start, d.bg_start),
    bg_chat: bool(x.bg_chat, d.bg_chat),
    bg_ground: bool(x.bg_ground, d.bg_ground),
    bg_color: oneOf(["mono", "tint", "full"] as const, x.bg_color, d.bg_color),
    bg_tint: inRange(x.bg_tint, 0, 360, d.bg_tint),
    bg_pitch: inRange(x.bg_pitch, 4, 32, d.bg_pitch),
    bg_size: inRange(x.bg_size, 0.5, 5, d.bg_size),
    bg_amount: inRange(x.bg_amount, 0.05, 1, d.bg_amount),
    bg_motion: oneOf(["still", "slow", "lively"] as const, x.bg_motion, d.bg_motion),
    bg_grad_shape: oneOf(["linear", "radial"] as const, x.bg_grad_shape, d.bg_grad_shape),
    bg_grad_angle: inRange(x.bg_grad_angle, 0, 360, d.bg_grad_angle),
    bg_grad_x: inRange(x.bg_grad_x, 0, 1, d.bg_grad_x),
    bg_grad_y: inRange(x.bg_grad_y, 0, 1, d.bg_grad_y),
    bg_grad_from: inRange(x.bg_grad_from, 0, 360, d.bg_grad_from),
    bg_grad_to: inRange(x.bg_grad_to, 0, 360, d.bg_grad_to),
    bg_lines_kind: oneOf(["lines", "grid", "contours"] as const, x.bg_lines_kind, d.bg_lines_kind),
    bg_lines_gap: inRange(x.bg_lines_gap, 2, 24, d.bg_lines_gap),
    bg_lines_angle: inRange(x.bg_lines_angle, 0, 180, d.bg_lines_angle),
    bg_grain_kind: oneOf(["film", "paper"] as const, x.bg_grain_kind, d.bg_grain_kind),
    bg_grain_density: inRange(x.bg_grain_density, 0.05, 1, d.bg_grain_density),
    bg_image: isStoredBgImage(x.bg_image) ? x.bg_image : "",
    bg_image_contrast: inRange(x.bg_image_contrast, 0.5, 2.5, d.bg_image_contrast),
    bg_image_invert: bool(x.bg_image_invert, d.bg_image_invert),
  };
}

/** The tiles of Settings → Appearance → Backgrounds, your own picture first;
 *  "none" is the section's switch (owner, 2026-12-08) */
export const BG_TILES = ["image", ...BG_PICTURES.filter((p) => p !== "none" && p !== "image")] as Exclude<BgPicture, "none">[];

/** What the switch turns on: the background picked last, else the first one
 *  that needs nothing (your picture only while one is kept) */
export function backdropOn(a: Pick<Appearance, "bg_last" | "bg_image">): Exclude<BgPicture, "none"> {
  const last = a.bg_last;
  if (last && (last !== "image" || a.bg_image)) return last;
  return "gradient";
}

export const appearanceOf = (s: Pick<Settings, "appearance"> | null | undefined): Appearance => normalizeAppearance(s?.appearance);

// ---------------------------------------------------------------- palettes

/** One side (light or dark) of a palette. `ink` is the colour the translucent
 *  overlays (hover, borders, inputs) are made of — the opposite of the paper. */
export interface PaletteSide {
  bg: Rgb;
  fg: Rgb;
  card: Rgb;
  /** tool panels: docks, floating panels, the editor's explorer */
  panel: Rgb;
  sidebar: Rgb;
  muted: Rgb;
  ring: Rgb;
  ink: Rgb;
  /** border strength (default 0.08 light / 0.055 dark) */
  line?: number;
}

/** null side = the palette doesn't change that theme (OLED is a dark palette) */
export const PALETTES: Record<Exclude<PaletteId, "default">, { light: PaletteSide | null; dark: PaletteSide | null }> = {
  contrast: {
    light: { bg: [255, 255, 255], fg: [0, 0, 0], card: [255, 255, 255], panel: [236, 236, 241], sidebar: [250, 250, 252], muted: [64, 64, 70], ring: [0, 82, 204], ink: [0, 0, 0], line: 0.3 },
    dark: { bg: [0, 0, 0], fg: [255, 255, 255], card: [18, 18, 20], panel: [10, 10, 12], sidebar: [24, 24, 28], muted: [200, 202, 208], ring: [102, 190, 255], ink: [255, 255, 255], line: 0.3 },
  },
  oled: {
    light: null,
    dark: { bg: [0, 0, 0], fg: [226, 228, 236], card: [14, 14, 16], panel: [6, 6, 7], sidebar: [14, 14, 16], muted: [135, 136, 141], ring: [73, 176, 255], ink: [248, 248, 248] },
  },
  warm: {
    light: { bg: [247, 241, 230], fg: [43, 36, 28], card: [253, 250, 244], panel: [237, 229, 214], sidebar: [253, 250, 244], muted: [112, 100, 86], ring: [178, 90, 24], ink: [43, 36, 28] },
    dark: { bg: [28, 24, 20], fg: [236, 226, 210], card: [38, 33, 28], panel: [21, 18, 15], sidebar: [36, 31, 26], muted: [163, 150, 133], ring: [240, 170, 90], ink: [250, 240, 225] },
  },
  nord: {
    light: { bg: [236, 239, 244], fg: [46, 52, 64], card: [248, 249, 251], panel: [224, 229, 237], sidebar: [248, 249, 251], muted: [88, 98, 118], ring: [76, 110, 154], ink: [46, 52, 64] },
    dark: { bg: [46, 52, 64], fg: [216, 222, 233], card: [59, 66, 82], panel: [39, 44, 54], sidebar: [59, 66, 82], muted: [172, 181, 198], ring: [136, 192, 208], ink: [236, 239, 244] },
  },
  catppuccin: {
    // Latte / Mocha
    light: { bg: [239, 241, 245], fg: [60, 63, 87], card: [249, 250, 252], panel: [220, 224, 232], sidebar: [230, 233, 239], muted: [86, 89, 113], ring: [30, 102, 245], ink: [76, 79, 105] },
    dark: { bg: [30, 30, 46], fg: [205, 214, 244], card: [49, 50, 68], panel: [17, 17, 27], sidebar: [24, 24, 37], muted: [166, 173, 200], ring: [137, 180, 250], ink: [205, 214, 244] },
  },
  solarized: {
    light: { bg: [253, 246, 227], fg: [7, 54, 66], card: [255, 252, 242], panel: [238, 232, 213], sidebar: [255, 252, 242], muted: [76, 96, 104], ring: [30, 120, 190], ink: [7, 54, 66] },
    dark: { bg: [0, 43, 54], fg: [190, 200, 198], card: [7, 54, 66], panel: [0, 34, 43], sidebar: [7, 54, 66], muted: [150, 166, 168], ring: [38, 139, 210], ink: [238, 232, 213] },
  },
};

export const cssRgb = (c: Rgb, a?: number) => (a == null ? `rgb(${c[0]} ${c[1]} ${c[2]})` : `rgb(${c[0]} ${c[1]} ${c[2]} / ${a})`);

/** The shadcn tokens styles.css defines in :root / .dark, from one palette side. */
export function paletteTokens(p: PaletteSide, dark: boolean): Record<string, string> {
  const line = p.line ?? (dark ? 0.055 : 0.08);
  const fg = cssRgb(p.fg);
  const bg = cssRgb(p.bg);
  return {
    "--background": bg,
    "--foreground": fg,
    "--card": cssRgb(p.card),
    "--card-foreground": fg,
    "--popover": cssRgb(p.card),
    "--popover-foreground": fg,
    "--primary": fg,
    "--primary-foreground": bg,
    "--secondary": cssRgb(p.ink, dark ? 0.05 : 0.06),
    "--secondary-foreground": fg,
    "--muted": cssRgb(p.ink, dark ? 0.03 : 0.04),
    "--muted-foreground": cssRgb(p.muted),
    "--accent": cssRgb(p.ink, 0.08),
    "--accent-foreground": fg,
    "--border": cssRgb(p.ink, line),
    "--input": cssRgb(p.ink, Math.max(line, dark ? 0.07 : 0.09)),
    "--ring": cssRgb(p.ring),
    "--panel": cssRgb(p.panel),
    "--sidebar": cssRgb(p.sidebar),
    // the window's ground under the cards: the darkest tone on a dark
    // palette, the sidebar's tint on a light one
    "--ground": cssRgb(dark ? p.panel : p.sidebar),
    // an Overview block (2026-11-27): the sidebar's tint on a light palette, a step
    // above the chat on a dark one
    "--block": cssRgb(dark ? ([0, 1, 2].map((i) => Math.round(p.bg[i] + 0.05 * (p.ink[i] - p.bg[i]))) as unknown as Rgb) : p.sidebar),
    "--sidebar-foreground": fg,
    "--sidebar-primary": fg,
    "--sidebar-primary-foreground": bg,
    "--sidebar-accent": cssRgb(p.ink, dark ? 0.05 : 0.06),
    "--sidebar-accent-foreground": fg,
    "--sidebar-border": cssRgb(p.ink, p.line ?? (dark ? 0.06 : 0.08)),
    "--sidebar-ring": cssRgb(p.ring),
  };
}

// ----------------------------------------------------------------- accents

/** The accent = `--ring`: the selected session's path, links, focus rings. */
export const ACCENTS: Record<Exclude<AccentId, "default" | "system">, { light: Rgb; dark: Rgb }> = {
  rose: { light: [214, 28, 70], dark: [251, 113, 133] },
  red: { light: [190, 30, 30], dark: [239, 68, 68] },
  orange: { light: [194, 65, 12], dark: [251, 146, 60] },
  amber: { light: [170, 80, 8], dark: [251, 191, 36] },
  green: { light: [22, 128, 61], dark: [74, 222, 128] },
  mint: { light: [4, 130, 92], dark: [52, 211, 153] },
  teal: { light: [15, 118, 110], dark: [45, 212, 191] },
  sky: { light: [2, 120, 186], dark: [56, 189, 248] },
  blue: { light: [37, 99, 235], dark: [96, 165, 250] },
  indigo: { light: [79, 70, 229], dark: [129, 140, 248] },
  violet: { light: [124, 58, 237], dark: [167, 139, 250] },
  fuchsia: { light: [180, 36, 200], dark: [232, 121, 249] },
  pink: { light: [190, 24, 93], dark: [244, 114, 182] },
};

/** "rgb(r g b)" from the OS (`system_accent`), or null when it can't be read */
export function parseRgb(v: string | null | undefined): Rgb | null {
  const m = v?.trim().match(/^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[/,]\s*([\d.]+%?))?\s*\)$/);
  if (m) {
    const c = [Number(m[1]), Number(m[2]), Number(m[3])] as const;
    return c.every((n) => n <= 255) ? c : null;
  }
  const h = v?.trim().match(/^#([0-9a-f]{6})$/i);
  if (h) return [parseInt(h[1].slice(0, 2), 16), parseInt(h[1].slice(2, 4), 16), parseInt(h[1].slice(4), 16)];
  return null;
}

/** The OS accent made readable on the theme: a dark theme lifts a dark
 *  accent toward white, a light one sinks a pale accent toward black, until
 *  it has 3:1 against the background. */
export function fitAccent(c: Rgb, bg: Rgb, dark: boolean): Rgb {
  let cur = c;
  for (let i = 0; i < 20 && contrast(cur, bg) < 3; i++) {
    const t = dark ? 255 : 0;
    cur = cur.map((x) => Math.round(x + (t - x) * 0.12)) as unknown as Rgb;
  }
  return cur;
}

// ------------------------------------------------------------- code themes

export interface CodeSide {
  comment: Rgb;
  keyword: Rgb;
  string: Rgb;
  number: Rgb;
  title: Rgb;
  type: Rgb;
  attr: Rgb;
  builtin: Rgb;
  variable: Rgb;
  meta: Rgb;
  /** diff rows (and the terminal's green / red) */
  add: Rgb;
  del: Rgb;
}

export const CODE_THEMES: Record<Exclude<CodeThemeId, "auto" | "app">, { light: CodeSide; dark: CodeSide }> = {
  github: {
    light: { comment: [106, 115, 125], keyword: [207, 34, 46], string: [10, 48, 105], number: [5, 80, 174], title: [130, 80, 223], type: [149, 56, 0], attr: [5, 80, 174], builtin: [149, 56, 0], variable: [149, 56, 0], meta: [106, 115, 125], add: [26, 127, 55], del: [207, 34, 46] },
    dark: { comment: [139, 148, 158], keyword: [255, 123, 114], string: [165, 214, 255], number: [121, 192, 255], title: [210, 168, 255], type: [255, 166, 87], attr: [121, 192, 255], builtin: [255, 166, 87], variable: [255, 166, 87], meta: [139, 148, 158], add: [63, 185, 80], del: [248, 81, 73] },
  },
  one: {
    // One Light / One Dark
    light: { comment: [120, 121, 128], keyword: [166, 38, 164], string: [64, 130, 63], number: [140, 96, 1], title: [56, 108, 220], type: [150, 102, 0], attr: [140, 96, 1], builtin: [1, 120, 170], variable: [200, 64, 52], meta: [120, 121, 128], add: [64, 130, 63], del: [200, 64, 52] },
    dark: { comment: [127, 132, 142], keyword: [198, 120, 221], string: [152, 195, 121], number: [209, 154, 102], title: [97, 175, 239], type: [229, 192, 123], attr: [209, 154, 102], builtin: [86, 182, 194], variable: [224, 108, 117], meta: [127, 132, 142], add: [152, 195, 121], del: [224, 108, 117] },
  },
  solarized: {
    light: { comment: [104, 122, 128], keyword: [106, 122, 0], string: [24, 122, 115], number: [190, 44, 114], title: [30, 115, 180], type: [140, 106, 0], attr: [180, 64, 16], builtin: [92, 97, 180], variable: [200, 40, 38], meta: [104, 122, 128], add: [106, 122, 0], del: [200, 40, 38] },
    dark: { comment: [110, 130, 136], keyword: [133, 153, 0], string: [42, 161, 152], number: [226, 92, 156], title: [38, 139, 210], type: [181, 137, 0], attr: [222, 104, 52], builtin: [130, 135, 210], variable: [236, 94, 88], meta: [110, 130, 136], add: [133, 153, 0], del: [236, 94, 88] },
  },
  nord: {
    light: { comment: [104, 115, 138], keyword: [66, 98, 144], string: [78, 112, 52], number: [134, 84, 124], title: [34, 104, 124], type: [44, 110, 108], attr: [44, 110, 108], builtin: [66, 98, 144], variable: [59, 66, 82], meta: [104, 115, 138], add: [78, 112, 52], del: [176, 72, 82] },
    dark: { comment: [129, 141, 164], keyword: [129, 161, 193], string: [163, 190, 140], number: [180, 142, 173], title: [136, 192, 208], type: [143, 188, 187], attr: [143, 188, 187], builtin: [129, 161, 193], variable: [216, 222, 233], meta: [129, 141, 164], add: [163, 190, 140], del: [208, 118, 126] },
  },
  catppuccin: {
    // Latte / Mocha
    light: { comment: [112, 115, 136], keyword: [136, 57, 239], string: [50, 125, 34], number: [190, 74, 8], title: [30, 102, 245], type: [160, 98, 8], attr: [3, 118, 168], builtin: [18, 125, 131], variable: [210, 15, 57], meta: [112, 115, 136], add: [50, 125, 34], del: [210, 15, 57] },
    dark: { comment: [147, 153, 178], keyword: [203, 166, 247], string: [166, 227, 161], number: [250, 179, 135], title: [137, 180, 250], type: [249, 226, 175], attr: [137, 220, 235], builtin: [148, 226, 213], variable: [243, 139, 168], meta: [147, 153, 178], add: [166, 227, 161], del: [243, 139, 168] },
  },
};

/** The code theme actually drawn: "auto" picks the palette's own when there is one. */
export function effectiveCodeTheme(a: Pick<Appearance, "palette" | "code_theme">): Exclude<CodeThemeId, "auto"> {
  if (a.code_theme !== "auto") return a.code_theme;
  return a.palette in CODE_THEMES ? (a.palette as keyof typeof CODE_THEMES) : "app";
}

export function codeTokens(c: CodeSide, dark: boolean): Record<string, string> {
  return {
    "--hl-comment": cssRgb(c.comment),
    "--hl-keyword": cssRgb(c.keyword),
    "--hl-string": cssRgb(c.string),
    "--hl-number": cssRgb(c.number),
    "--hl-title": cssRgb(c.title),
    "--hl-type": cssRgb(c.type),
    "--hl-attr": cssRgb(c.attr),
    "--hl-builtin": cssRgb(c.builtin),
    "--hl-variable": cssRgb(c.variable),
    "--hl-meta": cssRgb(c.meta),
    "--hl-add-bg": cssRgb(c.add, 0.12),
    "--hl-del-bg": cssRgb(c.del, dark ? 0.14 : 0.12),
    // the terminal's ANSI colours (lib/terminals.ts reads these)
    "--term-red": cssRgb(c.del),
    "--term-green": cssRgb(c.add),
    "--term-yellow": cssRgb(c.type),
    "--term-blue": cssRgb(c.title),
    "--term-magenta": cssRgb(c.keyword),
    "--term-cyan": cssRgb(c.builtin),
  };
}

// ------------------------------------------------------------------- fonts

/** Monospace fonts offered when installed (nothing is bundled). */
export const CODE_FONTS = [
  { id: "system", family: null },
  { id: "sf-mono", family: "SF Mono" },
  { id: "menlo", family: "Menlo" },
  { id: "jetbrains", family: "JetBrains Mono" },
  { id: "fira", family: "Fira Code" },
  { id: "cascadia", family: "Cascadia Code" },
  { id: "consolas", family: "Consolas" },
  { id: "source", family: "Source Code Pro" },
  { id: "plex", family: "IBM Plex Mono" },
  { id: "hack", family: "Hack" },
  { id: "iosevka", family: "Iosevka" },
] as const;
export const CODE_FONT_IDS = CODE_FONTS.map((f) => f.id) as readonly CodeFontId[];
export type CodeFontId = (typeof CODE_FONTS)[number]["id"];

/** styles.css's --font-mono, the fallback behind a chosen font */
export const MONO_STACK = `"SF Mono", ui-monospace, Menlo, "Cascadia Mono", "Cascadia Code", Consolas, monospace`;

export function fontStack(id: CodeFontId): string | null {
  const f = CODE_FONTS.find((x) => x.id === id)?.family;
  return f ? `"${f}", ${MONO_STACK}` : null;
}

// ---------------------------------------------------------------- contrast

const lin = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
export const luminance = (c: Rgb) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// ------------------------------------------------------- all the variables

/** Every custom property this module may set (so a change can drop the old ones). */
export const OWNED_VARS: readonly string[] = [
  ...Object.keys(paletteTokens(PALETTES.contrast.light!, false)),
  ...Object.keys(codeTokens(CODE_THEMES.github.light, false)),
  "--chat-max",
  "--chat-scale",
  "--font-mono",
];

/** The variables for one theme side. `base` is the default palette's
 *  background (styles.css), needed to fit the OS accent when no palette is set. */
export function appearanceVars(a: Appearance, dark: boolean, systemAccent: Rgb | null, base: { light: Rgb; dark: Rgb } = BASE_BG): Record<string, string> {
  const out: Record<string, string> = {};
  const pal = a.palette === "default" ? null : PALETTES[a.palette][dark ? "dark" : "light"];
  if (pal) Object.assign(out, paletteTokens(pal, dark));
  const bg = pal?.bg ?? base[dark ? "dark" : "light"];
  let accent: Rgb | null = null;
  if (a.accent === "system") accent = systemAccent ? fitAccent(systemAccent, bg, dark) : null;
  else if (a.accent !== "default") accent = ACCENTS[a.accent][dark ? "dark" : "light"];
  if (accent) {
    out["--ring"] = cssRgb(accent);
    out["--sidebar-ring"] = cssRgb(accent);
  }
  const code = effectiveCodeTheme(a);
  if (code !== "app") Object.assign(out, codeTokens(CODE_THEMES[code][dark ? "dark" : "light"], dark));
  if (a.chat_width !== "medium") out["--chat-max"] = CHAT_MAX[a.chat_width];
  if (a.chat_text !== 1) out["--chat-scale"] = String(a.chat_text);
  const font = fontStack(a.code_font);
  if (font) out["--font-mono"] = font;
  return out;
}

/** styles.css's own :root / .dark, as a palette (the Settings tiles draw it;
 *  appearance.test.ts keeps it equal to the CSS) */
export const DEFAULT_PALETTE: { light: PaletteSide; dark: PaletteSide } = {
  light: { bg: [255, 255, 255], fg: [17, 17, 18], card: [255, 255, 255], panel: [240, 240, 240], sidebar: [248, 248, 248], muted: [106, 107, 111], ring: [49, 124, 255], ink: [17, 17, 18] },
  dark: { bg: [16, 16, 17], fg: [226, 228, 236], card: [22, 22, 22], panel: [12, 12, 12], sidebar: [12, 12, 12], muted: [146, 147, 151], ring: [73, 176, 255], ink: [248, 248, 248], line: 0.065 },
};

/** styles.css's default backgrounds (:root and .dark) */
export const BASE_BG = { light: DEFAULT_PALETTE.light.bg, dark: DEFAULT_PALETTE.dark.bg };

/** The palette side a choice draws on this theme (the default's where it has none). */
export function paletteSide(id: PaletteId, dark: boolean): PaletteSide {
  const side = dark ? "dark" : "light";
  return (id === "default" ? null : PALETTES[id][side]) ?? DEFAULT_PALETTE[side];
}

/** The accent colour a choice shows on this theme (null = the OS's, not read yet). */
export function accentColor(a: Pick<Appearance, "palette" | "accent">, dark: boolean, os: Rgb | null = systemAccentNow()): Rgb | null {
  const p = paletteSide(a.palette, dark);
  if (a.accent === "default") return p.ring;
  if (a.accent === "system") return os ? fitAccent(os, p.bg, dark) : null;
  return ACCENTS[a.accent][dark ? "dark" : "light"];
}

// ---------------------------------------------------------- the document

/** What index.html's pre-paint script reads: both sides precomputed, plus the
 *  choices that become data attributes. Keep its reader in step. */
export interface AppearanceCache {
  v: 1;
  light: Record<string, string>;
  dark: Record<string, string>;
  motion: "system" | "reduce";
  ligatures: boolean;
  chatScale: number;
}

export const CACHE_KEY = "renviel-appearance";
const ACCENT_KEY = "renviel-system-accent";

export function buildCache(a: Appearance, systemAccent: Rgb | null): AppearanceCache {
  return {
    v: 1,
    light: appearanceVars(a, false, systemAccent),
    dark: appearanceVars(a, true, systemAccent),
    motion: a.motion,
    ligatures: a.code_ligatures,
    chatScale: a.chat_text,
  };
}

function readCache(): AppearanceCache | null {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    return c && c.v === 1 && typeof c.light === "object" && typeof c.dark === "object" ? (c as AppearanceCache) : null;
  } catch {
    return null;
  }
}

const SAFE_VAR = /^--[a-z0-9-]+$/;
const SAFE_VALUE = (v: unknown): v is string => typeof v === "string" && v.length < 300 && !/[;{}<>]/.test(v);
const reduceQuery = () => (typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null);

/** Put a cache on <html>: the side for the current theme (the `.dark` class
 *  ThemeProvider sets), the motion and ligature attributes. */
export function applyCache(c: AppearanceCache | null, root: HTMLElement = document.documentElement) {
  const vars = c ? c[root.classList.contains("dark") ? "dark" : "light"] : {};
  for (const k of OWNED_VARS) if (!(k in vars)) root.style.removeProperty(k);
  for (const [k, v] of Object.entries(vars)) if (SAFE_VAR.test(k) && SAFE_VALUE(v)) root.style.setProperty(k, v);
  const reduce = c?.motion === "reduce" || !!reduceQuery()?.matches;
  root.dataset.motion = reduce ? "reduce" : "full";
  if (c && !c.ligatures) root.dataset.ligatures = "off";
  else delete root.dataset.ligatures;
  if (c && c.chatScale !== 1) root.dataset.chatScale = "";
  else delete root.dataset.chatScale;
}

export const systemAccentNow = () => systemAccent;

let systemAccent: Rgb | null = (() => {
  try {
    return parseRgb(localStorage.getItem(ACCENT_KEY));
  } catch {
    return null;
  }
})();

/** What this window shows when it isn't simply the stored cache: the main
 *  window's look (a Settings preview included) or a session window's. The
 *  theme switch puts it back on (`refreshAppearance`), so a preview lasts
 *  through a light / dark change and the stored cache never undoes it. */
let shown: AppearanceCache | null = null;

function show(c: AppearanceCache) {
  shown = c;
  applyCache(c);
}

/** The window that owns settings (App) shows `a` and stores `saved`: the
 *  cache every other window and the next launch paint from holds only what
 *  was saved, so a Settings preview (`a` ≠ `saved`) stays in this window
 *  until Save, and dropping it shows `saved` again. The store is written
 *  only when it changes (a preview step sends no `storage` event). */
export function applyAppearance(a: Appearance, saved: Appearance = a) {
  const keep = JSON.stringify(buildCache(saved, systemAccent));
  try {
    if (localStorage.getItem(CACHE_KEY) !== keep) localStorage.setItem(CACHE_KEY, keep);
  } catch {
    /* private mode / full: this window still gets it */
  }
  show(buildCache(a, systemAccent));
}

/** Put this window's look on <html> again (the theme class or the OS motion
 *  setting changed): what it shows, else the stored cache. */
export function refreshAppearance(root: HTMLElement = document.documentElement) {
  applyCache(shown ?? readCache(), root);
}

/** A window that follows settings without owning them (a session window):
 *  shows the choice here, writes nothing. */
export function showAppearance(a: Appearance) {
  // the main window reads the OS accent and keeps it in storage; this window
  // read it once when it opened, so look again (a first "System" pick there,
  // or the OS accent changed since)
  try {
    systemAccent = parseRgb(localStorage.getItem(ACCENT_KEY));
  } catch {
    /* storage unavailable: keep what was read */
  }
  show(buildCache(a, systemAccent));
}

/** The OS accent was read (`api.systemAccent`): remember it for pre-paint. */
export function setSystemAccent(v: string | null): boolean {
  const next = parseRgb(v);
  const same = next?.join() === systemAccent?.join();
  systemAccent = next;
  try {
    if (next) localStorage.setItem(ACCENT_KEY, cssRgb(next));
    else localStorage.removeItem(ACCENT_KEY);
  } catch {
    /* ignore */
  }
  return !same;
}

let installed = false;
/** Every window, once at boot: follow the theme class, the OS motion setting
 *  and other windows' changes (a `storage` event), and mark whether the
 *  window is in front (`<html data-window>`, lib/window-front.ts: styles.css
 *  holds the looping animations by it). */
export function installAppearance() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  installWindowFront();
  const root = document.documentElement;
  const again = () => refreshAppearance(root);
  again();
  new MutationObserver(again).observe(root, { attributes: true, attributeFilter: ["class"] });
  reduceQuery()?.addEventListener("change", again);
  // the main window saved a look (it stores one only on Save)
  window.addEventListener("storage", (e) => {
    if (e.key !== CACHE_KEY) return;
    shown = null;
    again();
  });
}

/** True while the app is stilled (the OS setting or Settings → Appearance). */
export function reducedMotion(): boolean {
  if (typeof document === "undefined") return false;
  const m = document.documentElement.dataset.motion;
  return m ? m === "reduce" : !!reduceQuery()?.matches;
}

/** Calls `fn` whenever `reducedMotion()` may have changed; returns the unsubscribe. */
export function onMotionChange(fn: () => void): () => void {
  const o = new MutationObserver(fn);
  o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
  return () => o.disconnect();
}

/** Which of `CODE_FONTS` this machine has: a font that's missing measures the
 *  same as the generic fallback in two different fallbacks. */
export function installedCodeFonts(): Set<CodeFontId> {
  const out = new Set<CodeFontId>(["system"]);
  try {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return out;
    const probe = "mmmmmmmmmlli1|WwQ@0Oo";
    const width = (font: string) => {
      ctx.font = `48px ${font}`;
      return ctx.measureText(probe).width;
    };
    const mono = width("monospace");
    const serif = width("serif");
    for (const f of CODE_FONTS) {
      if (!f.family) continue;
      if (width(`"${f.family}", monospace`) !== mono || width(`"${f.family}", serif`) !== serif) out.add(f.id);
    }
  } catch {
    /* no canvas: only the default */
  }
  return out;
}
