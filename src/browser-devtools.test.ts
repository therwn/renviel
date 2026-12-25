import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLanguage, t } from "./i18n";
import { devtoolsErrorText, devtoolsRefusal, devtoolsSettingDesc } from "./lib/browser-devtools";
import { IMPORT_NEVER, parseSettingsImport } from "./lib/settings-import";
import BrowserView from "./components/BrowserView";
import browserView from "./components/BrowserView.tsx?raw";
import appTsx from "./App.tsx?raw";
import settingsTsx from "./components/SettingsModal.tsx?raw";
import apiTs from "./api.ts?raw";
import browserRs from "../src-tauri/src/browser.rs?raw";

const view = (devtools: boolean) =>
  renderToStaticMarkup(
    createElement(BrowserView, {
      url: "https://example.com/",
      nonce: 1,
      active: true,
      full: false,
      zoom: 1,
      onToggleFull: () => {},
      onClose: () => {},
      onPick: () => {},
      sessionId: null,
      profiles: [],
      onProfilesChanged: () => {},
      devtools,
    }),
  );

describe("the in-app browser's developer tools", () => {
  it("show a toolbar button only with the setting on, waiting for a pane", () => {
    setCurrentLanguage("en");
    expect(view(false)).not.toContain('data-testid="browser-devtools"');
    const on = view(true);
    expect(on).toContain('data-testid="browser-devtools"');
    expect(on).toMatch(/<button[^>]*aria-label="Developer tools"[^>]*disabled=""/);
  });

  it("read the setting from Settings and open the pane again when it changes", () => {
    expect(appTsx).toContain("devtools={!!settings?.browser_devtools}");
    const effect = /useEffect\(\(\) => \{\s*if \(devtoolsRef\.current === devtools\) return;[\s\S]*?\}, \[devtools\]\);/.exec(browserView)?.[0];
    expect(effect, "a change of the setting reopens the pane at its page").toBeTruthy();
    expect(effect).toContain("restart()");
    expect(settingsTsx).toMatch(/checked=\{!!s\.browser_devtools\}\s*onChange=\{\(v\) => set\("browser_devtools", v\)\}/);
    expect(apiTs).toContain('invoke<void>("browser_devtools", { label })');
    // a pane made before the setting: made again rather than an error
    expect(browserView).toMatch(/devtoolsRefusal\(e\) === "reopen"[\s\S]{0,80}restart\(\);/);
    // the setting is Rust's to read, at the pane's creation
    expect(browserRs).toContain("st.settings.browser_devtools,");
  });

  it("say each refusal plainly, in both languages", () => {
    for (const lang of ["en", "tr"] as const) {
      setCurrentLanguage(lang);
      expect(devtoolsErrorText("browser-devtools:off")).toBe(t(lang, "browser.devtools.err.off"));
      expect(devtoolsErrorText("Error: browser-devtools:safari")).toBe(t(lang, "browser.devtools.err.safari"));
      expect(devtoolsErrorText("browser-devtools:failed")).toBe(t(lang, "browser.devtools.err.failed"));
      expect(devtoolsErrorText("something else")).toBe(t(lang, "browser.devtools.err.failed"));
    }
    setCurrentLanguage("en");
    expect(devtoolsErrorText("browser-devtools:safari")).toContain("Develop menu");
    expect(devtoolsRefusal("browser-devtools:reopen")).toBe("reopen");
    expect(devtoolsRefusal("browser-devtools:other")).toBeNull();
    expect(devtoolsRefusal(new Error("x"))).toBeNull();
  });

  it("name Safari's Develop menu on a Mac only", () => {
    const T = (k: Parameters<typeof t>[1]) => t("en", k);
    expect(devtoolsSettingDesc(T, true)).toContain("Safari");
    expect(devtoolsSettingDesc(T, false)).not.toContain("Safari");
    expect(devtoolsSettingDesc(T, false)).toContain("Renviel's own window never can");
    expect(devtoolsSettingDesc((k) => t("tr", k), true)).toContain("Geliştir menüsü");
  });

  it("never arrive with an imported settings file", () => {
    expect(IMPORT_NEVER).toContain("browser_devtools");
    expect(parseSettingsImport({ theme: "dark", browser_devtools: true }).browser_devtools).toBe(true);
    expect(() => parseSettingsImport({ theme: "dark", browser_devtools: "yes" })).toThrow();
  });
});
