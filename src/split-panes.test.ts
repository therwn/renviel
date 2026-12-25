// More than one session beside the one on screen, and a pane to its own window
// (lib/split.ts, components/SplitPane.tsx, SplitButton.tsx, Chat's
// SplitPaneButtons; docs/agents/workspace.md "Side by side").
import { describe, expect, it } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LangContext } from "./i18n";
import appSrc from "./App.tsx?raw";
import paneSrc from "./components/SplitPane.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import dragSrc from "./hooks/useSplitDrag.ts?raw";
import { split as splitLocale } from "./locales/split";
import {
  besideDrop,
  besideToggle,
  paneCounter,
  placePane,
  sameGeometry,
  SPLIT_MAX_BESIDE,
  SPLIT_MIN_PANE,
  splitGeometry,
  splitMinSize,
  splitPaneId,
  splitRoom,
  splitShownCount,
} from "./lib/split";
import { SplitButton } from "./components/SplitButton";
import { SplitPaneButtons } from "./components/Chat";

const html = (el: ReactElement, lang: "en" | "tr" = "en") =>
  renderToStaticMarkup(createElement(LangContext.Provider, { value: lang }, el));

describe("several sessions side by side", () => {
  it("takes up to three beside the one on screen", () => {
    expect(SPLIT_MAX_BESIDE).toBeGreaterThanOrEqual(2);
    expect(SPLIT_MAX_BESIDE).toBe(3);
  });

  it("draws as many panes as fit, from the left, and waits with the rest", () => {
    expect(splitRoom(0)).toBe(SPLIT_MAX_BESIDE + 1);
    expect(splitRoom(4 * SPLIT_MIN_PANE)).toBe(4);
    expect(splitRoom(3 * SPLIT_MIN_PANE - 1)).toBe(2);
    // three beside: all four chats need 1440px
    expect(splitShownCount(3, 1440)).toBe(3);
    expect(splitShownCount(3, 1439)).toBe(2);
    expect(splitShownCount(3, 1080)).toBe(2);
    expect(splitShownCount(3, 1079)).toBe(1);
    expect(splitShownCount(3, 719)).toBe(0);
    expect(splitShownCount(1, 5000)).toBe(1);
    // not measured yet: all of them
    expect(splitShownCount(3, 0)).toBe(3);
  });

  it("keeps every panel at least 360px and the minimums under the whole", () => {
    for (const chats of [2, 3, 4]) {
      for (let w = chats * SPLIT_MIN_PANE; w <= 4000; w += 7) {
        const min = splitMinSize(w, chats);
        expect(min * chats, `${chats} chats at ${w}`).toBeLessThanOrEqual(100);
        // whole percent: never more than a pixel or so under 360 (a third is 33%)
        expect((min / 100) * w, `${chats} chats at ${w}`).toBeGreaterThanOrEqual(SPLIT_MIN_PANE - w / 100);
      }
    }
    // the two-chat values are the ones they always were
    expect(splitMinSize(1000)).toBe(36);
    expect(splitMinSize(1000, 2)).toBe(36);
    expect(splitMinSize(2400, 2)).toBe(25);
    // more chats: a lower floor, an even share at most
    expect(splitMinSize(1440, 4)).toBe(25);
    expect(splitMinSize(4000, 4)).toBe(12);
    expect(splitMinSize(1200, 3)).toBe(30);
    expect(splitMinSize(1080, 3)).toBe(33);
  });

  it("follows the panes drawn in App's geometry, by whole steps", () => {
    expect(splitGeometry(1500, 3)).toEqual({ fits: true, shown: 3, min: 24 });
    expect(splitGeometry(1200, 3)).toEqual({ fits: true, shown: 2, min: 30 });
    expect(splitGeometry(800, 3)).toEqual({ fits: true, shown: 1, min: 45 });
    expect(splitGeometry(700, 3).fits).toBe(false);
    expect(splitGeometry(700, 3).shown).toBe(0);
    // a slow drag from 2000 down to 721 with three panes: few states
    let prev = splitGeometry(2000, 3);
    let changes = 0;
    for (let w = 1999; w >= 721; w--) {
      const next = splitGeometry(w, 3);
      if (!sameGeometry(prev, next)) changes++;
      prev = next;
    }
    expect(changes).toBeLessThanOrEqual(45);
  });

  it("keeps the two-chat panel id, so the saved two-chat width still applies", () => {
    expect(splitPaneId(0)).toBe("split-right");
    expect(splitPaneId(1)).toBe("split-right-2");
    expect(splitPaneId(2)).toBe("split-right-3");
    expect(appSrc).toContain('autoSaveId="renviel-split"');
    // react-resizable-panels 4 orders panels by their place in the tree (no `order`)
    expect(appSrc).toContain('<ResizablePanel id="split-left" minSize');
    expect(appSrc).toContain("<ResizablePanel id={splitPaneId(i)} minSize");
  });

  it("places a session: appended, inserted, replacing, trading places, never twice", () => {
    expect(placePane([], "b", "a")).toEqual({ panes: ["b"] });
    expect(placePane(["b"], "c", "a")).toEqual({ panes: ["b", "c"] });
    expect(placePane(["b", "c"], "d", "a", { kind: "insert", index: 0 })).toEqual({ panes: ["d", "b", "c"] });
    // full: only a drop on a pane puts one in
    expect(placePane(["b", "c", "d"], "e", "a")).toEqual({ panes: ["b", "c", "d"], full: true });
    expect(placePane(["b", "c", "d"], "e", "a", { kind: "insert", index: 0 }).full).toBe(true);
    expect(placePane(["b", "c", "d"], "e", "a", { kind: "replace", index: 1 })).toEqual({ panes: ["b", "e", "d"] });
    // already beside: nothing, or the two trade places when dropped on another
    expect(placePane(["b", "c"], "c", "a")).toEqual({ panes: ["b", "c"] });
    expect(placePane(["b", "c"], "c", "a", { kind: "replace", index: 0 })).toEqual({ panes: ["c", "b"] });
    // the one on screen never goes beside itself
    expect(placePane(["b"], "a", "a")).toEqual({ panes: ["b"] });
  });

  it("⌘D closes them all and brings the last ones back", () => {
    const exists = (id: string) => ["a", "b", "c", "d"].includes(id);
    expect(besideToggle({ split: ["b", "c"], activeId: "a", lastBeside: [], exists, recent: [] })).toEqual({ kind: "close" });
    expect(besideToggle({ split: [], activeId: "a", lastBeside: ["b", "c"], exists, recent: ["d"] })).toEqual({ kind: "open", ids: ["b", "c"] });
    // one of them is on screen now, another gone
    expect(besideToggle({ split: [], activeId: "b", lastBeside: ["b", "x", "c"], exists, recent: ["d"] })).toEqual({ kind: "open", ids: ["c"] });
    // none left: the most recent other
    expect(besideToggle({ split: [], activeId: "a", lastBeside: ["x"], exists, recent: ["a", "d"] })).toEqual({ kind: "open", ids: ["d"] });
  });

  it("lands a dragged row on a pane (replace) or beside the chat (insert) while there is room", () => {
    const main = { left: 0, top: 0, right: 1500, bottom: 800 };
    // no pane: the right half, as before
    expect(besideDrop(main, 1000, 10, [], true)?.place).toEqual({ kind: "append" });
    expect(besideDrop(main, 600, 10, [], true)).toBeNull();
    const panes = [
      { left: 500, right: 1000 },
      { left: 1000, right: 1500 },
    ];
    expect(besideDrop(main, 1200, 10, panes, true)).toEqual({
      zone: { left: 1000, top: 0, right: 1500, bottom: 800 },
      place: { kind: "replace", index: 1 },
    });
    expect(besideDrop(main, 700, 10, panes, false)?.place).toEqual({ kind: "replace", index: 0 });
    // the chat on the left: its right half opens one right beside it
    expect(besideDrop(main, 300, 10, panes, true)).toEqual({
      zone: { left: 250, top: 0, right: 500, bottom: 800 },
      place: { kind: "insert", index: 0 },
    });
    expect(besideDrop(main, 100, 10, panes, true)).toBeNull();
    // full: only the panes take a drop
    expect(besideDrop(main, 300, 10, panes, false)).toBeNull();
    expect(besideDrop(main, 1600, 10, panes, true)).toBeNull();
    // the hook reads every pane, and hands the place to App
    expect(dragSrc).toContain('querySelectorAll("[data-split-pane]")');
    expect(dragSrc).toContain("dropRef.current(id, over)");
    expect(dragSrc).not.toMatch(/draggable|dragstart|dataTransfer/);
  });

  it("keeps the backend's flag on while any pane is open", () => {
    const c = paneCounter();
    expect(c.open()).toBe(true);
    expect(c.open()).toBe(false);
    expect(c.open()).toBe(false);
    // closing one of three: still on
    expect(c.close()).toBe(false);
    expect(c.close()).toBe(false);
    expect(c.close()).toBe(true);
    // an extra close never goes negative or switches it again
    expect(c.close()).toBe(false);
    expect(c.open()).toBe(true);
    expect(paneSrc).toContain("if (panesMounted.open()) void api.setSplitPane(true)");
    expect(paneSrc).toContain("if (panesMounted.close()) void api.setSplitPane(false)");
  });

  it("wires the panes to the store App reads (lib/split-panes.ts)", () => {
    expect(appSrc).toContain("const panes = useSyncExternalStore(paneStore.subscribe, paneStore.get);");
    for (const prop of ["onClose={closePane}", "onOpenHere={paneHere}", "onPopOut={popOutPane}", "onPick={openBeside}", "onOpenBeside={openBeside}"])
      expect(appSrc, prop).toContain(prop);
    expect(appSrc).toContain("const closePane = paneStore.close;");
    expect(appSrc).toContain("const paneHere = paneStore.here;");
    expect(appSrc).toContain("const openBeside = paneStore.open;");
    expect(appSrc).toContain("useCallback((id: string) => void paneStore.popOut(id), [paneStore])");
    expect(appSrc).toContain("useEffect(() => paneStore.leftIs(active?.id ?? null), [panes, active?.id, paneStore]);");
    // the pane stays a session window's host, never a second App
    expect(paneSrc).toContain("useSessionWindow(sessionId)");
    expect(paneSrc).toContain("data-split-pane={sessionId}");
    // ⌘F / ⌘; / a dropped file: the pane holding focus (any of them)
    expect(chatSrc).toContain('const inPane = !!a?.closest?.("[data-split-pane]");');
    expect(chatSrc).toContain("data-testid=\"split-popout-menu\"");
    // the draft MOVES to the window: the sidebar's / the left chat's "Open in
    // a window" drops the main copy once the window is open, and the chat on
    // screen lets go of it (no unmount save brings it back)
    expect(appSrc).toContain("dropDraft: dropCarriedDraft,");
    expect(appSrc).toContain("useCallback((id: string) => void paneStore.openWindow(id), [paneStore])");
    expect(chatSrc).toContain("onDraftMove((d) => {");
    expect(chatSrc).toMatch(/draftRef\.current = "";\s+attachmentsRef\.current = \[\];\s+quotesRef\.current = \[\];\s+pendingSave\.current = null;/);
  });

  it("draws a pane's header buttons: its own window and close", () => {
    const one = html(createElement(SplitPaneButtons, { split: { close: () => {}, popOut: () => {} } }));
    expect(one).toContain('data-testid="split-popout"');
    expect(one).toContain('aria-label="Open in its own window"');
    expect(one).toContain('aria-label="Close the side-by-side view"');
    const many = html(createElement(SplitPaneButtons, { split: { close: () => {}, many: true } }));
    expect(many).not.toContain("split-popout");
    expect(many).toContain('aria-label="Remove from the side-by-side view"');
    const tr = html(createElement(SplitPaneButtons, { split: { close: () => {}, many: true, popOut: () => {} } }), "tr");
    expect(tr).toContain('aria-label="Kendi penceresinde aç"');
    expect(tr).toContain('aria-label="Yan yana görünümden çıkar"');
  });

  it("draws the header's button for several panes", () => {
    const base = {
      open: false,
      onOpenChange: () => {},
      sessions: [],
      profiles: [],
      activeId: "a",
      onPick: () => {},
      onClose: () => {},
    };
    const none = html(createElement(SplitButton, { ...base, panes: [], suspended: false }));
    expect(none).toContain('aria-pressed="false"');
    const two = html(createElement(SplitButton, { ...base, panes: ["b", "c"], suspended: false }));
    expect(two).toContain('aria-pressed="true"');
    expect(two).toContain("Close the side-by-side view");
    const hidden = html(createElement(SplitButton, { ...base, panes: ["b", "c"], suspended: true }));
    expect(hidden).toContain("too narrow for every session beside");
    const oneHidden = html(createElement(SplitButton, { ...base, panes: ["b"], suspended: true }));
    expect(oneHidden).toContain("too narrow for two sessions");
  });

  it("has every new text in both languages", () => {
    for (const k of ["split.closePane", "split.popOut", "split.full", "split.suspendedSome", "split.dropHere"] as const) {
      expect(splitLocale.en[k], k).toBeTruthy();
      expect(splitLocale.tr[k], k).toBeTruthy();
      expect(splitLocale.en[k]).not.toMatch(/—/);
      expect(splitLocale.tr[k]).not.toMatch(/—/);
    }
    // a session that won't fit takes the rightmost pane drawn: nothing to say
    expect(Object.keys(splitLocale.en)).not.toContain("split.narrowMore");
    expect(splitLocale.en["split.full"]).toContain("{n}");
    expect(splitLocale.tr["split.full"]).toContain("{n}");
  });
});
