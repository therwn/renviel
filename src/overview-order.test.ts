import { describe, expect, it } from "vitest";
import { moveBlock, orderedIds, staysPut, stepBlock } from "./lib/overview-order";
import panelSrc from "./components/OverviewPanel.tsx?raw";

const IDS = ["env", "context", "mcp", "changes", "outputs", "work"];

describe("the blocks' order", () => {
  it("keeps a saved order, adds new blocks, drops gone ones", () => {
    expect(orderedIds(IDS, null)).toEqual(IDS);
    expect(orderedIds(IDS, ["work", "gone", 3, "env", "work"])).toEqual(["work", "env", "context", "mcp", "changes", "outputs"]);
  });

  it("moves a block before another or to the end", () => {
    expect(moveBlock(IDS, "work", "env")).toEqual(["work", "env", "context", "mcp", "changes", "outputs"]);
    expect(moveBlock(IDS, "env", null)).toEqual(["context", "mcp", "changes", "outputs", "work", "env"]);
    expect(moveBlock(IDS, "env", "env")).toEqual(IDS);
  });

  it("steps among the blocks shown (a hidden one is skipped)", () => {
    const shown = ["env", "context", "mcp", "changes", "work"];
    expect(stepBlock(IDS, shown, "work", -1)).toEqual(["env", "context", "mcp", "work", "changes", "outputs"]);
    expect(stepBlock(IDS, shown, "changes", 1)).toEqual(["env", "context", "mcp", "outputs", "work", "changes"]);
    expect(stepBlock(IDS, shown, "env", -1)).toEqual(IDS);
  });

  it("knows a drop that changes nothing", () => {
    expect(staysPut(IDS, "mcp", "changes")).toBe(true);
    expect(staysPut(IDS, "work", null)).toBe(true);
    expect(staysPut(IDS, "mcp", "context")).toBe(false);
  });

  it("a block has one chevron and its title folds it", () => {
    const src = panelSrc;
    expect(src).not.toContain("ChevronRight");
    expect(src).toMatch(/onClick=\{\(\) => onToggle\(id\)\}/);
  });
});
