import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import paneSrc from "./components/SplitPane.tsx?raw";
import dragSrc from "./hooks/useSplitDrag.ts?raw";
import type { Session } from "./api";
import {
  besideCandidates,
  besideToggle,
  besideZone,
  isSplitKey,
  sameGeometry,
  SPLIT_MIN_PANE,
  splitFits,
  splitGeometry,
  splitMinSize,
} from "./lib/split";

const s = (id: string, t: number, extra: Record<string, unknown> = {}) =>
  ({ id, messages: [{ ts: t }], updated_at: t, archived_at: null, ...extra }) as unknown as Pick<
    Session,
    "id" | "messages" | "updated_at" | "archived_at"
  >;

const key = (k: Partial<KeyboardEvent>) =>
  ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: "", code: "", ...k }) as KeyboardEvent;

describe("side by side", () => {
  it("fits two of the narrowest chats, and keeps each at least that wide", () => {
    expect(splitFits(2 * SPLIT_MIN_PANE)).toBe(true);
    expect(splitFits(2 * SPLIT_MIN_PANE - 1)).toBe(false);
    // 360 of 1000 = 36%; 360 of 1100 = 32.7 → 33 (whole percent, never under 360px)
    expect(splitMinSize(1000)).toBe(36);
    expect(splitMinSize(1100)).toBe(33);
    expect((splitMinSize(1100) / 100) * 1100).toBeGreaterThanOrEqual(SPLIT_MIN_PANE);
    // a wide area keeps the old 25% floor, a narrow one never asks for over half
    expect(splitMinSize(2400)).toBe(25);
    expect(splitMinSize(600)).toBe(50);
    expect(splitMinSize(0)).toBe(25);
  });

  it("changes App's state only by whole steps while the main area is dragged", () => {
    // every width from 1600 down to 721: how many distinct states a slow drag goes through
    let prev = splitGeometry(1600);
    let changes = 0;
    for (let w = 1599; w >= 721; w--) {
      const next = splitGeometry(w);
      if (!sameGeometry(prev, next)) changes++;
      prev = next;
    }
    expect(changes).toBeLessThanOrEqual(26);
    expect(splitGeometry(719).fits).toBe(false);
    // not measured yet: assume it fits
    expect(splitGeometry(0)).toEqual({ fits: true, min: 25, shown: 1 });
  });

  it("lists the recent sessions without the one on screen or the one beside it", () => {
    const list = [s("a", 5), s("b", 4), s("c", 3), s("old", 1, { archived_at: 9 })];
    const ids = (q: string, split: string | null) =>
      besideCandidates(list, q, (x) => x.id.includes(q), "a", split).map((x) => x.id);
    expect(ids("", null)).toEqual(["b", "c"]);
    expect(ids("", "b")).toEqual(["c"]);
    // typed: archived ones too
    expect(ids("o", null)).toEqual(["old"]);
  });

  it("⌘\\ closes, brings the last one back, else the most recent", () => {
    const exists = (id: string) => ["a", "b", "c"].includes(id);
    expect(besideToggle({ split: "b", activeId: "a", lastBeside: null, exists, recent: [] })).toEqual({ kind: "close" });
    expect(besideToggle({ split: null, activeId: "a", lastBeside: "c", exists, recent: ["b"] })).toEqual({ kind: "open", ids: ["c"] });
    // the last one is now on screen, or gone: the most recent instead
    expect(besideToggle({ split: null, activeId: "c", lastBeside: "c", exists, recent: ["b"] })).toEqual({ kind: "open", ids: ["b"] });
    expect(besideToggle({ split: null, activeId: "a", lastBeside: "x", exists, recent: ["b"] })).toEqual({ kind: "open", ids: ["b"] });
    expect(besideToggle({ split: null, activeId: "a", lastBeside: null, exists, recent: [] })).toEqual({ kind: "none" });
    expect(besideToggle({ split: null, activeId: null, lastBeside: "b", exists, recent: ["b"] })).toEqual({ kind: "none" });
  });

  it("takes ⌘D on macOS and Ctrl+D on Windows, on every layout", () => {
    const mac = (k: Partial<KeyboardEvent>) => isSplitKey(key(k), true);
    const win = (k: Partial<KeyboardEvent>) => isSplitKey(key(k), false);
    expect(mac({ metaKey: true, key: "d", code: "KeyD" })).toBe(true);
    expect(win({ ctrlKey: true, key: "d", code: "KeyD" })).toBe(true);
    // Turkish Q and F, German, French: "d" is a plain key on each (on Turkish
    // F it sits elsewhere: the character decides, not the place)
    expect(mac({ metaKey: true, key: "d", code: "KeyH" })).toBe(true);
    expect(win({ ctrlKey: true, key: "D", code: "KeyD" })).toBe(true);
    // Turkish F's KeyD types "a": not this key
    expect(mac({ metaKey: true, key: "a", code: "KeyD" })).toBe(false);
    // a layout without Latin letters: by the key's place
    expect(mac({ metaKey: true, key: "в", code: "KeyD" })).toBe(true);
    // macOS Ctrl+D is a text field's forward delete; Windows has no ⌘
    expect(mac({ ctrlKey: true, key: "d", code: "KeyD" })).toBe(false);
    expect(win({ metaKey: true, key: "d", code: "KeyD" })).toBe(false);
    expect(mac({ metaKey: true, shiftKey: true, key: "D", code: "KeyD" })).toBe(false);
    expect(mac({ metaKey: true, altKey: true, key: "∂", code: "KeyD" })).toBe(false);
  });

  it("keeps ⌘\\ where \\ is a key of its own, never by place or through AltGr", () => {
    const mac = (k: Partial<KeyboardEvent>) => isSplitKey(key(k), true);
    const win = (k: Partial<KeyboardEvent>) => isSplitKey(key(k), false);
    expect(mac({ metaKey: true, key: "\\", code: "Backslash" })).toBe(true);
    expect(win({ ctrlKey: true, key: "\\", code: "Backslash" })).toBe(true);
    // Turkish Q: the US backslash key types "," there (⌘, = Settings)
    expect(mac({ metaKey: true, key: ",", code: "Backslash" })).toBe(false);
    // Turkish Q / German "\" needs AltGr (Ctrl+Alt on Windows) or Option:
    // typing a backslash into the composer must never toggle the split
    expect(win({ ctrlKey: true, altKey: true, key: "\\", code: "Minus" })).toBe(false);
    expect(mac({ metaKey: true, altKey: true, key: "\\", code: "Minus" })).toBe(false);
    expect(win({ key: "\\", code: "Backslash" })).toBe(false);
  });

  it("lands a dragged row on the right half, or on the pane that is already there", () => {
    const main = { left: 100, top: 0, right: 1100, bottom: 800 };
    expect(besideZone(main, 400, 300)).toBeNull();
    expect(besideZone(main, 700, 300)).toEqual({ left: 600, top: 0, right: 1100, bottom: 800 });
    expect(besideZone(main, 1200, 300)).toBeNull();
    expect(besideZone(main, 700, 900)).toBeNull();
    // a split whose pane begins at 800: only the pane counts
    expect(besideZone(main, 700, 300, 800)).toBeNull();
    expect(besideZone(main, 850, 300, 800)).toEqual({ left: 800, top: 0, right: 1100, bottom: 800 });
  });

  it("wires the doors in App: the header button, ⌘K, the key and the sidebar drag", () => {
    const app = appSrc;
    expect(app).toContain("<SplitButton");
    expect(app).toContain("onOpenBeside={active && !besideFull(panes, shownPanes.length) ? openBesidePicker : undefined}");
    expect(app).toContain("onCloseSplit={panes.length ? closeSplit : undefined}");
    // the key: the "split" shortcut of lib/keybindings.ts (⌘D by default),
    // and the editor's ⌘D stays CodeMirror's
    expect(app).toContain("bindingFor(settingsRef.current?.keybindings, e)");
    expect(app).toMatch(/split: viewRef\.current !== "editor"/);
    // the chat keeps one place in the tree with or without a pane beside it:
    // the group is always drawn, only the pane is conditional
    const ws = app.slice(app.indexOf("const withSplit"), app.indexOf("const openScheduled"));
    expect(ws).toMatch(/=>\s*\(\s*<ResizablePanelGroup/);
    expect(ws).toContain("{splitShown &&");
    expect(ws).toContain("shownPanes.map((id, i) => (");
    // no app state per pixel of the main area's width
    expect(app).not.toMatch(/setMainW\(/);
    expect(app).toContain("onRowDragStart={active ? splitDrag.begin : undefined}");
    // the pane is still a session window's host, never a second App
    const pane = paneSrc;
    expect(pane).toContain("useSessionWindow(sessionId)");
    expect(pane).not.toMatch(/from "\.\.\/App"/);
    // the drag is pointer events, never HTML5 drag and drop (WebView2)
    const drag = dragSrc;
    expect(drag).not.toMatch(/draggable|dragstart|dataTransfer/);
  });
});
