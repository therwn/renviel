import { describe, expect, it } from "vitest";
import segmented from "./components/Segmented.tsx?raw";
import customize from "./components/CustomizePage.tsx?raw";
import chat from "./components/Chat.tsx?raw";
import frame from "./components/ComposerFrame.tsx?raw";
import tabs from "./components/SessionTabs.tsx?raw";
import inputGroup from "./components/ui/input-group.tsx?raw";
import tile from "./components/SkillTile.tsx?raw";
import css from "./styles.css?raw";

// Owner, 2026-12-01: controls side by side share one height from the scale
// (24 / 28 / 32), and the icon tiles are Renviel's own neutral ones.
describe("one height per row", () => {
  it("the segmented control is 32 px with its frame (26 + 2 × 3), sm 28", () => {
    expect(segmented).toContain('"h-5.5 px-2 text-caption" : "h-6.5 px-2.5 text-label"');
    expect(segmented).toContain("rounded-lg border border-border bg-background/40 p-0.5");
  });

  it("Customize's CLI chips match the 32 px view picker and search", () => {
    expect(customize).toContain('"flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-label');
    expect(customize).toContain('className="h-8 rounded-lg pl-8 text-label"');
  });

  it("the composer's buttons are 28 px, like its pickers", () => {
    expect(inputGroup).toContain('icon: "size-7 rounded-md p-0 has-[>svg]:p-0"');
    expect(frame.match(/size-7 shrink-0/g)?.length).toBe(2);
    expect(frame).toMatch(/LINE_CHIP =\s*"flex h-7 /);
    expect(chat).not.toContain("<InputGroupButton");
  });

  it("the session tabs are as tall as the + beside them", () => {
    expect(tabs).toContain("session-tab group/tab relative flex h-7");
  });
});

describe("icon tiles", () => {
  it("carry no hue or glow", () => {
    expect(tile).not.toMatch(/CAT_HUE|hue: number|"--h"/);
    expect(css).not.toContain(".custom-tile");
    const rule = css.slice(css.indexOf(".icon-tile {"), css.indexOf("}", css.indexOf(".icon-tile {")));
    expect(rule).not.toMatch(/hsl|gradient/);
  });
});

describe("Customize's Discover, plainer (owner, 2026-12-01)", async () => {
  const page = (await import("./components/CustomizePage.tsx?raw")).default;
  const hero = (await import("./components/CustomHero.tsx?raw")).default;
  const plugins = (await import("./components/PluginDirectory.tsx?raw")).default;
  it("has no compact hero, no category chips and no picks strip", () => {
    expect(page).not.toContain("ChipGroup");
    expect(page).not.toContain("<Featured");
    expect(page).toContain('{view === "yours" && (');
    expect(hero).not.toContain("compact");
    expect(plugins).not.toContain("function Featured");
  });
});

describe("the rail's count", async () => {
  const flyout = (await import("./components/RailFlyout.tsx?raw")).default;
  it("is smaller than the icon it marks", () => {
    expect(flyout).toContain("data-rail-count");
    expect(flyout).toMatch(/data-rail-count className=\{cn\("[^"]*h-3\.5 min-w-3\.5/);
  });
});
