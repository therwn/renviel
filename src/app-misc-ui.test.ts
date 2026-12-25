import { describe, expect, it } from "vitest";
import { approvalToastId, composerLift, floatingOpenIn, isModalDialog, modalOpenIn, toasterLift, toasterPlace, type DialogLike } from "./lib/toasts";
import { headerColumns, titleColumn } from "./lib/title-first";
import { explorerOpen, hiddenByView, setExplorerOpen, togglesExplorer } from "./lib/editor-explorer";

import css from "./styles.css?raw";

const SOURCES = import.meta.glob(
  ["./App.tsx", "./components/SessionWindow.tsx", "./components/BrowserView.tsx", "./components/Chat.tsx", "./components/EditorView.tsx", "./components/ui/sonner.tsx"],
  { query: "?raw", import: "default", eager: true }
) as Record<string, string>;
const src = (p: string) => SOURCES[p] ?? "";

// Small app fixes: approval toasts, toasts and dialogs, the header's title
// column, one file tree in the editor, and the toast stack

describe("approval toasts", () => {
  it("have one id per session", () => {
    expect(approvalToastId("s1")).toBe("approval:s1");
    expect(approvalToastId("s1")).not.toBe(approvalToastId("s2"));
  });

  it("carry it at every call site, the event and the resync", () => {
    const app = src("./App.tsx");
    const sites = app.split(/toast\(tt\([^)]*ws\.approval\.toast/).slice(1);
    expect(sites.length).toBe(2);
    for (const rest of sites) expect(rest.slice(0, 300)).toMatch(/id: approvalToastId\(/);
    // the avatar takes them over where its face can show
    // only the toast is left out: the card itself must still reach the session's live rows
    expect(app).toContain("if (away && !lioRef.current(session_id, event)) {");
    expect(app).not.toMatch(/lioRef\.current\(session_id, event\)\) return/);
    expect(app).toContain("if (lioRef.current(sid, approvals[approvals.length - 1])) continue;");
    expect(app).toContain("if (modalOpen || browserFull || highLayerOpen() || !faceOnScreen()) return false;");
  });
});

function el(attrs: Record<string, string>, inPopper = false): DialogLike {
  return {
    getAttribute: (n) => attrs[n] ?? null,
    hasAttribute: (n) => n in attrs,
    closest: (sel) => (inPopper && sel.includes("popper") ? {} : null),
  };
}

describe("toasts and modal dialogs", () => {
  it("know an open modal dialog from a popover, a transcript card and a closing one", () => {
    expect(isModalDialog(el({ role: "dialog", "data-state": "open" }))).toBe(true);
    expect(isModalDialog(el({ role: "alertdialog" }))).toBe(true);
    expect(isModalDialog(el({ role: "dialog" }, true))).toBe(false);
    expect(isModalDialog(el({ role: "alertdialog", "data-inline-card": "" }))).toBe(false);
    expect(isModalDialog(el({ role: "dialog", "data-state": "closed" }))).toBe(false);
    expect(isModalDialog(el({ role: "menu" }))).toBe(false);
  });

  it("look only outside the app's root, where Radix portals its dialogs", () => {
    const portal = { id: "", ...el({}), querySelectorAll: () => [el({ role: "dialog", "data-state": "open" })] };
    const root = { id: "root", ...el({}), querySelectorAll: () => [el({ role: "dialog" })] };
    const body = (kids: unknown[]) => ({ children: kids }) as unknown as Parameters<typeof modalOpenIn>[0];
    expect(modalOpenIn(body([root]))).toBe(false);
    expect(modalOpenIn(body([root, portal]))).toBe(true);
  });

  it("go to the top while a modal is open, left of the browser pane otherwise", () => {
    expect(toasterPlace({ modal: false, browserRight: false })).toBe("bottom-right");
    expect(toasterPlace({ modal: false, browserRight: true })).toBe("bottom-left");
    // the pane is hidden under a modal, so the top wins either way
    expect(toasterPlace({ modal: true, browserRight: true })).toBe("top-center");
    expect(toasterPlace({ modal: true, browserRight: false })).toBe("top-center");
  });

  it("stop above Settings' Cancel and Save, which a page's footer holds", () => {
    expect(toasterLift(false)).toBeUndefined();
    // the footer: py-3 around a 36px button, and the card's margin under it
    expect(toasterLift(true)).toBeGreaterThan(24 + 36 + 8);
    expect(src("./App.tsx")).toContain("lift={toasterLift(showSettings)}");
    expect(src("./components/ui/sonner.tsx").match(/ffset=\{\{ top: 8, bottom \}\}/g)).toHaveLength(2);
    expect(src("./components/ui/sonner.tsx")).toContain("const bottom = lift ?? over");
  });

  it("stay over the message box, whose Send is in their corner", () => {
    const box = (left: number, right: number, top: number, bottom: number) => ({ left, right, top, bottom, width: right - left });
    const corner = { left: 900, right: 1256 };
    expect(composerLift([box(349, 963, 724, 833)], corner, 850)).toBe(134);
    // two panes: the higher box counts
    expect(composerLift([box(349, 780, 724, 833), box(822, 1252, 680, 833)], corner, 850)).toBe(178);
    // beside it, above a dock, in the middle of the start view, not drawn, or with no room over it
    for (const b of [box(349, 880, 724, 833), box(349, 963, 420, 530), box(349, 963, 300, 420), box(0, 0, 0, 0), box(349, 963, 60, 833)])
      expect(composerLift([b], corner, 850)).toBeUndefined();
    expect(composerLift([], corner, 850)).toBeUndefined();
  });

  it("a menu, a list or a dialog over the app is known by its portal", () => {
    const portal = (state: string | null, hit: boolean) => ({ id: "", matches: () => false, querySelectorAll: () => (hit ? [{ getAttribute: () => state }] : []) });
    const body = (kids: unknown[]) => ({ children: kids }) as unknown as Parameters<typeof floatingOpenIn>[0];
    expect(floatingOpenIn(body([{ ...portal(null, true), id: "root" }]))).toBe(false);
    expect(floatingOpenIn(body([portal("open", true)]))).toBe(true);
    expect(floatingOpenIn(body([portal("closed", true)]))).toBe(false);
    expect(floatingOpenIn(body([portal(null, false)]))).toBe(false);
  });

  it("are placed by that rule in both kinds of window", () => {
    expect(src("./App.tsx")).toMatch(/<Toaster\s+position=\{toasterPlace\(\{\s*modal: modalOpen,/);
    expect(src("./components/SessionWindow.tsx")).toMatch(/<Toaster position=\{toasterPlace\(\{ modal: modalOpen/);
  });

  it("keep the browser pane above the bottom ones (the 8px rule stays)", () => {
    const bv = src("./components/BrowserView.tsx");
    expect(bv).toMatch(/clearAbove\(h, toastBoxes\(\)\)/);
  });
});

describe("the toast stack", () => {
  it("hides a back card's content and keeps it within the front card's width", () => {
    expect(css).toMatch(/\.rv-toast\[data-expanded="false"\]\[data-front="false"\] > \* \{\s*opacity: 0;/);
    expect(css).toMatch(/--rv-front-w/);
    expect(src("./components/ui/sonner.tsx")).toMatch(/--rv-front-w/);
  });

  it("never stretches a card to the window (its height would go stale)", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 600px)"));
    expect(phone).toMatch(/\.rv-toast \{\s*width: max-content;/);
  });

  it("centres the top list without a -50% translate", () => {
    expect(css).toMatch(/\[data-sonner-toaster\]\[data-x-position="center"\]\[data-y-position\] \{[^}]*transform: none;/);
  });
});

describe("the header's title column", () => {
  // 900×600 with the right dock open: a 463px header, padding left out
  const base = { avail: 431, middle: 144, right: 84, gap: 12 };

  it("keeps equal halves while the title fits its half", () => {
    expect(titleColumn({ ...base, need: 100 })).toBeNull();
    expect(headerColumns(null)).toBe("");
  });

  it("borrows the right column's spare room, no more than it needs", () => {
    // half = (431 - 144 - 24) / 2 = 131.5
    expect(titleColumn({ ...base, need: 143 })).toBe(143);
    expect(headerColumns(143)).toBe("143px auto minmax(0, 1fr)");
  });

  it("rounds a fractional need up, never down into an ellipsis", () => {
    expect(titleColumn({ ...base, need: 142.4 })).toBe(143);
    expect(titleColumn({ ...base, need: 207.4, avail: 560 })).toBe(208);
  });

  it("never takes the icons' room", () => {
    // room = 431 - 144 - 84 - 24 = 179
    expect(titleColumn({ ...base, need: 400 })).toBe(179);
  });

  it("gives up when the icons already need more than half", () => {
    expect(titleColumn({ ...base, right: 200, need: 400 })).toBeNull();
  });

  it("is used by both view headers", () => {
    expect(src("./components/Chat.tsx")).toMatch(/useTitleFirst\(titleColRef/);
    expect(src("./components/EditorView.tsx")).toMatch(/useTitleFirst\(titleColRef/);
  });
});

describe("one file tree in the editor", () => {
  it("hides the Files tab while the editor is on screen", () => {
    expect(hiddenByView(true)).toEqual(["files"]);
    expect(hiddenByView(false)).toEqual([]);
  });

  it("makes the Files toggle the explorer's there", () => {
    expect(togglesExplorer("files", true)).toBe(true);
    expect(togglesExplorer("files", false)).toBe(false);
    expect(togglesExplorer("terminal", true)).toBe(false);
  });

  it("shares the explorer's state between the editor and App", () => {
    const was = explorerOpen();
    setExplorerOpen((o) => !o);
    expect(explorerOpen()).toBe(!was);
    setExplorerOpen(was);
    expect(src("./components/EditorView.tsx")).toMatch(/useExplorerOpen\(\)/);
    expect(src("./App.tsx")).toMatch(/hiddenByView\(editorShown\)/);
  });
});
