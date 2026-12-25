import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, normalizeAppearance } from "./lib/appearance";
import { seasonEnds, seasonOn, seasonOpen, seasonPatch } from "./lib/season";
import { flakeAt, flakeCount, snowDepth, type Flake } from "./lib/snow-paint";
import { LAND_LEFT, landDots } from "./lib/snow-land";
import paintSrc from "./lib/snow-paint.ts?raw";
import landSrc from "./lib/snow-land.ts?raw";
import backdropSrc from "./components/SnowBackdrop.tsx?raw";
import settingsSrc from "./components/AppearanceSettings.tsx?raw";
import appSrc from "./App.tsx?raw";
import rs from "../src-tauri/src/appearance.rs?raw";

const day = (s: string) => new Date(`${s}T12:00:00`);

describe("the New Year look", () => {
  it("is offered in December and January and never on by itself", () => {
    expect([day("2026-12-01"), day("2027-01-31")].every(seasonOpen)).toBe(true);
    expect([day("2026-11-30"), day("2027-02-01")].some(seasonOpen)).toBe(false);
    expect(DEFAULT_APPEARANCE.season).toBe("");
    expect(seasonOn(DEFAULT_APPEARANCE, day("2026-12-24"))).toBe(false);
    expect(settingsSrc).toContain("if (!seasonOpen(now)) return null;");
  });
  it("goes on the first of February and doesn't come back the next winter", () => {
    const on = seasonPatch(true, day("2026-12-24"));
    expect(on).toEqual({ season: "snow", season_until: "2027-02-01" });
    expect(seasonOn(on, day("2027-01-31"))).toBe(true);
    for (const d of ["2027-02-01", "2027-06-01", "2027-12-10"]) expect(seasonOn(on, day(d))).toBe(false);
    expect(seasonEnds(day("2027-01-03"))).toBe("2027-02-01");
    // a day far ahead in the settings file is no way round it
    expect(seasonOn({ season: "snow", season_until: "2099-02-01" }, day("2026-12-24"))).toBe(false);
  });
  it("leaves the person's own background as it is", () => {
    expect(Object.keys(seasonPatch(true, day("2026-12-24"))).sort()).toEqual(["season", "season_until"]);
    expect(Object.keys(seasonPatch(false, day("2026-12-24"))).sort()).toEqual(["season", "season_until"]);
    expect(appSrc).toContain("snow ? <SnowBackdrop ground /> : appearance.bg_ground && <DotBackdrop look={appearance} />");
  });
  it("is kept clean on both sides", () => {
    expect(normalizeAppearance({ season: "snow", season_until: "2027-02-01" })).toMatchObject({ season: "snow", season_until: "2027-02-01" });
    expect(normalizeAppearance({ season: "sand", season_until: "<x>" })).toMatchObject({ season: "", season_until: "" });
    expect(rs).toContain("pub season: String,");
    expect(rs).toContain("pub season_until: String,");
  });
});

describe("its snow", () => {
  // owner, 2026-12-24: no blue and no green, Renviel's own greys and lamplight
  it("is painted without a blue or a green tone", () => {
    const tones = [...(landSrc + paintSrc).matchAll(/\[(\d{1,3}), (\d{1,3}), (\d{1,3})\]/g)].map((m) => [+m[1], +m[2], +m[3]]).filter((c) => c[0] + c[1] + c[2] > 12);
    expect(tones.length).toBeGreaterThan(20);
    // red ≥ green ≥ blue: a grey, or warm
    for (const [r, g, b] of tones) expect(r >= g && g >= b, `${r},${g},${b}`).toBe(true);
  });
  // owner, the same day: only the snow is realistic; houses and trees are
  // dots, and far back: the snow is what should be seen
  it("falls before a land of dots that stays far darker than it", () => {
    expect(backdropSrc).toContain("paintLand");
    const night = landSrc.slice(landSrc.indexOf("const NIGHT"), landSrc.indexOf("const DAY"));
    const greys = [...night.matchAll(/(\w+): \[(\d+), (\d+), (\d+)\]/g)].filter((m) => m[1] !== "lamp");
    expect(greys.length).toBeGreaterThan(7);
    for (const m of greys) expect(+m[2], m[1]).toBeLessThan(110);
  });
  it("has its two houses and firs in every window, clear of the list", () => {
    for (const [w, h] of [[900, 600], [1440, 900], [2560, 1440]]) for (const dark of [true, false]) {
      const L = landDots(w, h, dark);
      expect(L.size.every((v) => v >= 0 && v <= 1)).toBe(true);
      const at = (tone: string) => L.tone.flatMap((t, k) => (t === tone ? [((k % L.cols) + 0.5) / L.cols] : []));
      const lamps = at("lamp").map((u) => u * w);
      expect(Math.min(...lamps)).toBeGreaterThan(LAND_LEFT);
      expect(Math.max(...lamps) - Math.min(...lamps)).toBeGreaterThan((w - LAND_LEFT) * 0.3);
      expect(at("bough").length).toBeGreaterThan(100);
    }
  });
  // half of a 1080p screen: the inner firs once stood over the houses there
  it("keeps the houses' windows lit in a narrow, tall window, and even on both sides", () => {
    const L = landDots(960, 1032, true);
    expect(L.tone.filter((t) => t === "lamp").length).toBeGreaterThanOrEqual(36);
    // and no light of a dot or two beside a fir (the door's lamp is smaller)
    const lit = L.tone.map((t, k) => t === "lamp" && L.size[k] > 0.9);
    lit.forEach((on, k) => on && expect([-1, 1].some((a) => lit[k + a]) && [-1, 1].some((b) => lit[k + b * L.cols])).toBe(true));
    for (const h of [600, 720, 800, 840, 900, 1032, 1400]) {
      const { cols, tone } = landDots(1600, h, true);
      const rows = tone.reduce<Map<number, number[]>>((m, t, k) => (t === "lamp" ? m.set(Math.floor(k / cols), [...(m.get(Math.floor(k / cols)) ?? []), k % cols]) : m), new Map());
      // the small house's row holds two windows: as far from the door on the left as on the right
      for (const at of rows.values()) {
        const right = at.filter((c) => c > cols * 0.5);
        if (right.length !== 4) continue;
        const mid = (right[0] + right[3]) / 2;
        expect(Number.isInteger(mid), `${h}`).toBe(true);
        expect(right[1] + right[2]).toBe(mid * 2);
      }
    }
  });
  it("is painted again when the graphics process restarted", () => {
    expect(backdropSrc).toMatch(/land = null;/);
    expect(backdropSrc).toContain("[dark, dpr, start, landBack]");
    expect(backdropSrc).toContain("[dark, start, airBack]");
  });
  it("is cheap: one moving canvas, no sharper than soft flakes need, no mask over it", () => {
    expect(backdropSrc).toContain("{!ground && <canvas ref={airRef}");
    expect(backdropSrc).toContain("Math.min(AIR_DPR, window.devicePixelRatio || 1)");
    expect(backdropSrc).not.toMatch(/start-(snow|flakes)/);
  });
  const f: Flake = { x: 0, y: 0, r: 0, a: 0, turn: 0, kind: 0 };
  it("falls smoothly, at the same place for every canvas of the window", () => {
    for (let i = 0; i < flakeCount(1440, 900); i++) {
      const a = { ...flakeAt(i, 40, 1440, 900, f) };
      expect(flakeAt(i, 40, 1440, 900, f)).toEqual(a);
      const b = flakeAt(i, 40 + 1 / 30, 1440, 900, f);
      // down, and never a jump (but over the window's edge, out of sight)
      if (b.y > a.y) expect(b.y - a.y).toBeLessThan(7);
      else expect(a.y).toBeGreaterThan(900);
      if (Math.abs(b.x - a.x) < 1000) expect(Math.abs(b.x - a.x)).toBeLessThan(4);
      else expect(Math.min(a.x, b.x)).toBeLessThan(0);
    }
  });
  it("has many small flakes, few near ones, and never too many", () => {
    const r = Array.from({ length: 400 }, (_, i) => flakeAt(i, 3, 1440, 900, f).r);
    const near = r.filter((v) => v >= 5).length;
    expect(near).toBeGreaterThan(3);
    expect(near).toBeLessThan(30);
    expect(r.filter((v) => v < 1.9).length).toBeGreaterThan(220);
    expect(flakeCount(5120, 2880)).toBeLessThanOrEqual(620);
  });
  it("lies on an edge no deeper than asked and runs out at its ends", () => {
    for (const most of [9, 14]) for (let x = 0; x <= 680; x += 5) {
      expect(snowDepth(x, 680, most)).toBeGreaterThanOrEqual(0);
      expect(snowDepth(x, 680, most)).toBeLessThanOrEqual(most);
    }
    expect(snowDepth(0, 680)).toBe(0);
    expect(snowDepth(340, 680)).toBeGreaterThan(4);
  });
});
