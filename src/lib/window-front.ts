// Is this window in front of the person? One answer for every window's
// motion (2026-12-09: the backgrounds, the update's hills, the sign-in dots
// and What's new all stop when nobody is looking; lib/frame-loop.ts runs
// them). Moved here from WhatsNewTour, which asked it first (owner,
// 2026-12-08: after a relaunch the window came up behind another app's and
// What's new played its parts through unseen).
import { useSyncExternalStore } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** The window is in front: focused and on screen. The window's own word
 *  (Tauri's `isFocused` / `onFocusChanged`) decides once it has one: the
 *  page's blur also comes when the focus goes into a visual's iframe or the
 *  in-app browser's webview, with the window still in front. The page's
 *  focus stands in until then (a blur into one of the page's own iframes
 *  keeps it), and in a plain browser, whose mock answers no boolean. A
 *  hidden page (minimised, in the tray, another Space, a window WebKit sees
 *  covered) is never in front. A window that can never take the focus (the
 *  notch island, the computer-use pills: `focusable(false)` in island.rs,
 *  computer_use.rs, computer_cursor.rs) is in front whenever it shows: its
 *  faces would stand still for good otherwise. */
let pageFocused = true;
let winFocused: boolean | null = null;
/** the windows that never take the focus, by label */
export const NEVER_FOCUSED = ["island", "cu-indicator", "cu-cursor"];
let neverFocused = false;
const onScreen = () => typeof document === "undefined" || document.visibilityState === "visible";
let front = true;
let started = false;
const frontWatchers = new Set<() => void>();

/** time in front: the moving pictures run on it, so a window that comes
 *  back goes on from the frame it stopped at instead of jumping ahead */
let frontMs = 0;
let frontSince: number | null = null;
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

function judgeFront() {
  const v = (neverFocused || (winFocused ?? pageFocused)) && onScreen();
  if (v === front) return;
  front = v;
  const t = now();
  if (v) frontSince = t;
  else if (frontSince !== null) {
    frontMs += Math.max(0, t - frontSince);
    frontSince = null;
  }
  markRoot();
  for (const f of [...frontWatchers]) f();
}

/** the page's focus is in one of its own iframes */
function inOwnFrame(): boolean {
  const a = typeof document !== "undefined" ? document.activeElement : null;
  return !!a && a.tagName === "IFRAME";
}

function start() {
  if (started) return;
  started = true;
  if (typeof window === "undefined" || typeof document === "undefined") return;
  try {
    neverFocused = NEVER_FOCUSED.includes(getCurrentWindow().label);
  } catch {
    // a plain browser: no label
  }
  pageFocused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
  front = (neverFocused || pageFocused) && onScreen();
  frontSince = front ? now() : null;
  window.addEventListener("focus", () => ((pageFocused = true), judgeFront()));
  // the focus went into one of the page's iframes (a visual): still this
  // window's, in front (the session windows can't ask `isFocused`, so the
  // page's focus is their answer until the first focus event)
  window.addEventListener("blur", () => {
    pageFocused = inOwnFrame();
    judgeFront();
    // a webview that moves the focus after the blur: look once more
    if (!pageFocused)
      setTimeout(() => {
        if (pageFocused || !inOwnFrame()) return;
        pageFocused = true;
        judgeFront();
      }, 0);
  });
  document.addEventListener("visibilitychange", () => ((pageFocused = document.hasFocus()), judgeFront()));
  if (neverFocused) return;
  try {
    const w = getCurrentWindow();
    // a focus change that came first is newer than this answer
    let told = false;
    w.isFocused().then(
      (f) => {
        if (told || typeof f !== "boolean") return;
        winFocused = f;
        judgeFront();
      },
      () => {}
    );
    w.onFocusChanged(({ payload }) => {
      if (typeof payload !== "boolean") return;
      told = true;
      winFocused = payload;
      judgeFront();
    }).catch(() => {});
  } catch {
    // a plain browser: the page's own focus is all there is
  }
}

/** `<html data-window>`: "front" or "back" (on screen or not, another
 *  window in front), and `<html data-window-hidden>` while nobody can see it.
 *  styles.css pauses the looping CSS animations by them: all of them while
 *  hidden, the decorative ones while back. Two attributes, so a switch to
 *  another app (front ⇄ back) doesn't touch the rule over every element (a
 *  change of the attribute it reads restyles the whole document); that one
 *  changes only on a minimise or a hide. Set only once `installWindowFront`
 *  ran (every window, at boot). */
let rootMarked = false;
function markRoot() {
  if (!rootMarked || typeof document === "undefined") return;
  const root = document.documentElement;
  const v = front ? "front" : "back";
  if (root.dataset.window !== v) root.dataset.window = v;
  const hidden = !onScreen();
  if (hidden !== ("windowHidden" in root.dataset)) {
    if (hidden) root.dataset.windowHidden = "";
    else delete root.dataset.windowHidden;
  }
}

/** Every window, once at boot (lib/appearance.ts `installAppearance`):
 *  start listening and keep `<html data-window>` current. */
export function installWindowFront() {
  start();
  if (rootMarked || typeof document === "undefined") return;
  rootMarked = true;
  markRoot();
  // a window that is already behind changes only its visibility
  document.addEventListener("visibilitychange", markRoot);
}

/** the window is in front now */
export function isFront(): boolean {
  start();
  return front;
}

/** nobody can see the window at all (minimised, in the tray, another Space) */
export const windowHidden = () => !onScreen();

/** Seconds this window has been in front since it opened: stands still while
 *  it isn't. */
export function frontSeconds(at = now()): number {
  start();
  return (frontMs + (frontSince !== null ? Math.max(0, at - frontSince) : 0)) / 1000;
}

/** Calls `f` whenever the window comes to the front or leaves it. */
export function watchFront(f: () => void): () => void {
  start();
  frontWatchers.add(f);
  return () => void frontWatchers.delete(f);
}

/** the window is in front, as a React value */
export function useInFront(): boolean {
  return useSyncExternalStore(watchFront, isFront, () => true);
}

/** `fn` now, or once the window comes to the front */
export function whenInFront(fn: () => void): () => void {
  if (isFront()) {
    fn();
    return () => {};
  }
  const stop = watchFront(() => {
    if (!front) return;
    stop();
    fn();
  });
  return stop;
}
