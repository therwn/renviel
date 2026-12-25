import { describe, expect, it } from "vitest";
import { flipShifts, liveOrder, placeSubset, sameOrder, sameSet } from "./lib/live-sort";
import { DEFAULT_LAYOUT, normalizeLayout, orderTabs, panelsIn } from "./lib/layout";
import dockSrc from "./components/Dock.tsx?raw";
import panelSrc from "./components/OverviewPanel.tsx?raw";
import appSrc from "./App.tsx?raw";

describe("live reordering", () => {
  // three items 100px tall with 10px gaps: middles at 50, 160, 270
  const mids = { a: 50, b: 160, c: 270 };
  const start = ["a", "b", "c"];

  it("moves the dragged item past every middle its centre has crossed", () => {
    expect(liveOrder(start, "a", 50, mids)).toEqual(["a", "b", "c"]);
    expect(liveOrder(start, "a", 161, mids)).toEqual(["b", "a", "c"]);
    expect(liveOrder(start, "a", 300, mids)).toEqual(["b", "c", "a"]);
    expect(liveOrder(start, "c", 10, mids)).toEqual(["c", "a", "b"]);
  });

  it("measures against the start, so a tall and a short item don't swap back and forth", () => {
    // a short item (middle 224) under a tall one (middle 95): one threshold, both ways
    const m = { tall: 95, short: 224 };
    const s = ["tall", "short"];
    for (let c = 230; c > 60; c -= 1) {
      const o = liveOrder(s, "short", c, m);
      expect(o[0] === "short").toBe(c <= 95);
    }
  });

  it("merges a reordered visible list into the whole order", () => {
    expect(placeSubset(["a", "x", "b", "c"], ["c", "a", "b"])).toEqual(["c", "x", "a", "b"]);
    expect(sameOrder(["a"], ["a"])).toBe(true);
  });

  it("slides only a reorder, never a tab that came or went", () => {
    const at = (o: Record<string, number>) => new Map(Object.entries(o));
    // a drag swapped files and terminal: both slide
    expect(flipShifts(["files", "terminal"], at({ files: 0, terminal: 64 }), ["terminal", "files"], at({ terminal: 0, files: 64 }), null)).toEqual([
      ["terminal", 64],
      ["files", -64],
    ]);
    // the dragged one follows the pointer instead
    expect(flipShifts(["a", "b"], at({ a: 0, b: 64 }), ["b", "a"], at({ b: 0, a: 64 }), "a")).toEqual([["b", 64]]);
    // owner, 2026-11-15: Files closed, the other tabs jump to their places
    expect(flipShifts(["files", "terminal", "tasks"], at({ files: 1239, terminal: 1303, tasks: 1389 }), ["terminal", "tasks"], at({ terminal: 1239, tasks: 1325 }), null)).toEqual([]);
    // and opened again
    expect(flipShifts(["terminal", "tasks"], at({ terminal: 1239, tasks: 1325 }), ["files", "terminal", "tasks"], at({ files: 1239, terminal: 1303, tasks: 1389 }), null)).toEqual([]);
    expect(sameSet(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameSet(["a", "b"], ["a", "c"])).toBe(false);
  });

  it("the dock keeps a tab order", () => {
    expect(normalizeLayout({}).order).toEqual(DEFAULT_LAYOUT.order);
    const l = { ...DEFAULT_LAYOUT, open: ["files", "tasks", "changes"] as const } as never;
    const moved = orderTabs(l, ["changes", "files", "tasks"]);
    expect(panelsIn(moved, "right")).toEqual(["changes", "files", "tasks"]);
    expect(normalizeLayout({ order: ["tasks", "nope", "tasks"] }).order[0]).toBe("tasks");
  });

  it("no drop preview: things move while dragged", () => {
    expect(dockSrc).not.toMatch(/DropOverlay/);
    expect(appSrc).not.toMatch(/DropOverlay/);
    expect(panelSrc).not.toMatch(/bg-ring" \/>|lineBefore/);
    expect(panelSrc).toMatch(/useLiveSort/);
    expect(dockSrc).toMatch(/liveOrder/);
  });
});
