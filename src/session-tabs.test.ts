import { describe, expect, it, vi } from "vitest";
import { SLIDE_MS, slideWidths } from "./components/SessionTabs";
import { closeTab, dropIndex, keepLiving, moveTab, openTab, stepTab } from "./lib/tabs";
import { projectHue } from "./lib/sidebar-list";
import tabsSrc from "./components/SessionTabs.tsx?raw";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import editorSrc from "./components/EditorView.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import css from "./styles.css?raw";

// Owner, 2026-11-30: the
// open sessions as pill tabs in the window's top bar, the chat's header moved
// up there, and the list's calm rows.
describe("session tabs", () => {
  it("opens a session's tab next to the one in front, once", () => {
    expect(openTab(["a", "b"], "c", "a")).toEqual(["a", "c", "b"]);
    expect(openTab(["a", "b"], "c", null)).toEqual(["a", "b", "c"]);
    expect(openTab(["a", "b"], "b", "a")).toEqual(["a", "b"]);
  });

  it("closing the one in front brings its right neighbour, else its left, else none", () => {
    expect(closeTab(["a", "b", "c"], "b", "b")).toEqual({ tabs: ["a", "c"], front: "c" });
    expect(closeTab(["a", "b", "c"], "c", "c")).toEqual({ tabs: ["a", "b"], front: "b" });
    expect(closeTab(["a"], "a", "a")).toEqual({ tabs: [], front: null });
    expect(closeTab(["a", "b"], "a", "b")).toEqual({ tabs: ["b"], front: "b" });
  });

  it("moves, steps round the ends, forgets deleted sessions", () => {
    expect(moveTab(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(stepTab(["a", "b", "c"], "c", 1)).toBe("a");
    expect(stepTab(["a", "b", "c"], "a", -1)).toBe("c");
    expect(keepLiving(["a", "b", "c"], new Set(["a", "c"]))).toEqual(["a", "c"]);
  });

  it("drops a dragged tab past the middle of a neighbour", () => {
    const lefts = [0, 104, 208];
    const widths = [100, 100, 100];
    expect(dropIndex(lefts, widths, 0, 40)).toBe(0);
    expect(dropIndex(lefts, widths, 0, 110)).toBe(1);
    expect(dropIndex(lefts, widths, 0, 220)).toBe(2);
    expect(dropIndex(lefts, widths, 2, -170)).toBe(1);
    expect(dropIndex(lefts, widths, 2, -220)).toBe(0);
  });

  it("are opaque pills, white with a hairline on the light theme, and drag without re-rendering", () => {
    expect(css).toContain("--tab: var(--background);");
    expect(css).toContain("--tab-front: color-mix(in oklab, var(--foreground) 15%, var(--ground));");
    expect(tabsSrc).toContain('on ? "max-w-[220px] flex-[0_0_auto]');
    expect(tabsSrc).toContain("min-w-[46px]");
    // no drag region on the tabs (a Radix menu in one never opens on macOS)
    expect(tabsSrc.slice(0, tabsSrc.indexOf('data-testid="tabs-new"'))).not.toMatch(/<div[^>]*role="tab"[^>]*data-tauri-drag-region/);
    expect(appSrc).toContain("leftWidth={list && !fullPage ? RAIL_W + (parseInt(sidebarW, 10) || LIST_W) : undefined}");
  });

  // 2026-12-07: titles sat too far right, after an idle tab's empty state box
  it("an idle tab starts with its title, a state that says something takes room", () => {
    expect(tabsSrc).toContain('{a.state !== "idle" && <RowState attention={a} />}');
    expect(tabsSrc).not.toContain("              <RowState attention={a} />\n");
  });

  it("takes the chat's and the editor's header in the main window only", () => {
    expect(chatSrc).toContain("{!inStrip && (");
    expect(chatSrc).toContain("strip.tabMenu");
    expect(editorSrc).toContain("{inStrip && strip?.tools ? (");
    expect(chatSrc).toContain("<ViewSwitch view={props.view} onChange={props.onView} iconOnly />");
  });
});

describe("the calm list", () => {
  it("is 272px until dragged, a width left at the old 208 moves with it", () => {
    expect(sidebarSrc).toContain("export const LIST_W = 272;");
    expect(appSrc).toContain('return !w || w === "208px" ? `${LIST_W}px` : w;');
  });

  it("gives a project a mark of its own, the same every day", () => {
    expect(projectHue("api-server")).toBe(projectHue("api-server"));
    expect(projectHue("api-server")).not.toBe(projectHue("demo"));
  });

  it("keeps a row's height under the pointer and peeks after a moment", () => {
    expect(sidebarSrc).toContain('<span className="flex h-5 shrink-0 items-center gap-1.5 group-hover/session:invisible');
    expect(sidebarSrc).toContain("}, 450);");
    expect(sidebarSrc).toContain('data-testid="session-peek"');
    // the row says the time already (owner, 2026-12-24)
    const peek = sidebarSrc.slice(sidebarSrc.indexOf("const peekCard ="), sidebarSrc.indexOf("const list = ("));
    expect(peek.length).toBeGreaterThan(500);
    expect(peek).not.toContain("shortAgo");
  });

  // 2026-12-08: a switch was abrupt, and the front tab had empty room after its title
  describe("switching, and the front tab's width", () => {
    it("the front tab is as wide as its title (up to 220px), 220px while it is renamed", () => {
      expect(tabsSrc).not.toContain("flex-[0_0_220px]");
      expect(css).toContain(".session-tab[data-tab-front]:has(> [data-tab-menu] input) { flex-basis: 220px; max-width: 220px; }");
      // its title fades at its end only when it doesn't fit
      expect(tabsSrc).toContain('title?.toggleAttribute("data-clip", title.scrollWidth > title.clientWidth + 1);'); // in settle()
      expect(css).toContain(".session-tab[data-tab-front] .session-tab-title:not([data-clip]) { -webkit-mask-image: none; mask-image: none; }");
    });

    it("each tab whose width changed slides from its old width, held free of its flex, min and max", () => {
      const el = (id: string) => {
        const e = { dataset: { tab: id }, animate: vi.fn() };
        return e as unknown as HTMLElement & { animate: ReturnType<typeof vi.fn> };
      };
      const a = el("a"), b = el("b"), c = el("c"), fresh = el("d");
      slideWidths([a, b, c, fresh], new Map([["a", 220], ["b", 46], ["c", 100]]), new Map([["a", 180], ["b", 140], ["c", 100.4], ["d", 90]]));
      expect(a.animate).toHaveBeenCalledTimes(1);
      const [frames, opts] = a.animate.mock.calls[0];
      expect(frames).toEqual([
        { width: "220px", flex: "0 0 auto", minWidth: "0px", maxWidth: "none" },
        { width: "180px", flex: "0 0 auto", minWidth: "0px", maxWidth: "none" },
      ]);
      expect(opts).toMatchObject({ id: "tab-width", duration: SLIDE_MS });
      expect(b.animate).toHaveBeenCalledTimes(1);
      // under a pixel: nothing to slide; a tab that just opened simply appears
      expect(c.animate).not.toHaveBeenCalled();
      expect(fresh.animate).not.toHaveBeenCalled();
    });

    it("reads the widths before React commits, cancels a running slide, and stays still while dragging or with less motion", () => {
      expect(tabsSrc).toMatch(/if \(layoutKey !== lastKey\.current\) \{\s*lastKey\.current = layoutKey;\s*before\.current = stripRef\.current \? tabWidths\(stripRef\.current\) : null;/);
      expect(tabsSrc).toContain("for (const el of strip.querySelectorAll<HTMLElement>(\"[data-tab]\")) for (const a of el.getAnimations()) if (a.id === SLIDE) a.cancel();");
      expect(tabsSrc).toContain('const still = () => !!drag.current?.on || strip.hasAttribute("data-sorting") || reducedMotion();');
      expect(css).toContain("transition: background-color 0.16s ease-out, color 0.16s ease-out, box-shadow 0.16s ease-out;");
    });

    // 2026-12-08
    it("measures the new widths a frame later, once the chat's menu is in the front tab, holding the old ones until then", () => {
      const at = tabsSrc.indexOf("holdWidths(strip, from);");
      const frame = tabsSrc.indexOf("requestAnimationFrame(() => {", at);
      expect(at).toBeGreaterThan(-1);
      expect(frame).toBeGreaterThan(at);
      const body = tabsSrc.slice(frame, tabsSrc.indexOf("return () => {", frame));
      expect(body.indexOf("stopSlides(strip);")).toBeLessThan(body.indexOf("settle(strip, place);"));
      expect(body.indexOf("settle(strip, place);")).toBeLessThan(body.indexOf("slideWidths("));
      // a strip that scrolls moves at once (its scroll would be cut short mid-slide)
      expect(body).toContain("if (still() || strip.scrollWidth > strip.clientWidth + 1) return;");
      // the end of the slide measures the fade again; a growing front title fades meanwhile
      expect(body).toContain("() => settle(strip, false),");
      expect(body).toContain('strip.querySelector("[data-tab-front] .session-tab-title")?.setAttribute("data-clip", "");');
      expect(tabsSrc).toContain("cancelAnimationFrame(frame);");
    });

    it("the clip comes from the final layout; the strip scrolls to the front tab only when the front or the tabs change", () => {
      // the mark (running, waiting…) changes the front tab's width: part of the key
      expect(tabsSrc).toContain('(attention?.get(id) ?? IDLE).state === "idle" ? 0 : 1');
      const settle = tabsSrc.slice(tabsSrc.indexOf("function settle("), tabsSrc.indexOf("function holdWidths("));
      expect(settle).toContain('title?.toggleAttribute("data-clip"');
      expect(settle.indexOf("if (!place) return;")).toBeLessThan(settle.indexOf("strip.scrollLeft"));
      expect(tabsSrc).toContain('const where = `${front ?? ""}\\u0002${shown.join("\\u0001")}`;');
      expect(tabsSrc.match(/strip\.scrollLeft = a - 2;/g)).toHaveLength(1);
      // the chat's menu coming or going (Agent ⇄ Editor) measures the fade again
      expect(tabsSrc).toMatch(/new ResizeObserver\(\(\) => \{\s*if \(!sliding\(strip\)\) settle\(strip, false\);/);
    });

    it("a drag measures the strip when it starts, not on the press (a click on a sliding tab stays put)", () => {
      const down = tabsSrc.slice(tabsSrc.indexOf("const down = "), tabsSrc.indexOf("const move = "));
      expect(down).not.toContain("getBoundingClientRect()");
      expect(down).not.toContain("stopSlides(");
      const move = tabsSrc.slice(tabsSrc.indexOf("const move = "), tabsSrc.indexOf("const up = "));
      expect(move.indexOf("stopSlides(strip);")).toBeGreaterThan(-1);
      expect(move.indexOf("stopSlides(strip);")).toBeLessThan(move.indexOf("getBoundingClientRect()"));
    });

    it("the chat and the editor fade another session in", () => {
      expect(chatSrc).toContain("useSwitchFade(chatRootRef, session.id);");
      expect(editorSrc).toContain("useSwitchFade(rootRef, session.id);");
      expect(editorSrc).toContain('<div ref={rootRef} className="@container/chat');
    });
  });
});
