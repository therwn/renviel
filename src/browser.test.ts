import { describe, expect, it } from "vitest";
import {
  clearAbove,
  displayUrl,
  latestWins,
  nextPaneLabel,
  nextTarget,
  overlaps,
  paneBounds,
  uiZoom,
} from "./lib/browser";

// In-app browser helpers (BrowserView.tsx) — the native pane is placed from
// these numbers, so a regression shows up as a page drawn off its panel.

describe("uiZoom", () => {
  it("clamps Settings → Zoom like the app webview does", () => {
    expect(uiZoom(1.1)).toBe(1.1);
    expect(uiZoom(2)).toBe(1.25);
    expect(uiZoom(0.5)).toBe(0.85);
    expect(uiZoom(0)).toBe(1);
    expect(uiZoom(undefined)).toBe(1);
  });
});

describe("paneBounds", () => {
  const holder = { x: 800, y: 80, width: 400, height: 600 };

  it("maps CSS px to logical px at the app zoom", () => {
    expect(paneBounds(holder, 1)).toEqual(holder);
    expect(paneBounds(holder, 1.25)).toEqual({ x: 1000, y: 100, width: 500, height: 750 });
    expect(paneBounds(holder, 0.85)).toEqual({
      x: 800 * 0.85,
      y: 80 * 0.85,
      width: 400 * 0.85,
      height: 600 * 0.85,
    });
  });

  it("stops where a right-edge handle starts", () => {
    const handle = { x: 1176, y: 350, width: 24, height: 60 };
    expect(paneBounds(holder, 1, handle).width).toBe(376);
    expect(paneBounds(holder, 1.25, handle).width).toBe(376 * 1.25);
    // a handle outside the pane (e.g. the pane is narrower) changes nothing
    expect(paneBounds(holder, 1, { ...handle, x: 1300 }).width).toBe(400);
  });
});

describe("clearAbove", () => {
  // full screen: the placeholder fills the window below the toolbar
  const holder = { x: 0, y: 40, width: 1200, height: 760 };

  it("stops above the topmost toast it overlaps", () => {
    const toasts = [
      { x: 16, y: 720, width: 356, height: 64 },
      { x: 16, y: 650, width: 356, height: 64 },
    ];
    expect(clearAbove(holder, toasts)).toEqual({ ...holder, height: 650 - 8 - 40 });
    expect(clearAbove(holder, toasts, 0).height).toBe(610);
  });

  it("ignores toasts beside the pane and keeps the rest of the box", () => {
    const side = { x: 800, y: 80, width: 400, height: 600 };
    // bottom-left toast over the chat, the pane is on the right
    expect(clearAbove(side, [{ x: 16, y: 600, width: 356, height: 64 }])).toEqual(side);
    expect(clearAbove(side, [])).toEqual(side);
  });

  it("reads a DOMRect, whose fields are getters on its prototype", () => {
    class Rect {
      constructor(private readonly r: { x: number; y: number; width: number; height: number }) {}
      get x() { return this.r.x; }
      get y() { return this.r.y; }
      get width() { return this.r.width; }
      get height() { return this.r.height; }
    }
    const rect = new Rect(holder);
    // what `{ ...rect }` gives: nothing
    expect(Object.keys({ ...rect })).not.toContain("x");
    const box = clearAbove(rect, []);
    expect(box).toEqual(holder);
    const b = paneBounds(box, 1.1);
    expect([b.x, b.y, b.width, b.height].every(Number.isFinite)).toBe(true);
  });

  it("leaves nothing when a toast covers the top", () => {
    expect(clearAbove(holder, [{ x: 0, y: 30, width: 356, height: 64 }]).height).toBe(0);
  });
});

describe("nextTarget", () => {
  it("is a new target for every click, the same link included", () => {
    const a = nextTarget(null, "http://localhost:3000/");
    const again = nextTarget(a, "http://localhost:3000/");
    expect(a).toEqual({ url: "http://localhost:3000/", n: 1 });
    expect(again.url).toBe(a.url);
    expect(again.n).not.toBe(a.n);
    expect(nextTarget(again, "https://example.com/")).toEqual({ url: "https://example.com/", n: 3 });
  });
});

describe("overlaps", () => {
  it("needs a real intersection, not a shared edge", () => {
    const a = { x: 0, y: 0, width: 10, height: 10 };
    expect(overlaps(a, { x: 5, y: 5, width: 10, height: 10 })).toBe(true);
    expect(overlaps(a, { x: 10, y: 0, width: 10, height: 10 })).toBe(false);
    expect(overlaps(a, { x: 0, y: 0, width: 0, height: 0 })).toBe(false);
  });
});

describe("displayUrl", () => {
  it("shows the host, the rest separately, and non-https schemes", () => {
    expect(displayUrl("https://example.com/")).toEqual({ host: "example.com", rest: "" });
    expect(displayUrl("https://example.com/a/b?q=1#x")).toEqual({
      host: "example.com",
      rest: "/a/b?q=1#x",
    });
    expect(displayUrl("http://localhost:3000/")).toEqual({
      host: "http://localhost:3000",
      rest: "",
    });
  });

  it("keeps look-alike domains in punycode", () => {
    expect(displayUrl("https://аpple.com/").host).toBe("xn--pple-43d.com");
  });

  it("falls back to the raw text", () => {
    expect(displayUrl("not a url")).toEqual({ host: "not a url", rest: "" });
  });
});

describe("nextPaneLabel", () => {
  it("always increases, even within one millisecond", () => {
    const a = nextPaneLabel(1000);
    const b = nextPaneLabel(1000);
    const c = nextPaneLabel(5);
    const n = (l: string) => Number(l.replace("browser-", ""));
    expect(a).toMatch(/^browser-\d+$/);
    expect(n(b)).toBeGreaterThan(n(a));
    expect(n(c)).toBeGreaterThan(n(b));
  });
});

describe("latestWins", () => {
  it("keeps one call in flight and sends only the newest queued value", async () => {
    const sent: number[] = [];
    const pending: (() => void)[] = [];
    const push = latestWins((v: number) => {
      sent.push(v);
      return new Promise<void>((r) => pending.push(r));
    });
    push(1);
    push(2);
    push(3);
    expect(sent).toEqual([1]);
    pending.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([1, 3]);
    pending.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    push(4);
    expect(sent).toEqual([1, 3, 4]);
  });

  it("keeps going after a failed call", async () => {
    const sent: number[] = [];
    const push = latestWins((v: number) => {
      sent.push(v);
      return Promise.reject(new Error("gone"));
    });
    push(1);
    push(2);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([1, 2]);
  });
});
