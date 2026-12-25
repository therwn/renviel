import { describe, expect, it } from "vitest";
import mainTsx from "./main.tsx?raw";
import islandPreview from "./dev/island-preview.tsx?raw";
import { ICON_STROKE } from "./lib/icon-stroke";

// owner, 2026-11-27: Lucide's 2 read heavy next to 13px text; the
// interface's icons (and the site's) are drawn at 1.5
describe("the icons' stroke", () => {
  it("is 1.5, given at every window's root", () => {
    expect(ICON_STROKE).toBe(1.5);
    expect(mainTsx).toMatch(/<LucideProvider strokeWidth=\{ICON_STROKE\}>\s*<AppErrorBoundary>/);
    expect(islandPreview).toContain("<LucideProvider strokeWidth={ICON_STROKE}>");
  });
});

// owner, 2026-11-27: the left sidebar's toggle is a plain panel shape and the
// right / bottom ones had an arrow inside (Panel*Open / Panel*Close) that
// swapped with the state; all of them are the plain shape now
describe("the panel toggles", () => {
  it("use the plain panel shapes, never the ones with an arrow", async () => {
    const all = import.meta.glob("./components/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    for (const [f, src] of Object.entries(all)) expect(src, f).not.toMatch(/\bPanel(Left|Right|Bottom|Top)(Open|Close)\b/);
    const sw = all["./components/ViewSwitch.tsx"];
    expect(sw).toContain('() => onToggle("bottom"), PanelBottom)}');
    expect(sw).toContain('() => onToggle("right"), PanelRight)}');
  });
});

// owner, 2026-11-30: New session is a plus, in the list's row and the home panel
describe("New session", () => {
  it("wears a plus, not the pen", async () => {
    const sidebar = (await import("./components/Sidebar.tsx?raw")).default as string;
    expect(sidebar).not.toContain("<SquarePen");
    // the list's head since 2026-11-30: an icon button beside the name
    expect(sidebar).toMatch(/data-testid="list-new-session" onClick=\{\(\) => openNewSession\(\)\} className=\{ICON_BTN\} aria-label=\{t\("sidebar\.newSession"\)\}>\s*<Plus \/>/);
    expect(sidebar).toMatch(/aria-label=\{t\("sidebar\.newSession"\)\} onClick=\{\(\) => \{ close\(\); openNewSession\(\); \}\}>\s*<Plus \/>/);
  });
});
