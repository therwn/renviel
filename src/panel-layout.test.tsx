// react-resizable-panels 4 (2026-12 dependency upgrade): the app's panels keep
// their percent sizes and their saved layouts, v3's included.
import { afterEach, describe, expect, it } from "vitest";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { layoutKey, layoutStorage, panelIdsOf, percent, v3Layout } from "./lib/panel-layout";
import appSrc from "./App.tsx?raw";
import editorSrc from "./components/EditorView.tsx?raw";
import resizableSrc from "./components/ui/resizable.tsx?raw";
import styles from "./styles.css?raw";

class MemStore {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
}

const g = globalThis as { localStorage?: unknown };
const hadStorage = "localStorage" in g;
const savedStorage = g.localStorage;
afterEach(() => {
  if (hadStorage) g.localStorage = savedStorage;
  else delete g.localStorage;
});

describe("panel sizes", () => {
  it("are percent, as before (v4 reads a bare number as pixels)", () => {
    expect(percent(24)).toBe("24%");
    expect(percent(undefined)).toBeUndefined();
  });

  it("finds the panels a group shows, also inside fragments, in order", () => {
    const tree = [
      createElement(ResizablePanel, { id: "main", key: "1" }),
      null,
      false,
      // a dock's `<>handle, panel</>`
      createElement(Fragment, { key: "2" }, createElement(ResizableHandle), createElement(ResizablePanel, { id: "bottom" })),
    ];
    expect(panelIdsOf(tree, ResizablePanel)).toEqual(["main", "bottom"]);
    expect(panelIdsOf(tree.slice(0, 3), ResizablePanel)).toEqual(["main"]);
    expect(panelIdsOf(createElement("div", { id: "x" }), ResizablePanel)).toEqual([]);
    expect(panelIdsOf(null, ResizablePanel)).toEqual([]);
  });
});

describe("saved layouts", () => {
  // what v3 wrote for `renviel-dock-v2` with the terminal open: ids sorted
  // in the key, sizes in panel order
  const v3 = JSON.stringify({
    main: { expandToSizes: {}, layout: [100] },
    "bottom,main": { expandToSizes: {}, layout: [64, 36] },
  });

  it("reads v3's layout for the same set of panels", () => {
    expect(v3Layout(v3, ["main", "bottom"])).toEqual({ main: 64, bottom: 36 });
    expect(v3Layout(v3, ["main"])).toEqual({ main: 100 });
    expect(v3Layout(v3, ["main", "right"])).toBeNull();
    expect(v3Layout("not json", ["main"])).toBeNull();
    expect(v3Layout(JSON.stringify({ main: { layout: ["x"] } }), ["main"])).toBeNull();
    expect(v3Layout(null, ["main"])).toBeNull();
  });

  it("stands v3's layout in until v4 saved one, then keeps v4's", () => {
    const mem = new MemStore();
    mem.setItem("react-resizable-panels:renviel-dock-v2", v3);
    const s = layoutStorage("renviel-dock-v2", ["main", "bottom"], mem);
    const key = layoutKey("renviel-dock-v2", ["main", "bottom"]);
    expect(key).toBe("react-resizable-panels:renviel-dock-v2:main:bottom");
    expect(JSON.parse(s.getItem(key)!)).toEqual({ main: 64, bottom: 36 });
    s.setItem(key, JSON.stringify({ main: 70, bottom: 30 }));
    expect(JSON.parse(s.getItem(key)!)).toEqual({ main: 70, bottom: 30 });
    // other keys pass straight through
    expect(s.getItem("react-resizable-panels:other")).toBeNull();
  });

  it("never throws when storage does", () => {
    const bad = {
      getItem(): string | null {
        throw new Error("denied");
      },
      setItem(): void {
        throw new Error("full");
      },
    };
    const s = layoutStorage("g", ["a"], bad);
    expect(s.getItem(layoutKey("g", ["a"]))).toBeNull();
    expect(() => s.setItem("k", "v")).not.toThrow();
  });
});

describe("the resizable wrapper on v4", () => {
  it("renders a v4 group: orientation, percent sizes, the separator", () => {
    g.localStorage = new MemStore();
    const html = renderToStaticMarkup(
      createElement(
        ResizablePanelGroup,
        { direction: "vertical", autoSaveId: "t-group" },
        createElement(ResizablePanel, { id: "top", minSize: 20 }, "a"),
        createElement(ResizableHandle),
        createElement(ResizablePanel, { id: "bottom", defaultSize: 30, minSize: 10 }, "b"),
      ),
    );
    expect(html).toContain("data-group");
    expect(html).toContain('data-orientation="vertical"');
    expect(html).toMatch(/flex-direction:\s*column/);
    expect(html).toContain('id="bottom"');
    expect(html).toMatch(/flex-basis:\s*30%/);
    // between the panels of a vertical group the separator is horizontal
    expect(html).toContain('aria-orientation="horizontal"');
  });

  it("clips a panel's content as v3 did, so a small window never scrolls the panel itself", () => {
    g.localStorage = new MemStore();
    const html = renderToStaticMarkup(
      createElement(
        ResizablePanelGroup,
        { direction: "horizontal", autoSaveId: "t-clip" },
        createElement(ResizablePanel, { id: "left", className: "min-w-0" }, "a"),
        createElement(ResizableHandle),
        createElement(ResizablePanel, { id: "right", style: { background: "red" } }, "b"),
      ),
    );
    // v4 puts the className (and `style`) on an inner div it styles
    // `overflow: auto`; that div must stay `overflow: hidden`
    const inner = [...html.matchAll(/<div class="min-w-0" style="([^"]*)"|<div style="([^"]*background:red[^"]*)"/g)];
    expect(inner).toHaveLength(2);
    for (const m of inner) {
      const style = m[1] ?? m[2];
      expect(style).toMatch(/overflow:\s*hidden/);
      expect(style).not.toMatch(/overflow:\s*auto/);
    }
    expect(html).not.toMatch(/overflow:\s*auto/);
  });

  it("no longer uses v3's names or attributes anywhere", () => {
    for (const src of [appSrc, editorSrc, resizableSrc, styles]) {
      expect(src).not.toMatch(/PanelResizeHandle|(?<!Resizable)PanelGroup|ImperativePanelHandle|resize-handle-state|data-panel-group|order=\{\d\}/);
    }
  });
});
