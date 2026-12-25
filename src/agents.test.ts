import { describe, expect, it } from "vitest";
import { SHAPES, SHAPE_ORDER, MIN_EYE, MIN_FILL, SURFACES, contrast, eyeSat, fillL, hslLum, hslRgb } from "./lib/agents";
import avatarSrc from "./components/AgentAvatar.tsx?raw";
import css from "./styles.css?raw";
import { dict } from "./i18n";

import sugSrc from "./components/Suggestion.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import trustSrc from "./components/FolderTrustCard.tsx?raw";
import { DUO, OPTIONAL_TOPICS } from "./lib/agents";

// Owner, 2026-12-02: one voice — the person's
// own avatar — and Duo; no cast of characters.
describe("faces and voices", () => {
  it("are the person's avatar and Duo, no cast of characters", async () => {
    const mod = await import("./lib/agents");
    expect("AGENTS" in mod).toBe(false);
    expect("agentFor" in mod).toBe(false);
    expect(DUO).toEqual({ name: "Duo", shape: "capsule", hue: 330, sat: 80 });
    expect(OPTIONAL_TOPICS).toEqual(["context", "reminders", "checks", "brief", "notes"]);
  });

  it("speak an optional suggestion with the person's face; a guard is a plain card", () => {
    // usage limits and permissions have no face
    expect(sugSrc).toContain("const PLAIN: Partial<Record<SuggestTopic, LucideIcon>> = { usage: Gauge, security: ShieldCheck };");
    expect(sugSrc).toContain("useMyLook()");
    expect(chatSrc).not.toMatch(/AgentSays|useSuggestAgent|SuggestedBy/);
    for (const t of ["handoff", "automations", "usage"]) expect(chatSrc).toContain(`topic="${t}"`);
    expect(trustSrc).toContain('topic="security"');
    // every kind has its label in both languages
    for (const lang of ["en", "tr"] as const) {
      for (const t of ["context", "reminders", "checks", "brief", "notes", "automations", "handoff", "usage", "security", "second"])
        expect((dict[lang] as Record<string, string>)[`sugg.topic.${t}`], `${lang} ${t}`).toBeTruthy();
    }
  });

  it("have sixteen closed outlines in a 24-unit box, eyes inside, an edge for the dot", () => {
    expect(Object.keys(SHAPES)).toHaveLength(16);
    expect(new Set(SHAPE_ORDER)).toEqual(new Set(Object.keys(SHAPES)));
    for (const sh of SHAPE_ORDER) for (const lang of ["en", "tr"] as const) expect((dict[lang] as Record<string, string>)[`myav.shape.${sh}`], `${lang} ${sh}`).toBeTruthy();
    for (const [name, s] of Object.entries(SHAPES)) {
      expect(s.d, name).toMatch(/^M[\d.]+ [\d.]+.*Z$/);
      expect(s.ey > 6 && s.ey < 18 && s.ex > 2 && s.ex < 5, name).toBe(true);
      expect(s.at[0] > 12 && s.at[1] < 12, name).toBe(true);
    }
  });

  it("draw six states that keep moving, and stop when they should", () => {
    for (const st of ["idle", "think", "work", "wait", "done", "error"]) expect(css).toContain(`.agent-av[data-state="${st}"]`);
    expect(avatarSrc).toContain('export type AgentState = "idle" | "think" | "work" | "wait" | "done" | "error";');
    // 16 px and under: breath and blink only, nothing drawn around it
    expect(avatarSrc).toContain("const tiny = size <= 16;");
    expect(css).toContain(".agent-av-tiny .agent-move {\n  animation: none !important;");
    // off screen and while hidden; reduced motion
    expect(avatarSrc).toContain("new IntersectionObserver");
    expect(avatarSrc).toContain("document.hidden");
    expect(css).toContain('.agent-av[data-still] *');
    expect(css).toContain(':root[data-motion="reduce"] .agent-av *');
    // transform and opacity only: no animated colour, size or filter
    const motion = css.slice(css.indexOf("@keyframes av-breathe"), css.indexOf("/* Customize (CustomizePage.tsx)."));
    expect(motion).not.toMatch(/\b(width|height|fill|filter|box-shadow|background)\s*:/);
  });

});

import recapSrc from "./components/RecapCard.tsx?raw";
// Owner's screenshot, 2026-12-02: "Siz yokken" twice on one card. The topic
// chip next to the name says what a voiced card is about; no badge repeats it.
describe("a voiced card names its kind once", () => {
  it("has no badge that repeats the topic chip", () => {
    expect(recapSrc).not.toContain("recap.badge");
    expect(chatSrc).not.toContain('"msg.badge"');
    expect(chatSrc).not.toContain('"taskp.badge"');
    expect(sugSrc).toContain("sugg.topic.${topic}");
  });
});

// owner, 2026-12-02: any colour the person picks reads on both themes — the
// eyes on the fill and the fill on the surfaces a face sits on at 3:1
// (lib/agents.ts fillL); a name is in the text colour
describe("a face's colours", () => {
  const lum255 = (c: number[]) => {
    const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(c[0] / 255) + 0.7152 * lin(c[1] / 255) + 0.0722 * lin(c[2] / 255);
  };
  /** what the screen shows: hsl rounded to 8 bits */
  const y8 = (h: number, s: number, l: number) => lum255(hslRgb(h, s, l).map((v) => Math.round(v * 255)));
  it("hold 3:1 for every hue and saturation on both themes", () => {
    let worst = { eyeD: 9, eyeL: 9, fillD: 9, fillL: 9 };
    for (let h = 0; h < 360; h += 1) {
      for (let s = 0; s <= 100; s += 5) {
        const L = fillL({ hue: h, sat: s });
        const eye = y8(h, eyeSat(s), 10);
        const fd = y8(h, s, L.dark);
        const fl = y8(h, s, L.light);
        worst.eyeD = Math.min(worst.eyeD, contrast(fd, eye));
        worst.eyeL = Math.min(worst.eyeL, contrast(fl, eye));
        worst.fillD = Math.min(worst.fillD, contrast(fd, SURFACES.darkY));
        worst.fillL = Math.min(worst.fillL, contrast(fl, SURFACES.lightY));
      }
    }
    expect(worst.eyeD).toBeGreaterThanOrEqual(3);
    expect(worst.eyeL).toBeGreaterThanOrEqual(3);
    expect(worst.fillD).toBeGreaterThanOrEqual(3);
    expect(worst.fillL).toBeGreaterThanOrEqual(3);
    expect([MIN_EYE, MIN_FILL].every((x) => x > 3)).toBe(true);
  });

  it("move the dark theme's fill only as far as they must: today's colours look the same there", () => {
    for (const h of [8, 28, 46, 72, 128, 160, 190, 215, 268, 290, 330]) expect(fillL({ hue: h, sat: 80 }).dark, `${h}`).toBe(64);
    expect(fillL({ hue: 330, sat: 80 })).toMatchObject({ dark: 64 });
    // luminance rises with lightness (the search relies on it)
    expect(hslLum(200, 60, 40)).toBeLessThan(hslLum(200, 60, 41));
  });
});

