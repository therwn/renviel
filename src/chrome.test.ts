import { describe, expect, it } from "vitest";
import { TOPBAR_PLAIN, topbarHeight } from "./lib/chrome";
import css from "./styles.css?raw";

// The window chrome's rules, held against the source itself: rows along the
// top edge share one height and centre line, and the sidebar's tone stays
// the sidebar's (the editor's explorer wore it and merged into it).

const SOURCES = import.meta.glob(["./components/**/*.tsx", "./App.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("top bar", () => {
  it("centres on the traffic lights, its bottom border included", () => {
    // macOS 26 with the tauri.conf inset: the lights' centre is 23.5px
    expect(topbarHeight(23.5)).toBe(48);
    expect((topbarHeight(23.5) - 1) / 2).toBe(23.5);
    expect(topbarHeight(22)).toBe(45);
    // odd frames (full screen, no window yet) can't collapse or balloon it
    expect(topbarHeight(Number.NaN)).toBe(TOPBAR_PLAIN);
    expect(topbarHeight(0)).toBe(TOPBAR_PLAIN);
    // no overlay lights (Windows): a 28px button lands on a whole px
    expect((TOPBAR_PLAIN - 1 - 28) / 2).toBe(8);
    expect(topbarHeight(5)).toBe(40);
    expect(topbarHeight(80)).toBe(56);
  });

  it("every row along the top edge goes through TopBar / --topbar-h", () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(20);
    for (const [file, src] of Object.entries(SOURCES)) {
      if (file.endsWith("/TopBar.tsx")) continue;
      // a header that drags the window is a top row: TopBar sizes it
      expect(/<header\s+data-tauri-drag-region/.test(src), file).toBe(false);
      // rows used to size themselves off the lights (h-11 here, tl-cy + 18px
      // there) and ended up 1.5–7.5px apart
      expect(src.includes("var(--tl-cy)"), file).toBe(false);
    }
  });
});

describe("surfaces", () => {
  const tokens = (block: string) =>
    Object.fromEntries(
      [...block.matchAll(/^\s*--(background|sidebar|panel):\s*rgb\(([^)]+)\)/gm)].map((m) => [
        m[1],
        m[2].split(/[\s/]+/).slice(0, 3).map(Number),
      ])
    ) as Record<"background" | "sidebar" | "panel", number[]>;
  const apart = (a: number[], b: number[]) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));
  const light = tokens(css.slice(css.indexOf(":root {"), css.indexOf(".dark {")));
  const dark = tokens(css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {"))));

  it("tool panels never wear the sidebar's tone, in either theme", () => {
    for (const th of [light, dark]) {
      expect(th.panel && th.sidebar && th.background).toBeTruthy();
      // the explorer and a bottom dock touched the sidebar with no line between; since
      // the cards (2026-11-26) a gap and a border do, and the owner's dark gives both
      // #0C0C0C (2026-11-27): only the light theme keeps them apart
      if (th === light) expect(apart(th.panel, th.sidebar)).toBeGreaterThanOrEqual(8);
      // docks sit beside the chat / code with a 1px handle
      expect(apart(th.panel, th.background)).toBeGreaterThanOrEqual(4);
    }
  });

  it("only the sidebar itself uses bg-sidebar", () => {
    // SettingsModal: its nav column inside the dialog, nowhere near the sidebar
    const allowed = ["/Sidebar.tsx", "/ui/sidebar.tsx", "/SettingsModal.tsx"];
    for (const [file, src] of Object.entries(SOURCES)) {
      if (allowed.some((a) => file.endsWith(a))) continue;
      expect(/\bbg-sidebar(?![-\w])/.test(src), file).toBe(false);
    }
  });
});
