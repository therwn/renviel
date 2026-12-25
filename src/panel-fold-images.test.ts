import { describe, expect, it } from "vitest";
import { nextOpen, readOpen } from "./lib/panel-fold";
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
