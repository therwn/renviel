// The canvases move only while someone can see them (2026-12-09): a
// background was ~40–60 ms of script a frame at 20 fps and went on behind
// other windows; the update card's hills ran for days. lib/frame-loop.ts and
// lib/window-front.ts, counted frame by frame on fake timers (a 60 Hz display:
// an animation frame at each refresh).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import loopSrc from "./lib/frame-loop.ts?raw";
import frontSrc from "./lib/window-front.ts?raw";
import backdropSrc from "./components/DotBackdrop.tsx?raw";
import hillsSrc from "./components/DotHills.tsx?raw";
import fieldSrc from "./components/LaunchUpdate.tsx?raw";
import loginSrc from "./components/LoginBackdrop.tsx?raw";
import tourSrc from "./components/WhatsNewTour.tsx?raw";
import appearanceSrc from "./lib/appearance.ts?raw";
import css from "./styles.css?raw";

type Listener = () => void;
function target() {
  const on = new Map<string, Set<Listener>>();
  return {
    addEventListener: (k: string, f: Listener) => void (on.get(k) ?? on.set(k, new Set()).get(k)!).add(f),
    removeEventListener: (k: string, f: Listener) => void on.get(k)?.delete(f),
    fire: (k: string) => [...(on.get(k) ?? [])].forEach((f) => f()),
  };
}

let win: ReturnType<typeof target>;
let doc: ReturnType<typeof target> & {
  hidden: boolean;
  visibilityState: string;
  hasFocus: () => boolean;
  activeElement: { tagName: string } | null;
  documentElement: { dataset: Record<string, string> };
};
let focused = true;
let rafCalls = 0;
let ios: { cb: (e: { isIntersecting: boolean }[]) => void }[] = [];
let mos: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  vi.resetModules();
  focused = true;
  rafCalls = 0;
  ios = [];
  mos = [];
  win = target();
  doc = Object.assign(target(), {
    hidden: false,
    visibilityState: "visible",
    hasFocus: () => focused,
    activeElement: null,
    documentElement: { dataset: {} as Record<string, string> },
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) => {
    rafCalls++;
    // the next refresh of a 60 Hz display
    const hz = 1000 / 60;
    const at = (Math.floor(performance.now() / hz) + 1) * hz;
    return setTimeout(() => f(at), at - performance.now()) as unknown as number;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(public cb: (e: { isIntersecting: boolean }[]) => void) {
        ios.push(this);
      }
      observe() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(cb: () => void) {
        mos.push(cb);
      }
      observe() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function load() {
  const front = await import("./lib/window-front");
  const { frameLoop, BUDGET } = await import("./lib/frame-loop");
  return { front, frameLoop, BUDGET };
}
const blur = () => {
  focused = false;
  win.fire("blur");
};
const focus = () => {
  focused = true;
  win.fire("focus");
};
const hide = (h: boolean) => {
  doc.hidden = h;
  doc.visibilityState = h ? "hidden" : "visible";
  doc.fire("visibilitychange");
};

describe("frame loop", () => {
  it("draws at most its own frame rate in front, asking for no animation frame it doesn't draw", async () => {
    const { frameLoop } = await load();
    let frames = 0;
    const loop = frameLoop({ fps: 20, moving: () => true, draw: () => frames++ });
    vi.advanceTimersByTime(10_000);
    // 20 fps for 10 s (the old backdrop ran requestAnimationFrame at the
    // display's rate, 600 callbacks here, and skipped two of three)
    expect(frames).toBeGreaterThanOrEqual(180);
    expect(frames).toBeLessThanOrEqual(201);
    expect(rafCalls).toBeLessThanOrEqual(frames + 1);
    loop.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  // 2026-12-09: a frame that is slow to draw (a big window, a slow machine)
  // spaces the frames out, so the picture never takes more than a fifth of
  // the page's time
  it("plays fewer frames when a frame is slow to draw, at most a fifth of the time drawing", async () => {
    const { frameLoop, BUDGET } = await load();
    const now = performance.now.bind(performance);
    let spent = 0;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => now() + spent);
    let frames = 0;
    // every frame takes 30 ms
    const loop = frameLoop({ fps: 20, moving: () => true, draw: () => (frames++, (spent += 30)) });
    vi.advanceTimersByTime(10_000);
    const wall = 10_000 + spent;
    expect(BUDGET).toBe(5);
    expect(frames * 30).toBeLessThanOrEqual(wall / BUDGET + 30);
    expect(frames).toBeGreaterThan(40);
    loop.stop();
    spy.mockRestore();
  });

  it("holds its frame behind another window, hidden, or off screen, with no timer left", async () => {
    const { frameLoop } = await load();
    let frames = 0;
    const loop = frameLoop({ fps: 30, moving: () => true, draw: () => frames++, el: {} as Element });
    vi.advanceTimersByTime(1000);
    expect(frames).toBeGreaterThan(25);

    for (const [away, back] of [
      [blur, focus],
      [() => hide(true), () => hide(false)],
      [() => ios[0].cb([{ isIntersecting: false }]), () => ios[0].cb([{ isIntersecting: true }])],
    ] as const) {
      away();
      vi.advanceTimersByTime(50);
      const held = frames;
      vi.advanceTimersByTime(60_000);
      expect(frames).toBe(held);
      // nothing waits on a timer: no wake-ups at all while unseen
      expect(vi.getTimerCount()).toBe(0);
      back();
      vi.advanceTimersByTime(1000);
      expect(frames - held).toBeGreaterThan(25);
    }
    loop.stop();
  });

  it("draws a still picture once, then only when something changes, and never more than its rate", async () => {
    const { frameLoop } = await load();
    let frames = 0;
    const loop = frameLoop({ fps: 20, moving: () => false, draw: () => frames++ });
    vi.advanceTimersByTime(60_000);
    expect(frames).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    loop.redraw();
    vi.advanceTimersByTime(100);
    expect(frames).toBe(2);
    // a resize storm (a window edge dragged): one frame a 20th of a second at most
    for (let i = 0; i < 100; i++) {
      loop.redraw();
      vi.advanceTimersByTime(5);
    }
    vi.advanceTimersByTime(100);
    expect(frames - 2).toBeLessThanOrEqual(11);
    expect(frames - 2).toBeGreaterThanOrEqual(8);
    // a new size: in the next animation frame, past the rate (a stretched
    // bitmap otherwise), one frame per resize step and nothing after
    const before = frames;
    for (let i = 0; i < 10; i++) {
      loop.redraw(true);
      vi.advanceTimersByTime(17);
      expect(frames).toBe(before + i + 1);
    }
    vi.advanceTimersByTime(10_000);
    expect(frames).toBe(before + 10);
    expect(vi.getTimerCount()).toBe(0);
    loop.stop();
  });

  it("draws a resize at once while it plays, then keeps its rate", async () => {
    const { frameLoop } = await load();
    const at: number[] = [];
    const loop = frameLoop({ fps: 20, moving: () => true, draw: (t) => at.push(t) });
    vi.advanceTimersByTime(1000);
    const n = at.length;
    vi.advanceTimersByTime(5);
    loop.redraw(true);
    vi.advanceTimersByTime(17);
    // drawn within one display refresh, not on the 50 ms timer
    expect(at.length).toBe(n + 1);
    vi.advanceTimersByTime(1000);
    expect(at.length - n).toBeLessThanOrEqual(22);
    // a hidden window draws nothing, even when asked at once
    hide(true);
    const held = at.length;
    loop.redraw(true);
    vi.advanceTimersByTime(5000);
    expect(at.length).toBe(held);
    loop.stop();
  });

  it("draws a frame asked for while hidden once the window shows again, and a still one behind other windows", async () => {
    const { frameLoop } = await load();
    let frames = 0;
    const loop = frameLoop({ fps: 20, moving: () => false, draw: () => frames++ });
    vi.advanceTimersByTime(100);
    hide(true);
    loop.redraw();
    vi.advanceTimersByTime(5000);
    expect(frames).toBe(1);
    hide(false);
    vi.advanceTimersByTime(100);
    expect(frames).toBe(2);
    // behind another window a new theme or size is still drawn, once
    blur();
    loop.redraw();
    vi.advanceTimersByTime(5000);
    expect(frames).toBe(3);
    loop.stop();
  });

  it("follows reduced motion: a change draws once and the loop stops or starts", async () => {
    const { frameLoop } = await load();
    let frames = 0;
    let still = false;
    const loop = frameLoop({ fps: 20, moving: () => !still, draw: () => frames++ });
    vi.advanceTimersByTime(1000);
    still = true;
    mos.forEach((f) => f()); // <html data-motion> changed (onMotionChange)
    vi.advanceTimersByTime(100);
    const held = frames;
    vi.advanceTimersByTime(10_000);
    expect(frames).toBe(held);
    still = false;
    mos.forEach((f) => f());
    vi.advanceTimersByTime(1000);
    expect(frames - held).toBeGreaterThan(15);
    loop.stop();
  });

  it("plays a short motion to its end behind other windows when asked (the update's dots gathering)", async () => {
    const { frameLoop } = await load();
    let frames = 0;
    let gathering = false;
    const loop = frameLoop({ fps: 30, moving: () => true, draw: () => frames++, behind: () => gathering });
    blur();
    vi.advanceTimersByTime(1000);
    expect(frames).toBe(1);
    gathering = true;
    loop.redraw();
    vi.advanceTimersByTime(1000);
    expect(frames).toBeGreaterThan(25);
    gathering = false;
    vi.advanceTimersByTime(100);
    const held = frames;
    vi.advanceTimersByTime(5000);
    expect(frames).toBe(held);
    loop.stop();
  });
});

describe("window in front", () => {
  it("keeps time only while in front, so a picture goes on from where it stopped", async () => {
    const { front } = await load();
    front.installWindowFront();
    vi.advanceTimersByTime(2000);
    expect(front.frontSeconds()).toBeCloseTo(2, 3);
    blur();
    vi.advanceTimersByTime(60_000);
    expect(front.frontSeconds()).toBeCloseTo(2, 3);
    focus();
    vi.advanceTimersByTime(500);
    expect(front.frontSeconds()).toBeCloseTo(2.5, 3);
  });

  it("marks <html data-window> front or back, and data-window-hidden apart, once installed", async () => {
    const { front } = await load();
    front.installWindowFront();
    const root = doc.documentElement.dataset;
    expect(root.window).toBe("front");
    expect("windowHidden" in root).toBe(false);
    blur();
    expect(root.window).toBe("back");
    expect("windowHidden" in root).toBe(false);
    hide(true);
    // the rule over every element reads its own attribute: an app switch
    // (front ⇄ back) never changes it
    expect(root.window).toBe("back");
    expect(root.windowHidden).toBe("");
    hide(false);
    expect(root.window).toBe("back");
    expect("windowHidden" in root).toBe(false);
    focus();
    expect(root.window).toBe("front");
  });

  it("stays in front when the page's focus goes into one of its own iframes (a visual)", async () => {
    const { front } = await load();
    front.installWindowFront();
    doc.activeElement = { tagName: "IFRAME" };
    blur();
    expect(front.isFront()).toBe(true);
    expect(doc.documentElement.dataset.window).toBe("front");
    // a webview that moves the focus only after the blur
    doc.activeElement = { tagName: "BODY" };
    focus();
    blur();
    expect(front.isFront()).toBe(false);
    doc.activeElement = { tagName: "IFRAME" };
    vi.advanceTimersByTime(1);
    expect(front.isFront()).toBe(true);
    // the focus left for another app
    doc.activeElement = { tagName: "BODY" };
    blur();
    vi.advanceTimersByTime(1);
    expect(front.isFront()).toBe(false);
  });

  it("never calls a window that can't take the focus (the island, the pills) back: its faces keep moving", async () => {
    for (const label of ["island", "cu-indicator", "cu-cursor"]) {
      vi.resetModules();
      vi.doMock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label }) }));
      focused = false;
      const { front } = await load();
      front.installWindowFront();
      expect(doc.documentElement.dataset.window).toBe("front");
      blur();
      expect(doc.documentElement.dataset.window).toBe("front");
      expect(front.isFront()).toBe(true);
      // hidden is still hidden
      hide(true);
      expect(front.isFront()).toBe(false);
      expect(doc.documentElement.dataset.windowHidden).toBe("");
      hide(false);
      expect(front.isFront()).toBe(true);
      doc.documentElement.dataset = {};
      vi.doUnmock("@tauri-apps/api/window");
    }
    // a window that can (the main one, a session's, the tray) is judged by it
    vi.resetModules();
    vi.doMock("@tauri-apps/api/window", () => ({
      getCurrentWindow: () => ({ label: "main", isFocused: () => Promise.resolve(false), onFocusChanged: () => Promise.resolve(() => {}) }),
    }));
    focused = true;
    const { front } = await load();
    front.installWindowFront();
    await Promise.resolve();
    await Promise.resolve();
    expect(doc.documentElement.dataset.window).toBe("back");
    vi.doUnmock("@tauri-apps/api/window");
  });

  it("says what What's new said: the window's own word first, the page's until then", () => {
    expect(frontSrc).toContain("const v = (neverFocused || (winFocused ?? pageFocused)) && onScreen();");
    // a blur loses the front unless the focus went into the page's own iframe
    expect(frontSrc).toMatch(/window\.addEventListener\("blur", \(\) => \{\n    pageFocused = inOwnFrame\(\);\n    judgeFront\(\);/);
    expect(frontSrc).toContain('document.addEventListener("visibilitychange"');
    expect(frontSrc).toContain('if (told || typeof f !== "boolean") return;');
    expect(frontSrc).toContain('if (typeof payload !== "boolean") return;');
    // a plain browser has no window to ask
    expect(frontSrc).toMatch(/const w = getCurrentWindow\(\);[\s\S]*?\} catch \{/);
    // every window marks itself at boot; What's new uses the shared one
    expect(appearanceSrc).toMatch(/export function installAppearance\(\) \{[\s\S]*?installWindowFront\(\);/);
    expect(tourSrc).toContain('import { useInFront, whenInFront } from "@/lib/window-front";');
    expect(tourSrc).not.toContain("let winFocused");
  });
});

describe("the update's dot field", () => {
  it("eases toward the download by time, as it did a frame at 60 Hz, at any frame rate", async () => {
    const { easeShown } = await import("./components/LaunchUpdate");
    // one 60th of a second = the old per-frame step (8 % of the gap)
    expect(easeShown(0, 1, 1 / 60, false)).toBeCloseTo(0.08, 10);
    // one second at 30 fps lands where 60 frames at 60 Hz did
    let at30 = 0;
    for (let i = 0; i < 30; i++) at30 = easeShown(at30, 1, 1 / 30, false);
    let at60 = 0;
    for (let i = 0; i < 60; i++) at60 = at60 + (1 - at60) * 0.08;
    expect(at30).toBeCloseTo(at60, 10);
    // reduced motion: at once
    expect(easeShown(0.2, 0.9, 1 / 30, true)).toBe(0.9);
  });

  it("gathers the dots fully in the one frame a still field draws, and never past the ends", async () => {
    const { gatherAt } = await import("./components/LaunchUpdate");
    // reduced motion draws one frame when the gathering starts: the frame's
    // time can be under a millisecond after it, or (the display's refresh
    // time) before it; it must show the mark whole
    for (const ms of [-16, -3, 0, 0.4, 1, 500]) expect(gatherAt(true, ms, true)).toBe(1);
    expect(gatherAt(true, -12, false)).toBe(0);
    expect(gatherAt(true, 450, false)).toBeCloseTo(0.5, 10);
    expect(gatherAt(true, 5000, false)).toBe(1);
    expect(gatherAt(false, 5000, false)).toBe(0);
    expect(gatherAt(false, 5000, true)).toBe(0);
    // behind another window it plays until a gathered frame was drawn (by the
    // frames, not the clock: a late frame would leave them half way)
    expect(fieldSrc).toContain("const gathering = () => live.current.gather && !live.current.gathered;");
    expect(fieldSrc).toContain("if (ee >= 1) live.current.gathered = true;");
    expect(fieldSrc).not.toContain("performance.now() - live.current.at < 1000");
  });
});

describe("who uses it", () => {
  it("every moving canvas runs on the loop, none on a requestAnimationFrame of its own", () => {
    for (const [src, fps] of [
      [backdropSrc, "frameLoop({ fps: BACKDROP_FPS"],
      [hillsSrc, "frameLoop({ fps: HILLS_FPS"],
      [fieldSrc, "frameLoop({ fps: FIELD_FPS"],
      [loginSrc, "frameLoop({"],
    ] as const) {
      expect(src).toContain(fps);
      expect(src).not.toContain("requestAnimationFrame(");
      // the motion runs on the time in front, so it goes on where it stopped
      expect(src).toContain("frontSeconds(");
    }
    expect(backdropSrc).toContain("export const BACKDROP_FPS = 20;");
    expect(hillsSrc).toContain("export const HILLS_FPS = 20;");
    expect(fieldSrc).toContain("export const FIELD_FPS = 30;");
    expect(loginSrc).toContain("export const LOGIN_FPS = 30;");
    // the canvas itself must be on screen
    for (const src of [backdropSrc, hillsSrc, fieldSrc]) expect(src).toMatch(/frameLoop\(\{[^}]*el: c/);
    expect(loginSrc).toContain("el: canvas,");
    // the background reads the theme's colour on a theme change, not per frame
    expect(backdropSrc.slice(backdropSrc.indexOf("const paint = "), backdropSrc.indexOf("const loop = "))).not.toContain("fgRgb()");
    // the loop itself: hidden pages, the focus, the motion setting, off screen
    expect(loopSrc).toContain("document.hidden");
    expect(loopSrc).toContain('addEventListener("visibilitychange", sync)');
    expect(loopSrc).toContain("watchFront(sync)");
    expect(loopSrc).toContain("onMotionChange(() => redraw())");
    // a new size draws at once (no stretched bitmap for a 20th of a second)
    for (const src of [backdropSrc, hillsSrc, fieldSrc]) expect(src).toMatch(/new ResizeObserver\([^)]*\(\)? ?=?>? ?\w*\.?redraw\(true\)|(const )?again = \(\) => loop\.redraw\(true\);/);
    // the dots' colour is read on a theme change, not per frame
    for (const src of [hillsSrc, fieldSrc]) {
      expect(src).toContain('if (!ink) ink = getComputedStyle(c).color;');
      expect(src).not.toContain("g.fillStyle = getComputedStyle(");
    }
    expect(loopSrc).toContain("new IntersectionObserver(");
  });

  it("skips the dots under the cards only while the picture moves, never under the card it sits in", async () => {
    const { cardsOver } = await import("./components/DotBackdrop");
    const cv = {} as Element;
    const rect = (l: number, t: number, r: number, b: number) => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t }) as DOMRect;
    const main = { contains: () => false, getBoundingClientRect: () => rect(52, 45, 1432, 892) };
    const host = { contains: (e: Element) => e === cv, getBoundingClientRect: () => rect(60, 50, 900, 880) };
    const shut = { contains: () => false, getBoundingClientRect: () => rect(0, 0, 0, 0) };
    vi.stubGlobal("document", { ...doc, querySelectorAll: () => [main, host, shut] });
    vi.stubGlobal("getComputedStyle", () => ({ borderTopLeftRadius: "12px", borderTopRightRadius: "12px", borderBottomLeftRadius: "12px", borderBottomRightRadius: "12px", borderTopWidth: "1px" }));
    const seen: unknown[] = [];
    // in the canvas's own px, inset by the corner and the (translucent) border
    expect(cardsOver(cv, rect(0, 0, 1440, 900), (e) => seen.push(e))).toEqual([{ x0: 65, y0: 58, x1: 1419, y1: 879 }]);
    expect(cardsOver(cv, rect(10, 20, 1440, 900))).toEqual([{ x0: 55, y0: 38, x1: 1409, y1: 859 }]);
    // each card is watched (a card that moves draws the picture again), not the host
    expect(seen).toEqual([main, shut]);
    // a still picture is drawn whole, once
    expect(backdropSrc).toContain("const covered = moving ? cardsOver(cv, r, watchCard) : undefined;");
  });

  it("holds the looping CSS animations: all while hidden, the decorative ones while behind", () => {
    expect(css).toContain(':root[data-window-hidden] *,\n:root[data-window-hidden] *::before,\n:root[data-window-hidden] *::after {\n  animation-play-state: paused !important;');
    // the universal rule never keys on the attribute an app switch flips
    expect(css).not.toMatch(/:root\[data-window="[a-z]+"\] \*/);
    for (const sel of [".agent-av *", ".tour-scn *", ".effort-text", ".effort-ultra-text", ".effort-pixels-grid > span", "[data-update-card] .edge-light-spin", ".wl .edge-light-spin"]) {
      expect(css).toContain(`:root[data-window="back"] ${sel}`);
    }
    // what says something goes on behind other windows: a spinner, a working
    // turn, a session's attention dot, a running task's edge light (and the
    // island's, whose window never takes the focus)
    for (const sel of [".attn-blink", ".live-ring", ".working-shimmer", "animate-spin", ".edge-light-spin {", ".dmx"]) {
      expect(css).not.toContain(`:root[data-window="back"] ${sel}`);
    }
  });

  // 2026-12-09: a stroke-dashoffset on SVG lines repaints every frame
  it("flows Customize's dashed links four times, then rests on the first frame", () => {
    expect(css).toMatch(/\.custom-hero-link \{[^}]*stroke-dasharray: 2 4;\s*animation: custom-hero-flow 1\.4s linear 4;/);
    // two whole dashes (2 + 4) per pass: the last frame is the first
    expect(css).toContain("@keyframes custom-hero-flow {\n  to {\n    stroke-dashoffset: -12;");
    expect(css).not.toMatch(/custom-hero-flow [^;]*infinite/);
  });
});
