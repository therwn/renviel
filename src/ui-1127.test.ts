// The owner's 2026-11-27 batch: back / forward at the window's top left on
// both systems, the tick on the right of a chosen menu item, the session
// row's second line, menus opening from their trigger's left edge, and the
// settings sections' gap. AGENTS.md → UI fixes, 2026-11-27.
import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import dropdownSrc from "./components/ui/dropdown-menu.tsx?raw";
import contextSrc from "./components/ui/context-menu.tsx?raw";
import popoverSrc from "./components/ui/popover.tsx?raw";
import selectSrc from "./components/ui/select.tsx?raw";
import partsSrc from "./components/SettingsParts.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import css from "./styles.css?raw";
import { canGo, emptyNav, forget, go, navStep, visit, NAV_MAX, type Place } from "./lib/nav-history";
import { lastReply, replyHead } from "./lib/session-list";
import { secondLine } from "./lib/sidebar-list";

const all = import.meta.glob("./components/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const P = (sid: string | null, page: Place["page"] = null): Place => ({ sid, page });

describe("back and forward", () => {
  it("walk the places the person looked at, like a browser", () => {
    let h = emptyNav();
    expect(canGo(h, -1)).toBe(false);
    h = visit(h, P("a"));
    h = visit(h, P("a")); // the same place again changes nothing
    h = visit(h, P("b"));
    h = visit(h, P("b", { kind: "customize", tab: "mcp", view: "discover" }));
    expect(h.entries.length).toBe(3);
    const b1 = go(h, -1)!;
    expect(b1.place).toEqual(P("b"));
    const b2 = go(b1.next, -1)!;
    expect(b2.place).toEqual(P("a"));
    expect(go(b2.next, -1)).toBeNull();
    // a new place drops the ones ahead
    const h2 = visit(b2.next, P(null));
    expect(h2.entries.map((p) => p.sid)).toEqual(["a", null]);
    expect(canGo(h2, 1)).toBe(false);
  });

  it("forget a deleted session and keep at most NAV_MAX places", () => {
    let h = emptyNav();
    for (const s of ["a", "b", "a", "c"]) h = visit(h, P(s));
    const f = forget(h, "b");
    expect(f.entries.map((p) => p.sid)).toEqual(["a", "c"]); // the two a's merge
    expect(f.at).toBe(1);
    for (let i = 0; i < NAV_MAX + 10; i++) h = visit(h, P(String(i)));
    expect(h.entries.length).toBe(NAV_MAX);
    expect(h.at).toBe(NAV_MAX - 1);
  });

  it("take ⌘[ ⌘] on macOS and Alt+← → on Windows, nothing else", () => {
    const k = (key: string, m: Partial<KeyboardEvent> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m });
    expect(navStep(k("[", { metaKey: true }), true)).toBe(-1);
    expect(navStep(k("]", { metaKey: true }), true)).toBe(1);
    expect(navStep(k("[", { ctrlKey: true }), true)).toBe(0);
    expect(navStep(k("ArrowLeft", { altKey: true }), false)).toBe(-1);
    expect(navStep(k("ArrowRight", { altKey: true }), false)).toBe(1);
    expect(navStep(k("ArrowLeft", { altKey: true, shiftKey: true }), false)).toBe(0);
    expect(navStep(k("ArrowLeft", { altKey: true, ctrlKey: true }), false)).toBe(0); // AltGr
  });

  it("take ⌘[ ⌘] on Mac layouts that type the brackets with ⌥ or put letters on the bracket keys", () => {
    const k = (key: string, code: string, m: Partial<KeyboardEvent> = {}) => ({ key, code, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...m });
    // Turkish Q: "[" "]" are ⌥8 / ⌥9; German: ⌥5 / ⌥6
    expect(navStep(k("[", "Digit8", { altKey: true }), true)).toBe(-1);
    expect(navStep(k("]", "Digit9", { altKey: true }), true)).toBe(1);
    expect(navStep(k("[", "Digit5", { altKey: true }), true)).toBe(-1);
    // the physical bracket keys type ğ ü on Turkish Q
    expect(navStep(k("ğ", "BracketLeft"), true)).toBe(-1);
    expect(navStep(k("ü", "BracketRight"), true)).toBe(1);
    // a plain character there keeps its own shortcut (German "+" zooms, Dvorak "/")
    expect(navStep(k("+", "BracketRight"), true)).toBe(0);
    expect(navStep(k("/", "BracketLeft"), true)).toBe(0);
    // ⌥⌘ digits that type something else, ⇧ alone, no ⌘, Windows: not navigation
    expect(navStep(k("ª", "Digit8", { altKey: true }), true)).toBe(0);
    expect(navStep(k("{", "BracketLeft", { shiftKey: true }), true)).toBe(0);
    expect(navStep(k("[", "BracketLeft", { shiftKey: true }), true)).toBe(0);
    expect(navStep(k("ğ", "BracketLeft", { metaKey: false }), true)).toBe(0);
    expect(navStep(k("ğ", "BracketLeft", { altKey: true }), true)).toBe(0);
    expect(navStep(k("[", "BracketLeft", { metaKey: false, ctrlKey: true, altKey: true }), false)).toBe(0);
    // so the ⌥⌘digit quick actions leave such a press to back / forward
    const qa = appSrc.slice(appSrc.indexOf("const a = actionForKey(") - 400, appSrc.indexOf("const a = actionForKey("));
    expect(qa).toContain("!navStep(e, IS_MAC)");
  });

  it("sit in the strip on both systems, beside the sidebar's toggle", () => {
    expect(appSrc).toMatch(/<WindowStrip\s+attention=\{attention\.counts\}\s+lights=\{overlayLights\}/);
    expect(appSrc).not.toMatch(/\{overlayLights && <WindowStrip/);
    const strip = appSrc.slice(appSrc.indexOf("function WindowStrip("), appSrc.indexOf("const CODEX_PLAN_WARNED"));
    expect(strip.indexOf("SidebarToggleButton")).toBeLessThan(strip.indexOf('data-testid="nav-back"'));
    expect(strip.indexOf('data-testid="nav-back"')).toBeLessThan(strip.indexOf('data-testid="nav-forward"'));
    // the code editor keeps ⌘[ ⌘] for indenting
    expect(appSrc).toContain('closest?.(".cm-editor")) return;');
  });
});

describe("a chosen menu item", () => {
  it("has a tick on its right, never a dot on its left", () => {
    for (const src of [dropdownSrc, contextSrc]) {
      expect(src).not.toContain("CircleIcon");
      expect(src.match(/pointer-events-none absolute right-2 flex size-3\.5/g)?.length).toBe(2);
      expect(src).not.toContain("absolute left-2");
      expect(src.match(/py-1\.5 pr-8 pl-2\.5/g)?.length).toBe(2);
    }
  });
});

describe("menus and popovers", () => {
  it("open from their trigger's left edge, to the right", () => {
    expect(dropdownSrc).toMatch(/align = "start",/);
    expect(popoverSrc).toMatch(/align = "start",/);
    expect(selectSrc).toMatch(/align = "start",/);
    for (const [f, src] of Object.entries(all)) {
      if (f.includes("/ui/")) continue;
      // the model menu's button ends its line and its side menus open to the
      // left: it hangs from the button's right edge (2026-12-25)
      if (f.endsWith("AccountModelPicker.tsx")) continue;
      expect(src, f).not.toMatch(/align="(end|center)"/);
    }
  });
});

describe("the session row's second line", () => {
  it("is the start of the last reply, else of the request (the twin of main::reply_head)", () => {
    expect(replyHead("\n\n## **Done.** The `auth` fix\nmore")).toBe("Done. The auth fix");
    expect(replyHead("```rust\nfn x() {}\n```\n- 1. step one")).toBe("step one");
    expect(replyHead("12. Twelfth   item\n")).toBe("Twelfth item");
    expect(replyHead("> quoted")).toBe("quoted");
    expect(replyHead("   \n```\nonly code\n```")).toBe("");
    expect([...replyHead("ş".repeat(300))].length).toBe(160);
    const row = (role: string, kind: string, text: string) => ({ role, kind, text });
    expect(lastReply([row("user", "text", "Fix the login loop")])).toBe("Fix the login loop");
    expect(lastReply([row("user", "text", "Fix it"), row("agent", "text", "The problem is X.\nmore"), row("tool", "Bash", "npm test"), row("agent", "thinking", "hmm")])).toBe(
      "The problem is X."
    );
  });

  it("no longer names the account", () => {
    const idle = { state: "idle" } as Parameters<typeof secondLine>[0];
    expect(secondLine(idle, () => "", null, "renviel/fix", "The problem is X.")).toEqual({ tone: "muted", text: "The problem is X.", branch: "fix" });
  });
});

describe("a settings section's title", () => {
  it("keeps its gap above it everywhere but at the top of the page", () => {
    const title = partsSrc.slice(partsSrc.indexOf("export function GroupTitle"));
    expect(title.slice(0, 600)).not.toContain("first:mt-0");
    expect(title.slice(0, 600)).toContain("data-group-title");
    expect(settingsSrc).toMatch(/data-settings-page className="mx-auto w-full max-w-3xl/);
    expect(css).toContain("[data-settings-page] > :first-child > [data-group-title]:first-child");
  });
});

// the second round of the same day: own prices gone, inputs on the UI font,
// the edge light in the island's greys (AGENTS.md → UI fixes, 2026-11-27)
import apiSrc from "./api.ts?raw";
import welcomeSrc from "./components/Welcome.tsx?raw";

describe("own prices and model names", () => {
  it("are gone: no section, no setting, no price book", () => {
    expect(Object.keys(all).some((f) => f.endsWith("/PriceSettings.tsx"))).toBe(false);
    expect(apiSrc).not.toMatch(/price_overrides|model_aliases/);
    expect(settingsSrc).not.toContain("PriceSettings");
    expect(appSrc).not.toContain("setPriceBook");
  });
});

describe("inputs", () => {
  it("are on the UI font, never the monospace one", () => {
    for (const [f, src] of Object.entries(all)) {
      // the whole opening tag: an arrow function's `=>` in onChange isn't its end
      // (the first version stopped there and missed ten fields, 2026-11-27)
      for (const m of src.matchAll(/<(Input|input|textarea|Textarea|InputGroupInput|InputGroupTextarea|InputGroupText)\b(?:=>|[^>])*?>/gs)) {
        expect(m[0], f).not.toMatch(/\bfont-mono\b/);
      }
    }
  });

  it("are found by the check above, onChange arrows and all", () => {
    const tag = `<Input\n  value={x}\n  onChange={(e) => set(e.target.value)}\n  className="font-mono text-label"\n/>`;
    const m = [...tag.matchAll(/<(Input)\b(?:=>|[^>])*?>/gs)][0][0];
    expect(m).toContain("font-mono");
  });
});

describe("the edge light", () => {
  it("is the notch island's greys everywhere, never the spectral colours", () => {
    const spin = css.slice(css.indexOf(".edge-light-spin {"), css.indexOf("@keyframes holo-in"));
    expect(spin).toContain("var(--edge-a) 8%, var(--edge-b) 16%, var(--edge-a) 24%");
    expect(css).toMatch(/\.dark \{\s*--edge-a: rgb\(38 38 42\);\s*--edge-b: rgb\(72 72 80\);/);
    // Welcome's card wears the same composited EdgeLight (2026-12-09: its own
    // ring turned a registered property in a conic-gradient, a repaint every
    // frame), on the card's border, paused behind other windows
    expect(welcomeSrc.match(/<EdgeLight style=\{WL_EDGE\} \/>/g)).toHaveLength(2);
    expect(welcomeSrc).toContain("const WL_EDGE = { inset: -1 } as const;");
    expect(welcomeSrc).not.toMatch(/@property|conic-gradient\(|wl-card::before/);
    expect(css).toContain(':root[data-window="back"] .wl .edge-light-spin,');
    // its mark is a mark, not a loader: one reveal, then still
    expect(welcomeSrc).toContain('<DotMatrixLoader size={64} label="" once className="mx-auto mb-4 block" />');
    expect(welcomeSrc).not.toContain("rgb(125 211 252)");
  });
});

describe("a menu's headings and rows", () => {
  it("start at one left edge (owner, 2026-11-27: a heading left of indented rows)", async () => {
    const select = (await import("./components/ui/select.tsx?raw")).default as string;
    const flyout = (await import("./components/RailFlyout.tsx?raw")).default as string;
    for (const [name, src, label] of [
      ["dropdown", dropdownSrc, "dropdown-menu-label"],
      ["context", contextSrc, "context-menu-label"],
      ["select", select, "select-label"],
    ] as const) {
      const at = src.indexOf(`data-slot="${label}"`);
      expect(src.slice(at, at + 300), name).toMatch(/px-2\.5/);
    }
    // every row kind keeps the same 10px left
    for (const src of [dropdownSrc, contextSrc]) expect(src).not.toMatch(/data-\[inset\]:pl-8"[\s\S]{0,40}menuitem/);
    expect(select).toMatch(/pr-8 pl-2\.5/);
    // a rail panel's name starts where its rows do (p-1.5 + px-2.5)
    expect(flyout).toContain("pl-4 pr-2");
    // no menu in a component sets its own side padding on a heading or a row
    for (const [f, s] of Object.entries(all)) {
      if (f.includes("/ui/")) continue;
      for (const m of s.matchAll(/<(DropdownMenuLabel|ContextMenuLabel|SelectLabel|DropdownMenuItem|ContextMenuItem|SelectItem)\b[^>]*className="([^"]*)"/g)) {
        expect(m[2], `${f} ${m[1]}`).not.toMatch(/(^|\s)(px|pl)-/);
      }
    }
  });
});
