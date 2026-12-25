import { describe, expect, it } from "vitest";
import autoSrc from "./components/AutomationsSidebar.tsx?raw";
import badgeSrc from "./components/AttentionBadge.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import css from "./styles.css?raw";

// owner, 2026-10-26: the sidebar's counts and the selected session's path are one
// neutral colour in every palette, not orange / blue / red per feature
describe("the sidebar's counts and path are neutral", () => {
  it("every count wears NAV_COUNT", () => {
    expect(autoSrc).toMatch(/className=\{NAV_COUNT\}/);
    const pill = badgeSrc.slice(badgeSrc.indexOf("export function AttentionPill"), badgeSrc.indexOf("export function AttentionDot"));
    expect(pill).toMatch(/NAV_COUNT/);
    expect(pill).not.toMatch(/orange|destructive|AttentionGlyph/);
    const dot = badgeSrc.slice(badgeSrc.indexOf("export function AttentionDot"));
    expect(dot).toMatch(/bg-foreground/);
    expect(dot).not.toMatch(/orange|destructive/);
    expect(autoSrc).not.toMatch(/(bg|text)-ring/);
  });

  it("the selected path and its branch use the foreground, not the accent", () => {
    const rule = css.slice(css.indexOf('.sb-tree > .sb-node[data-path="through"]::after'));
    expect(rule.slice(0, rule.indexOf("}"))).not.toMatch(/--ring/);
    expect(sidebarSrc).not.toMatch(/(bg|text|border)-ring/);
  });
});

describe("the sidebar's top nav", () => {
  it("keeps every row's count at the same right edge", () => {
    // a row with a SidebarMenuAction (a hover "+") keeps 32px free at its right
    // even while not hovered (ui/sidebar: group-has-data-[sidebar=menu-action]),
    // so Customize's logos and Scheduled tasks' count sat left of the others
    // (owner, 2026-10-25: no hover "+" there, a click on the row is the way in)
    for (const src of [sidebarSrc, autoSrc]) {
      expect(src).not.toContain("SidebarMenuAction");
      expect(src).not.toContain("group-hover/menu-item:pr-8");
      expect(src).not.toContain("group-hover/menu-item:hidden");
    }
  });
});
