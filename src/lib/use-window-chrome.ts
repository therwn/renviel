import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { TOPBAR_PLAIN, topbarHeight } from "./chrome";
import { windowTitle } from "./session-window";

// What every window of the app does for its own chrome: the traffic lights'
// geometry as CSS variables (the top bar is centred on them: App.tsx does the
// same for the main window), the webview's zoom, the density and the OS title.
// A session window uses this; it writes nothing but its own window's state.

/** The CSS variables for the lights' frames (`traffic_lights`: window POINTS, x / y / w / h of
 *  close, minimise, zoom). One CSS px is `zoom` points. No lights (Windows' native title bar):
 *  no left inset and a plain top bar. */
export function chromeVars(lights: readonly (readonly number[])[], zoom: number): { tlRight: string; tlCy: string; topbarH: string } {
  if (lights.length < 3) {
    return { tlRight: "0px", tlCy: `${(TOPBAR_PLAIN - 1) / 2}px`, topbarH: `${TOPBAR_PLAIN}px` };
  }
  const right = Math.max(...lights.map((r) => r[0] + r[2])) / zoom;
  const cy = (lights[0][1] + lights[0][3] / 2) / zoom;
  return { tlRight: `${right}px`, tlCy: `${cy}px`, topbarH: `${topbarHeight(cy)}px` };
}

/** The last measured top-bar geometry at zoom 1, for the next launch's first
 *  frame: index.html sets these before anything paints, so the strip doesn't
 *  open 45px tall and grow to 48 (macOS 26) once `traffic_lights` answers.
 *  Zoom 1 because no webview has its zoom yet when index.html runs. */
export const LIGHTS_KEY = "renviel-lights";
export function rememberLights(lights: readonly (readonly number[])[]) {
  try {
    if (lights.length < 3) return localStorage.removeItem(LIGHTS_KEY);
    localStorage.setItem(LIGHTS_KEY, JSON.stringify({ v: 1, ...chromeVars(lights, 1) }));
  } catch {
    /* storage full or off: the next launch measures again */
  }
}

/** the native zoom this window's webview has (one CSS px = this many
 *  logical px): a visual's picture is taken in logical px */
let appliedZoom = 1;
export const appZoom = () => appliedZoom;
/** where a window sets its webview's zoom (App, useWindowChrome) */
export const noteZoom = (zoom: number) => {
  appliedZoom = zoom;
};

export function useWindowChrome(zoom: number, density: string, title: string | undefined) {
  useEffect(() => {
    noteZoom(zoom);
    // native webview zoom, like browser zoom (no Tauri webview in a plain browser: a no-op)
    try {
      getCurrentWebview().setZoom(zoom).catch(() => {});
    } catch {
      /* plain browser */
    }
  }, [zoom]);
  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);
  useEffect(() => {
    if (!title) return;
    try {
      getCurrentWindow().setTitle(windowTitle(title)).catch(() => {});
    } catch {
      /* plain browser */
    }
  }, [title]);
  // AppKit may lay the lights out again (full screen, a resize): ask again on resize
  useEffect(() => {
    const sync = () => {
      api
        .trafficLights()
        .then((lights) => {
          const v = chromeVars(lights, zoom);
          const root = document.documentElement.style;
          root.setProperty("--tl-right", v.tlRight);
          root.setProperty("--tl-cy", v.tlCy);
          root.setProperty("--topbar-h", v.topbarH);
          rememberLights(lights);
        })
        .catch(() => {});
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [zoom]);
}
