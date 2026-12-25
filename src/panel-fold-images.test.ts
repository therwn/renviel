import { describe, expect, it } from "vitest";
import { nextOpen, readOpen } from "./lib/panel-fold";
import { fitSize } from "./lib/agent-images";
import tasksSrc from "./components/TasksPanel.tsx?raw";
import autoSrc from "./components/AutomationsSection.tsx?raw";

describe("the Tasks panel's folded sections (owner, 2026-11-15)", () => {
  it("start closed and remember what the person opened", () => {
    expect(readOpen(null).size).toBe(0);
    expect(readOpen("not json").size).toBe(0);
    expect([...readOpen('["workflows", 3]')]).toEqual(["workflows"]);
    expect(nextOpen(new Set(), "workflows", true)).toEqual(["workflows"]);
    expect(nextOpen(new Set(["workflows", "automations"]), "workflows", false)).toEqual(["automations"]);
  });
  it("fold the workflows and the scheduled tasks in the panel, not on the page", () => {
    expect(tasksSrc).toMatch(/<FoldSection\s+id="workflows"/);
    expect(autoSrc).toContain('usePanelFold("automations")');
    expect(autoSrc).toContain("const open = wide || foldOpen;");
  });
});

describe("an opened picture fits the window", () => {
  it("keeps its own size when it fits and shrinks, never grows, when it doesn't", () => {
    expect(fitSize(800, 600, { w: 1200, h: 900 })).toEqual({ w: 800, h: 600 });
    expect(fitSize(2400, 1800, { w: 1200, h: 900 })).toEqual({ w: 1200, h: 900 });
    expect(fitSize(1100, 780, { w: 1300, h: 500 })).toEqual({ w: 705, h: 500 });
    expect(fitSize(0, 10, { w: 100, h: 100 })).toEqual({ w: 0, h: 0 });
  });
});
