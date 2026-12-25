// The code behind a visual (lib/visual-code.ts, components/VisualCode.tsx,
// visuals.rs visual_code): the card's button, the right side's Code panel.
import { describe, expect, it } from "vitest";
import { codeKind, sameVisual } from "./lib/visual-code";
import { DEFAULT_LAYOUT, isVisible, normalizeLayout, PANELS, showPanel } from "./lib/layout";
import app from "./App.tsx?raw";
import chat from "./components/Chat.tsx?raw";
import card from "./components/VisualCard.tsx?raw";
import view from "./components/VisualCode.tsx?raw";
import main from "../src-tauri/src/main.rs?raw";

describe("a visual's code", () => {
  it("names what the agent wrote", () => {
    expect(codeKind('<svg viewBox="0 0 1 1"/>')).toBe("SVG");
    expect(codeKind('\n<?xml version="1.0"?>\n<!-- a -->\n<svg\n width="1"></svg>')).toBe("SVG");
    expect(codeKind("<div><svg></svg></div>")).toBe("HTML");
    expect(codeKind("<svgx></svgx>")).toBe("HTML");
    expect(codeKind("")).toBe("HTML");
  });

  it("knows a visual whatever version is shown", () => {
    expect(sameVisual({ session: "s", id: "a" }, { session: "s", id: "a", version: 2 })).toBe(true);
    expect(sameVisual({ session: "s", id: "a" }, { session: "t", id: "a" })).toBe(false);
    expect(sameVisual(null, null)).toBe(false);
  });

  it("is a panel that needs a visual: it never comes back open on its own", () => {
    expect(PANELS).toContain("code");
    const open = showPanel(DEFAULT_LAYOUT, "code");
    expect(isVisible(open, "code")).toBe(true);
    expect(normalizeLayout(open).open).toEqual([]);
    // a layout stored before the panel existed gets its place
    const { code: _, ...slot } = DEFAULT_LAYOUT.slot;
    const old = normalizeLayout({ ...DEFAULT_LAYOUT, slot, order: PANELS.filter((p) => p !== "code") });
    expect(old.slot.code).toBe("right");
    expect(old.order).toContain("code");
    // only beside the session it was opened in, which a fork's visuals don't name
    expect(app).toContain("visualCode.shownIn === active?.id");
    expect(app).toContain("setVisualCode(v && { ...v, shownIn: activeRef.current?.id });");
    // over a dialog's own visual the panel couldn't be reached: under the visual there
    expect(chat).toMatch(/<VisualCodeContext\.Provider value=\{null\}>\s*<VisualCard session=\{shownVisual\.owner \?\? session\.id\}/);
  });

  it("is text in the app's document, never markup", () => {
    expect(view).toContain("el.textContent = code");
    expect(view).not.toMatch(/innerHTML|dangerouslySetInnerHTML|srcDoc|<iframe/);
    expect(main).toContain("visuals::visual_code,");
    // where there are no panels, under the visual
    expect(card).toContain("{!codeHost && inline && <VisualCodeInline");
  });
});
