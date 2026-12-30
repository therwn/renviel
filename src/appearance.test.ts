import { afterEach, describe, expect, it, vi } from "vitest";
import css from "./styles.css?raw";
import indexHtml from "../index.html?raw";
import visualsRs from "../src-tauri/src/visuals.rs?raw";
import terminalsTs from "./lib/terminals.ts?raw";
import {
  ACCENTS,
  BASE_BG,
  CODE_THEMES,
  DEFAULT_APPEARANCE,
  DEFAULT_PALETTE,
  PALETTES,
  appearanceVars,
  buildCache,
  contrast,
  effectiveCodeTheme,
  fitAccent,
  normalizeAppearance,
  paletteTokens,
  parseRgb,
  showAppearance,
  type Rgb,
} from "./lib/appearance";
import { parseSettingsImport } from "./lib/settings-import";

// The appearance choices held to the app's own rules (see chrome.test.ts for
// the default palette): the sidebar, the tool panels and the chat stay apart,
// text colours are opaque, and text / accent / code keep their contrast on
// every background they can land on.

const apart = (a: Rgb, b: Rgb) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));
// every palette side, the default (styles.css's own :root / .dark) included:
// the light sidebar once went to 4.21:1 for muted text and no test saw it
const sides = Object.entries({ default: DEFAULT_PALETTE, ...PALETTES }).flatMap(([id, p]) =>
  (["light", "dark"] as const).flatMap((s) => (p[s] ? [{ id, side: s, p: p[s]! }] : []))
);
const backgrounds = (side: "light" | "dark") => [BASE_BG[side], ...sides.filter((x) => x.side === side).map((x) => x.p.bg)];

describe("palettes", () => {
  it("keep the sidebar, the tool panels and the chat apart", () => {
    for (const { id, side, p } of sides) {
      // the owner's default dark (2026-11-27) gives the sidebar and the panels one tone,
      // #0C0C0C: the cards' gap and borders keep them apart now
      if (!(id === "default" && side === "dark")) expect(apart(p.panel, p.sidebar), `${id} ${side}`).toBeGreaterThanOrEqual(8);
      expect(apart(p.panel, p.bg), `${id} ${side}`).toBeGreaterThanOrEqual(4);
      expect(apart(p.sidebar, p.bg), `${id} ${side}`).toBeGreaterThanOrEqual(4);
    }
  });

  it("text reads on every surface", () => {
    const bad: string[] = [];
    const need = (what: string, got: number, min: number) => got < min && bad.push(`${what}: ${got.toFixed(2)}`);
    for (const { id, side, p } of sides) {
      for (const [n, surface] of Object.entries({ bg: p.bg, card: p.card, panel: p.panel, sidebar: p.sidebar })) {
        need(`${id} ${side} fg on ${n}`, contrast(p.fg, surface), 7);
        need(`${id} ${side} muted on ${n}`, contrast(p.muted, surface), 4.5);
      }
      need(`${id} ${side} ring`, contrast(p.ring, p.bg), 3);
    }
    expect(bad).toEqual([]);
    expect(contrast(PALETTES.contrast.light!.fg, PALETTES.contrast.light!.bg)).toBeGreaterThan(15);
    expect(contrast(PALETTES.contrast.dark!.fg, PALETTES.contrast.dark!.bg)).toBeGreaterThan(15);
  });

  it("text and icon colours are opaque (SVG strokes double up otherwise)", () => {
    for (const { side, p } of sides) {
      const t = paletteTokens(p, side === "dark");
      for (const [k, v] of Object.entries(t)) if (k.endsWith("foreground")) expect(v, k).not.toContain("/");
    }
  });

  it("sets every token styles.css's themes define", () => {
    const block = css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")));
    const names = [...block.matchAll(/^\s*(--[a-z-]+):/gm)].map((m) => m[1]);
    const ours = Object.keys(paletteTokens(PALETTES.nord.dark!, true));
    // provider / status colours stay the app's own
    const kept = ["--destructive", "--destructive-foreground", "--codex", "--claude", "--warn", "--warn-dot", "--ok", "--info"];
    for (const n of names) if (!kept.includes(n)) expect(ours, n).toContain(n);
  });
});

describe("the default palette", () => {
  it("muted text reads on the light sidebar and on white", () => {
    const l = DEFAULT_PALETTE.light;
    expect(contrast(l.muted, l.sidebar)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(l.muted, l.bg)).toBeGreaterThanOrEqual(5);
  });

  it("is styles.css's own :root / .dark (the Settings tiles draw it)", () => {
    const block = (sel: string) => css.slice(css.indexOf(sel), css.indexOf("}", css.indexOf(sel)));
    const read = (b: string, name: string) => {
      const m = b.match(new RegExp(`^\\s*--${name}:\\s*rgb\\(([^)/]+)\\)`, "m"));
      return m ? m[1].trim().split(/\s+/).map(Number) : null;
    };
    const names = { bg: "background", fg: "foreground", card: "card", panel: "panel", sidebar: "sidebar", muted: "muted-foreground", ring: "ring" } as const;
    for (const [side, sel] of [["light", ":root {"], ["dark", ".dark {"]] as const) {
      const b = block(sel);
      for (const [k, n] of Object.entries(names)) expect(read(b, n), `${side} --${n}`).toEqual([...DEFAULT_PALETTE[side][k as keyof typeof names]]);
    }
  });
});

describe("status colours", () => {
  // --warn / --ok colour whole messages and badges (warnings, "added", checks),
  // so they hold text contrast on every light surface and every dark background
  const token = (sel: string, name: string): Rgb => {
    const b = css.slice(css.indexOf(sel), css.indexOf("}", css.indexOf(sel)));
    const m = b.match(new RegExp(`^\\s*--${name}:\\s*rgb\\(([^)/]+)\\)`, "m"));
    return m![1].trim().split(/\s+/).map(Number) as unknown as Rgb;
  };
  it("read on every surface of their theme", () => {
    const surfaces = (side: "light" | "dark") => [
      ...backgrounds(side),
      ...sides.filter((x) => x.side === side).flatMap((x) => [x.p.card, x.p.panel, x.p.sidebar]),
    ];
    for (const name of ["warn", "ok"]) {
      const light = token(":root {", name);
      const dark = token(".dark {", name);
      for (const bg of surfaces("light")) expect(contrast(light, bg), `light --${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      for (const bg of surfaces("dark")) expect(contrast(dark, bg), `dark --${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("--destructive reads as text on the default palette's surfaces", () => {
    // error lines, "exit 1", the Failed badge: the light red was 3.8:1 on white
    for (const [side, sel] of [["light", ":root {"], ["dark", ".dark {"]] as const) {
      const red = token(sel, "destructive");
      const p = DEFAULT_PALETTE[side];
      for (const bg of [p.bg, p.card, p.panel, p.sidebar]) expect(contrast(red, bg), `${side} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("the default dark theme", () => {
  it("is the owner's 2026-11-27 one: the chat #101011, every other surface #0C0C0C", () => {
    const d = DEFAULT_PALETTE.dark;
    expect(d.bg).toEqual([16, 16, 17]);
    expect(d.panel).toEqual([12, 12, 12]);
    expect(d.sidebar).toEqual([12, 12, 12]);
    // cards (menus, popovers) sit above the chat
    expect(d.card[0]).toBeGreaterThan(d.bg[0]);
  });

  it("draws menus, popovers and toasts in the chat's tone (owner, 2026-12-01)", () => {
    const b = css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")));
    expect(b).toMatch(/--popover: rgb\(16 16 17\);/);
    expect(DEFAULT_PALETTE.dark.bg).toEqual([16, 16, 17]);
  });

  it("lines and inputs show on the deeper base", () => {
    const b = css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")));
    const alpha = (n: string) => Number(b.match(new RegExp(`^\\s*--${n}:\\s*rgb\\([^/]+/\\s*([\\d.]+)\\)`, "m"))![1]);
    // a line over the chat lands at least ~12 levels above it
    const over = (a: number, bg: number) => bg + a * (DEFAULT_PALETTE.dark.ink[0] - bg);
    for (const n of ["border", "input", "sidebar-border"]) expect(over(alpha(n), DEFAULT_PALETTE.dark.bg[0]) - DEFAULT_PALETTE.dark.bg[0], n).toBeGreaterThanOrEqual(15);
    expect(DEFAULT_PALETTE.dark.line).toBe(alpha("border"));
  });
});

describe("copies of the dark surfaces", () => {
  // the site's demo window, a visual's starting look and the terminal's
  // fallback write the dark base out by hand: they follow the app
  const hex = (c: Rgb) => "#" + c.map((x) => x.toString(16).padStart(2, "0")).join("");
  const d = DEFAULT_PALETTE.dark;
  it("a visual starts on the chat and card colours", () => {
    const kit = visualsRs.match(/:root\{([^}]*)/)![1].toLowerCase();
    expect(kit).toContain(`--rv-bg:${hex(d.bg)}`);
    expect(kit).toContain(`--rv-card:${hex(d.card)}`);
  });
  it("the terminal falls back to the chat's colour", () => {
    expect(terminalsTs.toLowerCase()).toContain(`v("--background", "${hex(d.bg)}")`);
  });
});

describe("accents", () => {
  it("stand out on every background of their theme", () => {
    for (const [id, a] of Object.entries(ACCENTS)) {
      for (const bg of backgrounds("light")) expect(contrast(a.light, bg), `${id} light`).toBeGreaterThanOrEqual(3);
      for (const bg of backgrounds("dark")) expect(contrast(a.dark, bg), `${id} dark`).toBeGreaterThanOrEqual(3);
    }
  });

  it("the OS accent is lifted until it reads", () => {
    const navy: Rgb = [10, 30, 90];
    const pale: Rgb = [200, 230, 255];
    expect(contrast(fitAccent(navy, BASE_BG.dark, true), BASE_BG.dark)).toBeGreaterThanOrEqual(3);
    expect(contrast(fitAccent(pale, BASE_BG.light, false), BASE_BG.light)).toBeGreaterThanOrEqual(3);
    // one that reads already is left alone
    expect(fitAccent([0, 122, 255], BASE_BG.light, false)).toEqual([0, 122, 255]);
  });

  it("reads the OS's colour forms and refuses anything else", () => {
    expect(parseRgb("rgb(0 122 255)")).toEqual([0, 122, 255]);
    expect(parseRgb("rgb(0, 122, 255)")).toEqual([0, 122, 255]);
    expect(parseRgb("#007aff")).toEqual([0, 122, 255]);
    expect(parseRgb("rgb(300 0 0)")).toBeNull();
    expect(parseRgb("red; background: url(x)")).toBeNull();
    expect(parseRgb(null)).toBeNull();
  });
});

describe("code themes", () => {
  it("every token reads on every background of its theme", () => {
    const bad: string[] = [];
    for (const [id, t] of Object.entries(CODE_THEMES)) {
      for (const side of ["light", "dark"] as const) {
        for (const bg of backgrounds(side)) {
          for (const [k, c] of Object.entries(t[side])) {
            const min = k === "comment" || k === "meta" ? 2.8 : 3;
            const got = contrast(c, bg);
            if (got < min) bad.push(`${id} ${side} ${k} on ${bg.join(",")}: ${got.toFixed(2)}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("auto follows the palette when it has a code theme of its own", () => {
    expect(effectiveCodeTheme({ palette: "nord", code_theme: "auto" })).toBe("nord");
    expect(effectiveCodeTheme({ palette: "warm", code_theme: "auto" })).toBe("app");
    expect(effectiveCodeTheme({ palette: "nord", code_theme: "github" })).toBe("github");
  });
});

describe("the stored choice", () => {
  it("falls back to the default for anything unknown", () => {
    expect(normalizeAppearance(undefined)).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ palette: "evil", accent: 3, chat_text: 9, chat_width: "full", code_font: "fira" })).toEqual({
      ...DEFAULT_APPEARANCE,
      chat_width: "full",
      code_font: "fira",
    });
  });

  it("an imported file's appearance is cleaned, never refused", () => {
    const got = parseSettingsImport({ theme: "dark", appearance: { palette: "nord", accent: "x;}" } });
    expect(got.appearance).toEqual({ ...DEFAULT_APPEARANCE, palette: "nord" });
  });

  it("the default sets no variable: styles.css's own themes stay as they were", () => {
    expect(appearanceVars(DEFAULT_APPEARANCE, false, null)).toEqual({});
    expect(appearanceVars(DEFAULT_APPEARANCE, true, null)).toEqual({});
    // OLED changes only the dark theme
    expect(appearanceVars({ ...DEFAULT_APPEARANCE, palette: "oled" }, false, null)).toEqual({});
    expect(appearanceVars({ ...DEFAULT_APPEARANCE, palette: "oled" }, true, null)["--background"]).toBe("rgb(0 0 0)");
  });

  it("the accent wins over the palette's own ring", () => {
    const v = appearanceVars({ ...DEFAULT_APPEARANCE, palette: "nord", accent: "rose" }, true, null);
    expect(v["--ring"]).toBe("rgb(251 113 133)");
    // the OS accent with none read yet: the palette's own
    const s = appearanceVars({ ...DEFAULT_APPEARANCE, palette: "nord", accent: "system" }, true, null);
    expect(s["--ring"]).toBe("rgb(136 192 208)");
  });

  it("chat width, text size and the code font", () => {
    const v = appearanceVars({ ...DEFAULT_APPEARANCE, chat_width: "full", chat_text: 1.2, code_font: "jetbrains" }, false, null);
    expect(v["--chat-max"]).toBe("none");
    expect(v["--chat-scale"]).toBe("1.2");
    expect(v["--font-mono"]).toMatch(/^"JetBrains Mono", "SF Mono"/);
  });

  it("index.html's pre-paint reads the same cache shape", () => {
    const c = buildCache(DEFAULT_APPEARANCE, null);
    expect(Object.keys(c).sort()).toEqual(["chatScale", "dark", "ligatures", "light", "motion", "v"]);
    for (const k of ["renviel-appearance", "a.v === 1", "a.motion", "a.ligatures", "a.chatScale", "prefers-reduced-motion"]) {
      expect(indexHtml, k).toContain(k);
    }
  });
});

describe("motion", () => {
  it("styles.css stills by the data attribute, never by the media query alone", () => {
    // the attribute folds the OS setting and Settings → Appearance into one
    expect(css).not.toMatch(/@media\s*\(prefers-reduced-motion/);
    expect(css).toContain(':root[data-motion="reduce"]');
  });
});

describe("a session window's look", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows a system accent the main window read after it opened", () => {
    const props = new Map<string, string>();
    const root = {
      classList: { contains: (c: string) => c === "dark" },
      style: { setProperty: (k: string, v: string) => void props.set(k, v), removeProperty: (k: string) => void props.delete(k) },
      dataset: {} as Record<string, string>,
    };
    const store = new Map<string, string>();
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    // the main window stored the OS accent only now (a first "System" pick)
    store.set("renviel-system-accent", "rgb(200 60 120)");
    showAppearance({ ...DEFAULT_APPEARANCE, accent: "system" });
    const ring = parseRgb(props.get("--ring"));
    expect(ring).not.toBeNull();
    // the accent shows (fitted to the background, so near the OS colour, never the default blue)
    expect(ring![0]).toBeGreaterThan(ring![2]);
  });
});

describe("an empty text box under Settings → Zoom", () => {
  it("has a hint exactly as wide as the box: WebKit made it wider and drew a scrollbar", () => {
    // measured in a WKWebView at 110% and 125%: 453px of box, 559px of hint
    expect(css).toContain("textarea::placeholder { min-width: 100%; max-width: 100%; }");
  });
});
