// The ui/ primitives' enter / exit motion (2026-12-08: no abrupt
// opening or closing): their shadcn classes came from tw-animate-css, which the
// app never had, so every dialog, menu, popover, select, sheet and tooltip
// opened and closed in one frame. styles.css defines the ones in use.
import { describe, expect, it, vi } from "vitest";
import css from "./styles.css?raw";
import { closeFocus, isClosing, keepMovedFocus } from "./lib/layers";

const sources = import.meta.glob("./**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const FAMILY = /(?<![\w-])(animate-in|animate-out|(?:fade|zoom)-(?:in|out)-\d+|slide-(?:in-from|out-to)-(?:top|bottom|left|right)(?:-\d+)?)(?![\w-])/g;

describe("enter / exit motion", () => {
  it("defines every animate-in / fade / zoom / slide class the app uses", () => {
    const used = new Set<string>();
    for (const src of Object.values(sources)) for (const m of src.matchAll(FAMILY)) used.add(m[1]);
    expect(used.size).toBeGreaterThan(10);
    for (const cls of used) {
      // a numbered class is covered by its `-*` utility, a bare one by its own
      const root = /-\d+$/.test(cls) ? `${cls.replace(/-\d+$/, "")}-*` : cls;
      expect(css, cls).toContain(`@utility ${root} {`);
    }
  });

  it("animates from and to the values, 150ms unless duration-* / ease-* say otherwise", () => {
    // an entrance leaves no transform behind (WebKit blurs text under one); an exit holds its last frame and takes no click
    expect(css).toMatch(/@utility animate-in \{ animation: rv-enter var\(--tw-duration, 150ms\) var\(--tw-ease, ease-out\) backwards; \}/);
    expect(css).toMatch(/@utility animate-out \{ animation: rv-exit var\(--tw-duration, 150ms\) var\(--tw-ease, ease-in\) forwards; pointer-events: none; \}/);
    expect(css).toMatch(/@keyframes rv-enter \{\s*from \{\s*opacity: var\(--tw-enter-opacity, 1\);/);
    expect(css).toMatch(/@keyframes rv-exit \{\s*to \{\s*opacity: var\(--tw-exit-opacity, 1\);/);
  });

  it("keeps the values on the element that sets them (a menu in a dialog doesn't take its zoom)", () => {
    for (const v of ["enter-opacity", "enter-scale", "enter-translate-x", "enter-translate-y", "exit-opacity", "exit-scale", "exit-translate-x", "exit-translate-y"])
      expect(css).toContain(`@property --tw-${v} { syntax: "*"; inherits: false; }`);
  });

  it("is cut short by reduced motion, so Radix still sees the animation end", () => {
    expect(css).toMatch(/:root\[data-motion="reduce"\] \*,[\s\S]{0,120}animation-duration: 0\.001ms !important;/);
  });
});

// what a closing layer (kept mounted ~150ms while it fades) must not do
describe("a layer on its way out", () => {
  const el = (state: string | null, wrapperOf?: string) => ({
    getAttribute: (k: string) => (k === "data-state" ? state : null),
    hasAttribute: (k: string) => k === "data-radix-popper-content-wrapper" && wrapperOf !== undefined,
    querySelector: () => (wrapperOf === "closed" ? {} : null),
  }) as unknown as Element;

  it("doesn't count as open", () => {
    expect(isClosing(el("closed"))).toBe(true);
    expect(isClosing(el("open"))).toBe(false);
    expect(isClosing(el(null, "closed"))).toBe(true);
    expect(isClosing(el(null, "open"))).toBe(false);
    for (const [file, src] of Object.entries(sources)) expect(src, file).not.toContain('document.querySelector("[role=dialog]")');
    expect(sources["./components/BrowserView.tsx"]).toContain("!isTooltip(el) && !isInline(el) && !isClosing(el)");
  });

  it("doesn't take back the focus an item moved", () => {
    const run = (active: unknown) => {
      vi.stubGlobal("document", { activeElement: active, body: "BODY" });
      const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      keepMovedFocus(e as unknown as Event);
      vi.unstubAllGlobals();
      return e.defaultPrevented;
    };
    expect(run({ closest: () => null })).toBe(true); // the composer, a dialog it opened
    expect(run({ closest: () => ({}) })).toBe(false); // still on the closing menu's item: back to the trigger
    expect(run("BODY")).toBe(false);
    // the caller's own handler first; it can still decide
    const own = vi.fn((e: Event) => e.preventDefault());
    const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    closeFocus(own)(e as unknown as Event);
    expect(own).toHaveBeenCalled();
    for (const f of ["dropdown-menu", "context-menu", "popover", "dialog"])
      expect(sources[`./components/ui/${f}.tsx`], f).toContain("onCloseAutoFocus={closeFocus(onCloseAutoFocus)}");
  });

  it("keeps drawing what it showed", async () => {
    const lastSrc = (await import("./lib/use-last.ts?raw")).default as string;
    expect(lastSrc).toMatch(/if \(value != null\) last\.current = value;/);
    for (const f of ["DeviceAsk", "ImageGenAsk", "ComputerUseAsk", "IssueQueueDialog", "EditorView", "Chat", "Compare", "SubagentThread"])
      expect(sources[`./components/${f}.tsx`], f).toMatch(/useLast\(/);
    // the picker clears its search as it opens, and finds its own panel, not another pane's closing one
    const picker = sources["./components/AccountModelPicker.tsx"];
    expect(picker).toContain("const close = () => setOpen(false);");
    expect(picker).toContain("const panel = () => panelRef.current;");
    expect(picker).not.toContain('document.querySelector<HTMLElement>(\'[data-testid="account-model-panel"]\')');
  });
});
