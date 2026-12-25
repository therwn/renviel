// A launch that comes up whole (2026-12-08: parts of the window
// jumped at launch, after an update too): the main window
// starts hidden and is shown with App's first full frame, in the theme's
// colour; a window's first frame uses the last saved zoom, density, language
// and top-bar geometry; nothing that came with the settings pops in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import conf from "../src-tauri/tauri.conf.json";
import mainRs from "../src-tauri/src/main.rs?raw";
import sessionWindowRs from "../src-tauri/src/session_window.rs?raw";
import appSrc from "./App.tsx?raw";
import html from "../index.html?raw";
import css from "./styles.css?raw";
import boundarySrc from "./components/AppErrorBoundary.tsx?raw";
import onboardingSrc from "./components/Onboarding.tsx?raw";
import sessionWindowSrc from "./components/SessionWindow.tsx?raw";
import backdropSrc from "./components/DotBackdrop.tsx?raw";

describe("the main window's first show", () => {
  it("starts hidden and still maximized", () => {
    const w = conf.app.windows[0] as { visible?: boolean; maximized?: boolean };
    expect(w.visible).toBe(false);
    expect(w.maximized).toBe(true);
  });

  it("is shown by main_ready once, by any other reveal first, or by the fallback", () => {
    expect(mainRs).toMatch(/fn main_ready\(window: tauri::Window\) \{\s*if window\.label\(\) != "main" \{\s*return;\s*\}\s*first_show_main/);
    expect(mainRs).toMatch(/\n\s+main_ready,\n/);
    // every other "show Renviel" path marks it shown, so main_ready never shows a window the person closed
    expect(mainRs).toMatch(/fn reveal_main_window\(app: &AppHandle\) \{\s*(\/\/[^\n]*\n\s*)*MAIN_SHOWN\.store\(true/);
    expect(mainRs).toMatch(/std::thread::sleep\(MAIN_SHOW_FALLBACK\);\s*first_show_main\(&handle\);/);
    expect(mainRs).toMatch(/const MAIN_SHOW_FALLBACK: std::time::Duration = std::time::Duration::from_millis\(3000\);/);
  });

  it("is painted in the saved theme's ground before anything draws, and follows a new theme", () => {
    expect(mainRs).toMatch(/\.setup\(move \|app\| \{[\s\S]{0,400}paint_main_ground\(app\.handle\(\), &saved_theme\(app\.handle\(\)\)\)/);
    expect(mainRs).toContain("tauri::window::Color(12, 12, 12, 255)");
    expect(mainRs).toContain("tauri::window::Color(248, 248, 248, 255)");
    expect(css).toMatch(/--ground: rgb\(12 12 12\)/);
    expect(css).toMatch(/--ground: rgb\(248 248 248\)/);
    expect(mainRs).toMatch(/if let Some\(t\) = theme_changed \{\s*paint_grounds\(&app, &t\);/);
  });

  it("is maximized while hidden on Windows too, with its restore size kept", () => {
    // tao maximizes a hidden window only when it shows it: the page laid out at 1280x840 first
    expect(mainRs).toMatch(/#\[cfg\(target_os = "windows"\)\]\s*if let Some\(w\) = main_window\(app\.handle\(\)\) \{\s*hidden_maximize::prepare\(&w\);/);
    expect(mainRs).toMatch(/let _ = w\.show\(\);\s*#\[cfg\(target_os = "windows"\)\]\s*hidden_maximize::restore_normal\(&w\);/);
  });

  it("keeps its native colour with the theme, the OS's under \"system\", session windows too", () => {
    expect(mainRs).toMatch(/WindowEvent::ThemeChanged\(_\) = event[\s\S]{0,300}if theme == "system" \|\| cfg!\(target_os = "windows"\) \{\s*paint_grounds\(app, &theme\);/);
    expect(mainRs).toMatch(/fn paint_grounds\(app: &AppHandle, theme: &str\) \{\s*paint_main_ground\(app, theme\);\s*session_window::repaint\(app, theme\);/);
  });

  it("waits in App for the three reads, after the zoom and the lights", () => {
    const zoom = appSrc.indexOf("waitBeforeShow(getCurrentWebview().setZoom(zoom))");
    const lights = appSrc.indexOf("waitBeforeShow(sync())");
    const show = appSrc.indexOf("if (settingsLoaded && profilesLoaded && sessionsLoaded) showWhenReady();");
    expect(zoom).toBeGreaterThan(0);
    expect(lights).toBeGreaterThan(zoom);
    expect(show).toBeGreaterThan(lights);
  });

  it("is shown at once by the error screen", () => {
    expect(boundarySrc).toMatch(/componentDidCatch[\s\S]*showNow\(\);/);
  });
});

describe("showWhenReady", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("./api");
  });

  async function load() {
    const mainReady = vi.fn(() => Promise.resolve());
    vi.doMock("./api", () => ({ api: { mainReady } }));
    const m = await import("./lib/first-show");
    return { ...m, mainReady };
  }

  it("asks once, after the waits have settled", async () => {
    const { waitBeforeShow, showWhenReady, mainReady } = await load();
    let done!: () => void;
    waitBeforeShow(new Promise<void>((r) => (done = r)));
    showWhenReady();
    showWhenReady();
    await vi.advanceTimersByTimeAsync(50);
    expect(mainReady).not.toHaveBeenCalled();
    done();
    await vi.advanceTimersByTimeAsync(1);
    expect(mainReady).toHaveBeenCalledTimes(1);
  });

  it("never waits longer than MAX_WAIT_MS, and a failed wait doesn't hold it", async () => {
    const { waitBeforeShow, showWhenReady, mainReady, MAX_WAIT_MS } = await load();
    waitBeforeShow(new Promise(() => {}));
    waitBeforeShow(Promise.reject(new Error("no webview")));
    showWhenReady();
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS - 10);
    expect(mainReady).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(mainReady).toHaveBeenCalledTimes(1);
  });
});

describe("a window's first frame", () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, String(v)),
      removeItem: (k: string) => void m.delete(k),
      clear: () => m.clear(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("starts from the last saved zoom, density and language", async () => {
    const { readBootLook, rememberBootLook, BOOT_KEY } = await import("./lib/boot-look");
    expect(readBootLook()).toEqual({});
    rememberBootLook({ ui_scale: 1.1, density: "compact", language: "tr" });
    expect(readBootLook()).toEqual({ ui_scale: 1.1, density: "compact", language: "tr" });
    localStorage.setItem(BOOT_KEY, JSON.stringify({ v: 1, ui_scale: "big", density: "tiny", language: "de" }));
    expect(readBootLook()).toEqual({});
    localStorage.setItem(BOOT_KEY, "{not json");
    expect(readBootLook()).toEqual({});
    // App and the session windows fall back to it until settings are read; only saved settings go in
    expect(appSrc).toContain("settings?.ui_scale ?? bootLook.ui_scale ?? 1");
    expect(appSrc).toContain("settings?.language ?? bootLook.language ?? \"system\"");
    expect(appSrc).toMatch(/if \(settings\) rememberBootLook\(settings\);/);
    expect(sessionWindowSrc).toContain("uiZoom(settings?.ui_scale ?? bootLook.ui_scale)");
  });

  it("has the top bar as last measured, from index.html, at zoom 1", async () => {
    const { rememberLights, LIGHTS_KEY } = await import("./lib/use-window-chrome");
    rememberLights([
      [20, 18, 14, 14],
      [40, 18, 14, 14],
      [60, 18, 14, 14],
    ]);
    expect(JSON.parse(localStorage.getItem(LIGHTS_KEY)!)).toEqual({ v: 1, tlRight: "74px", tlCy: "25px", topbarH: "51px" });
    rememberLights([]);
    expect(localStorage.getItem(LIGHTS_KEY)).toBeNull();
    // index.html applies it before the first paint, on macOS, only well-formed px
    expect(html).toContain('localStorage.getItem("renviel-lights")');
    expect(html).toMatch(/const px = \(v\) => typeof v === "string" && \/\^\[0-9\]\{1,3\}\(\\\.\[0-9\]\+\)\?px\$\/\.test\(v\);/);
    expect(html).toContain('localStorage.getItem("renviel-boot")');
  });

  const script = html.match(/<script>\s*\/\/ apply theme before first paint[\s\S]*?<\/script>/)![0].replace(/<\/?script>/g, "");
  const run = (store: Record<string, string>, label?: string, platform = "MacIntel") => {
    const style: Record<string, string> = {};
    const classes = new Set<string>();
    const root = {
      classList: {
        toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
        add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      },
      style: { setProperty: (k: string, v: string) => (style[k] = v), colorScheme: "" },
      dataset: {} as Record<string, string>,
      lang: "en",
    };
    const win = label === undefined ? {} : { __TAURI_INTERNALS__: { metadata: { currentWindow: { label } } } };
    const fn = new Function("localStorage", "document", "matchMedia", "navigator", "window", script);
    fn({ getItem: (k: string) => store[k] ?? null }, { documentElement: root }, () => ({ matches: false }), { platform, userAgent: "" }, win);
    return { style, root, classes };
  };

  it("is run by the real index.html script: good values in, bad ones out", () => {
    const good = run({
      "renviel-lights": JSON.stringify({ v: 1, tlRight: "74px", tlCy: "23.5px", topbarH: "48px" }),
      "renviel-boot": JSON.stringify({ v: 1, ui_scale: 1, density: "compact", language: "tr" }),
    });
    expect(good.style["--topbar-h"]).toBe("48px");
    expect(good.style["--tl-cy"]).toBe("23.5px");
    expect(good.root.dataset.density).toBe("compact");
    expect(good.root.lang).toBe("tr");
    const bad = run({
      "renviel-lights": JSON.stringify({ v: 1, tlRight: "1px;color:red", tlCy: "23px", topbarH: "48px" }),
      "renviel-boot": JSON.stringify({ v: 1, density: "huge", language: "<x>" }),
    });
    expect(bad.style["--topbar-h"]).toBeUndefined();
    expect(bad.root.dataset.density).toBeUndefined();
    expect(bad.root.lang).toBe("en");
  });

  it("the see-through windows are transparent from their first frame", () => {
    // the island painted the app's dark ground (400 × 420) over the notch until
    // NotchIsland's effect ran: the class now comes before any CSS
    const light = { "renviel-theme": "light" };
    const island = run(light, "island");
    expect(island.classes.has("tray-window")).toBe(true);
    expect(island.classes.has("dark")).toBe(true);
    expect(run(light, "cu-indicator").classes.has("tray-window")).toBe(true);
    expect(run(light, "cu-cursor").classes.has("tray-window")).toBe(true);
    expect(run(light, "tray").classes.has("tray-window")).toBe(true);
    // the tray is opaque on Windows (TrayUsage adds the class on macOS only)
    expect(run(light, "tray", "Win32").classes.has("tray-window")).toBe(false);
    const main = run(light, "main");
    expect(main.classes.has("tray-window")).toBe(false);
    expect(main.classes.has("dark")).toBe(false);
    // a plain browser has no Tauri metadata
    expect(run(light).classes.has("tray-window")).toBe(false);
  });
});

describe("nothing that came with the settings pops in", () => {
  it("a background picture fades in, not under reduced motion", () => {
    expect(css).toMatch(/\[data-dot-backdrop\]\[data-enter\] \{ animation: upd-cover 0\.5s ease-out both; \}/);
    expect(css).toMatch(/:root\[data-motion="reduce"\] \[data-dot-backdrop\]\[data-enter\] \{ animation: none; \}/);
    // only the canvases that come up with the window, not one remounted later
    expect(backdropSrc).toMatch(/data-enter=\{enter \? "" : undefined\}/);
    expect(backdropSrc).toContain("const ENTER_WINDOW_MS = 600;");
  });

  it("the first-run tour fades in with its card rising", () => {
    expect(onboardingSrc).toMatch(/className=\{cn\("upd-cover fixed inset-0/);
    expect(onboardingSrc).toMatch(/className="upd-rise relative flex/);
  });

  it("a session or visual window is shown once its page has loaded, in the page's colour", () => {
    expect(sessionWindowRs).toMatch(/\.visible\(false\)[\s\S]{0,300}\.background_color\(page_color\(app\)\)/);
    expect(sessionWindowRs).toMatch(/PageLoadEvent::Finished\) && !w\.is_visible\(\)\.unwrap_or\(true\)/);
    // no show right after build any more, only the fallback
    expect(sessionWindowRs).not.toMatch(/place(_sized)?\(&app, &w, open(, size)?\);\s*let _ = w\.show\(\);/);
    expect(sessionWindowRs.match(/show_when_painted\(&w\);/g)).toHaveLength(2);
  });
});
