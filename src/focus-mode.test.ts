import { describe, expect, it } from "vitest";
import { installFocusMode, KBD_ATTR, walksFocus } from "./lib/focus-mode";
import mainSrc from "./main.tsx?raw";
import css from "./styles.css?raw";

// Owner, 2026-11-30: no focus state while using the app; rings only while
// walking it with Tab.
const files = import.meta.glob("./components/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

function fakeDoc() {
  const attrs = new Set<string>();
  const on: Record<string, (e: unknown) => void> = {};
  return {
    attrs,
    fire: (t: string, e: unknown = {}) => on[t]?.(e),
    doc: {
      documentElement: { setAttribute: (a: string) => attrs.add(a), removeAttribute: (a: string) => attrs.delete(a) },
      addEventListener: (t: string, f: (e: unknown) => void) => (on[t] = f),
      removeEventListener: (t: string) => delete on[t],
    } as unknown as Document,
  };
}

describe("focus rings only while walking with Tab", () => {
  it("turns keyboard mode on with Tab and off with a pointer press", () => {
    const f = fakeDoc();
    const off = installFocusMode(f.doc);
    f.fire("keydown", { key: "a" });
    expect(f.attrs.has(KBD_ATTR)).toBe(false);
    f.fire("keydown", { key: "Tab" });
    expect(f.attrs.has(KBD_ATTR)).toBe(true);
    f.fire("pointerdown");
    expect(f.attrs.has(KBD_ATTR)).toBe(false);
    // ⌘Tab / ⌃Tab switch apps or tabs, they don't walk the page
    expect(walksFocus({ key: "Tab", metaKey: true, ctrlKey: false, altKey: false })).toBe(false);
    expect(walksFocus({ key: "Tab", metaKey: false, ctrlKey: true, altKey: false })).toBe(false);
    off();
  });

  it("is installed in every window and hides rings, outlines and focus borders otherwise", () => {
    expect(mainSrc).toContain("installFocusMode();");
    // a chosen tile or swatch keeps its ring after the click that chose it
    expect(css).toContain('html:not([data-kbd]) :focus:not([aria-checked="true"], [aria-selected="true"], [aria-pressed="true"]) {');
    expect(css).toContain("--tw-ring-shadow: 0 0 #0000 !important;");
    expect(css).toContain("@custom-variant kbd (&:where(:root[data-kbd] *));");
    for (const [f, src] of Object.entries(files)) {
      // a focus border only under kbd:
      expect(src, f).not.toMatch(/(?<![\w:-])(focus-visible|focus):border-/);
      expect(src, f).not.toMatch(/(?<!kbd:)has-\[\[data-slot=input-group-control\]:focus-visible\]/);
    }
  });
});
