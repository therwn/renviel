import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { currentLang, LANG_CHOICE, resolveLang, setCurrentLanguage, t, tt } from "./i18n";
import i18nSrc from "./i18n.ts?raw";
import sidebar from "./components/Sidebar.tsx?raw";
import settings from "./components/SettingsModal.tsx?raw";
import menusRs from "../src-tauri/src/native_menus.rs?raw";
import infoPlist from "../src-tauri/Info.plist?raw";
import tauriConf from "../src-tauri/tauri.conf.json";
import { reportIssueUrl } from "./lib/links";
import { readBootLook, rememberBootLook } from "./lib/boot-look";

// English only for now (2026-12-25). To offer languages again, turn every one
// of these on together: LANG_CHOICE (i18n.ts), LANG_CHOICE (native_menus.rs),
// `tr` in Info.plist and "Turkish" in the installer's languages.
describe("the app is in English only", () => {
  beforeAll(() => void (LANG_CHOICE.on = false));
  afterAll(() => {
    LANG_CHOICE.on = true;
    setCurrentLanguage("system");
  });

  it("ships with the choice off, in the window, the menus and the installer", () => {
    expect(i18nSrc).toContain("export const LANG_CHOICE = { on: import.meta.env.MODE === \"test\" };");
    expect(menusRs).toContain("pub const LANG_CHOICE: bool = false;");
    expect(infoPlist).toMatch(/<key>CFBundleLocalizations<\/key>\s*<array>\s*<string>en<\/string>\s*<\/array>/);
    expect(tauriConf.bundle.windows.nsis.languages).toEqual(["English"]);
  });

  it("shows English whatever is stored or the computer speaks", () => {
    const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: { language: "tr-TR", userAgent: "" }, configurable: true });
    try {
      for (const stored of ["tr", "system", "en", undefined]) {
        expect(resolveLang(stored)).toBe("en");
        setCurrentLanguage(stored);
        expect(currentLang()).toBe("en");
        expect(tt("settings.title")).toBe("Settings");
      }
      expect(t("tr", "settings.title")).toBe("Settings");
      expect(reportIssueUrl("0.1.3")).not.toContain("lang=");
    } finally {
      if (orig) Object.defineProperty(globalThis, "navigator", orig);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it("the next launch's first frame is English too", () => {
    const store = new Map<string, string>();
    const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
      configurable: true,
    });
    try {
      rememberBootLook({ ui_scale: 1, density: "compact", language: "tr" });
      expect(readBootLook().language).toBe("en");
    } finally {
      if (had) Object.defineProperty(globalThis, "localStorage", had);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("offers no language anywhere", () => {
    expect(sidebar).toMatch(/\{LANG_CHOICE\.on && \(\s*<DropdownMenuSub>\s*<DropdownMenuSubTrigger>\s*<Languages \/>/);
    expect(settings).toMatch(/\{LANG_CHOICE\.on && \(\s*<>\s*<GroupTitle>\{T\("settings\.section\.language"\)\}/);
    // the search doesn't send anyone looking for it to a page without it
    expect(settings).toContain('(LANG_CHOICE.on ? "language dil türkçe ingilizce " : "")');
  });
});
