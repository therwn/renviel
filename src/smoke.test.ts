import { describe, expect, it } from "vitest";
import { cn } from "./lib/utils";
import { dict, resolveLang, setCurrentLanguage, t } from "./i18n";
import { reportIssueUrl } from "./lib/links";

// Smoke tests — keep cheap and DOM-free; the goal is wiring vitest into the
// repo plus guarding a few pure helpers that regressions tend to hit first.

describe("cn", () => {
  it("merges tailwind classes, last wins on conflicts", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
    expect(cn("text-red-500", undefined, false && "hidden")).toBe(
      "text-red-500",
    );
  });
});

describe("i18n", () => {
  it("returns explicit languages as-is", () => {
    expect(resolveLang("tr")).toBe("tr");
    expect(resolveLang("en")).toBe("en");
  });

  it("resolves system/unset from navigator.language", () => {
    const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const setNav = (language: string) =>
      Object.defineProperty(globalThis, "navigator", { value: { language }, configurable: true });
    try {
      setNav("tr-TR");
      expect(resolveLang("system")).toBe("tr");
      expect(resolveLang(undefined)).toBe("tr");
      setNav("en-US");
      expect(resolveLang("system")).toBe("en");
      setNav("de-DE");
      expect(resolveLang(null)).toBe("en");
    } finally {
      if (orig) Object.defineProperty(globalThis, "navigator", orig);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it("translates known keys and interpolates vars", () => {
    expect(t("en", "settings.title")).toBe("Settings");
    expect(t("tr", "settings.title")).toBe("Ayarlar");
    expect(t("en", "settings.about.version", { v: "1.2.3" })).toBe("Version 1.2.3 · Beta");
    expect(t("tr", "update.card.askMany", { n: 3 })).toBe("3 tur çalışıyor");
  });

  it("has a Turkish entry for every English key", () => {
    const en = Object.keys(dict.en);
    const tr = new Set(Object.keys(dict.tr));
    expect(en.filter((k) => !tr.has(k))).toEqual([]);
  });

  it("falls back to the key for unknown strings", () => {
    expect(t("en", "no.such.key" as never)).toBe("no.such.key");
  });
});

describe("reportIssueUrl", () => {
  it("opens the contact form in the app's language", () => {
    // the site ignores Accept-Language: a Turkish UI must ask for TR itself
    expect(reportIssueUrl("0.1.3", "tr")).toBe("https://renviel.com/contact?type=bug&v=0.1.3&lang=tr");
    expect(reportIssueUrl("0.1.3", "en")).toBe("https://renviel.com/contact?type=bug&v=0.1.3");
  });

  it("follows the current app language by default", () => {
    setCurrentLanguage("tr");
    try {
      expect(new URL(reportIssueUrl("")).searchParams.get("lang")).toBe("tr");
    } finally {
      setCurrentLanguage("system");
    }
  });
});
