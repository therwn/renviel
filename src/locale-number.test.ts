import { afterEach, describe, expect, it } from "vitest";
import { setCurrentLanguage, t } from "./i18n";
import { fmtTokens as footerTokens } from "./components/ChatExtras";
import { fmtTokens } from "./components/usage-ui";
import { formatWindow } from "./lib/context-window";
import { compactTokens } from "./lib/goal-loop";
import { fmtBytes } from "./lib/install-progress";
import { clockText, dec, percent, uiLocale } from "./lib/locale-number";
import { fmtCheckDuration } from "./lib/pr";
import { fmtToolDuration } from "./lib/tool-result";
import { fmtTok } from "./lib/usage-stats";
import modalSrc from "./components/SettingsModal.tsx?raw";

const files = import.meta.glob(["./components/**/*.tsx", "./lib/**/*.ts", "./App.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("numbers in the UI's language", () => {
  afterEach(() => setCurrentLanguage("en"));

  it("dates follow the system only when it speaks the app's language", () => {
    setCurrentLanguage("en");
    expect(uiLocale("en-GB")).toBeUndefined();
    expect(new Date(2026, 11, 18).toLocaleDateString(uiLocale("tr-TR"), { month: "short", day: "numeric" })).toBe("Dec 18");
    setCurrentLanguage("tr");
    expect(uiLocale("tr")).toBeUndefined();
    expect(new Date(2026, 11, 18).toLocaleDateString(uiLocale("en-US"), { month: "short", day: "numeric" })).toBe("18 Ara");
    // a call that names a month, a day or a whole date never leaves the locale out
    const bare = Object.entries(files).filter(([, src]) => /toLocaleDateString\((undefined|\[\]|\))|toLocaleString\((undefined|\[\]|\))/.test(src)).map(([p]) => p);
    expect(bare).toEqual([]);
  });

  it("English: a point, the percent sign after, h / m / s", () => {
    setCurrentLanguage("en");
    expect([fmtTok(2_000_000), fmtTokens(2_000_000), footerTokens(1_234), formatWindow(1_048_576), fmtBytes(1.2e9)]).toEqual(["2.0M", "2.0M", "1.2k", "1.05M", "1.2 GB"]);
    expect([percent(72), clockText(12), clockText(185), fmtCheckDuration(3_780_000)]).toEqual(["72%", "12s", "3m 05s", "1h 03m"]);
  });

  it("Turkish: a comma, the percent sign in front, sa / dk / sn", () => {
    setCurrentLanguage("tr");
    expect([fmtTok(2_000_000), fmtTokens(2_000_000), footerTokens(1_234), formatWindow(1_048_576), fmtBytes(1.2e9)]).toEqual(["2,0M", "2,0M", "1,2k", "1,05M", "1,2 GB"]);
    expect([compactTokens(2_000_000), compactTokens(1_250_000), dec(3)]).toEqual(["2M", "1,3M", "3"]);
    expect([percent(72), clockText(12), clockText(185), fmtCheckDuration(3_780_000), fmtToolDuration(1_200)]).toEqual(["%72", "12sn", "3dk 05sn", "1sa 03dk", "1,2sn"]);
  });

  it("an hour is never the s that seconds use", () => {
    expect(t("tr", "usage.hm", { h: 4, m: 59 })).toBe("4sa 59dk");
    expect(t("tr", "usage.dh", { d: 6, h: 23 })).toBe("6g 23sa");
    expect(t("tr", "usage.window.session", { h: 5 })).toBe("Oturum (5sa)");
  });

  it("no component writes a share or a clock with English marks of its own", () => {
    for (const [file, src] of Object.entries(files)) {
      expect(src, file).not.toMatch(/Math\.floor\(s \/ 60\)\}m /);
      expect(src, file).not.toMatch(/shown=\{`\$\{[^`]*\}%`\}/);
      expect(src, file).not.toMatch(/\{Math\.round\([^{}]*\)\}%/);
    }
  });

  it("History counts in the singular Turkish uses after a number, and the shortcut list names /ad", () => {
    expect(modalSrc).not.toMatch(/T\("settings\.[a-zA-Z.]+"\)\.toLowerCase\(\)/);
    expect(t("tr", "settings.history.sessionsWord")).toBe("oturum");
    expect(t("tr", "settings.history.messagesWord")).toBe("mesaj");
    expect(t("tr", "settings.keys.slashName")).toBe("/ad");
    expect(modalSrc).toContain('keys === "/name" ? T("settings.keys.slashName") : keys');
  });
});
