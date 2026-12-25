import { describe, expect, it } from "vitest";
import { footerMode, openingCat } from "./lib/settings-nav";
import settingsSrc from "./components/SettingsModal.tsx?raw";

const CATS = ["appearance", "memory", "account", "accounts", "models", "usage", "history", "data", "about"] as const;

describe("the page Settings opens on", () => {
  it("opens the page asked for", () => {
    expect(openingCat("models", "usage", CATS)).toBe("models");
  });
  it("else the page the person had open last", () => {
    expect(openingCat(undefined, "usage", CATS)).toBe("usage");
  });
  it("else Appearance, never the optional account page", () => {
    expect(openingCat(undefined, null, CATS)).toBe("appearance");
    expect(openingCat(undefined, "gone", CATS)).toBe("appearance");
  });
  it("puts the Renviel account last in the General group", () => {
    const general = settingsSrc.slice(settingsSrc.indexOf('title: "settings.group.general"'), settingsSrc.indexOf('title: "settings.group.providers"'));
    const ids = [...general.matchAll(/id: "(\w+)"/g)].map((m) => m[1]);
    expect(ids[0]).toBe("appearance");
    expect(ids[ids.length - 1]).toBe("account");
  });
});

describe("the footer", () => {
  it("offers only Close on pages that stage nothing", () => {
    for (const c of ["account", "accounts", "usage", "history"]) expect(footerMode(c, false)).toBe("close");
  });
  it("keeps Save / Cancel where settings are staged", () => {
    for (const c of ["appearance", "models", "data", "about"]) expect(footerMode(c, false)).toBe("save");
  });
  it("keeps Save / Cancel everywhere while a change waits", () => {
    for (const c of ["account", "usage", "history"]) expect(footerMode(c, true)).toBe("save");
  });
});

describe("the dialog's size and nav", () => {
  it("is a page of the main area, not a dialog (owner, 2026-11-27)", () => {
    expect(settingsSrc).not.toMatch(/<Dialog\b|<DialogContent/);
    expect(settingsSrc).toContain("<section\n      data-settings-root");
    // a card row on top of each column, a readable column on a wide window
    expect(settingsSrc.match(/<TopBar /g)?.length).toBe(2);
    expect(settingsSrc).toContain('data-settings-page className="mx-auto w-full max-w-3xl px-6 py-5"');
    expect(settingsSrc).toContain('data-testid="settings-close"');
  });
  it("has no 10px text", () => {
    expect(settingsSrc).not.toMatch(/text-\[10px\][^"]*uppercase|uppercase[^"]*text-\[10px\]/);
  });
});

describe("the default model and effort rows", () => {
  it("keep a list inside the field's box, a long name cut with an ellipsis", () => {
    // Row `field` is a fixed w-56 box; a w-fit trigger that can't shrink ran
    // out of it and over the row's label
    for (const aria of ['settings.models.modelAria"', 'settings.models.defaultEffort")}']) {
      // the last use: the model's text box (no list) names it first
      const at = settingsSrc.lastIndexOf(`aria-label={T("${aria}`);
      expect(at).toBeGreaterThan(0);
      const trigger = settingsSrc.slice(settingsSrc.lastIndexOf("<SelectTrigger", at), at);
      expect(trigger).toContain('className="min-w-0 max-w-full"');
    }
    // (none saved: the same box as its placeholder)
    expect(settingsSrc).toMatch(
      /<SelectValue( placeholder=\{<span className="truncate">\{shown\}<\/span>\})?>\s*<span className="truncate">\{shown\}<\/span>/
    );
  });
});
