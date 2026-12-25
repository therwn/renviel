import { describe, expect, it } from "vitest";
import { canSteer as steerRule } from "./lib/steer";
import { parseSettingsImport, SettingsImportError } from "./lib/settings-import";
import { dict } from "./i18n";

// Which running turns take a queued message into the turn (the queue's Steer
// button): Codex through its app-server, Claude only in the experimental
// live-steering mode.

type Ctx = Parameters<typeof steerRule>[0];
const s = (over: Record<string, unknown> = {}) => ({ permissions: {}, ...over }) as NonNullable<Ctx["settings"]>;
// a turn runs (the queue card's Steer button only exists then)
const canSteer = (provider: Ctx["provider"], settings: Ctx["settings"]) => steerRule({ running: true, provider, settings });

describe("canSteer", () => {
  it("Codex steers unless Live answers is off (Supervised always runs on the app-server)", () => {
    expect(canSteer("codex", s())).toBe(true);
    expect(canSteer("codex", s({ codex_live: true }))).toBe(true);
    expect(canSteer("codex", s({ codex_live: false }))).toBe(false);
    expect(canSteer("codex", s({ codex_live: false, permissions: { codex: "supervised" } }))).toBe(true);
    // settings not loaded yet: the default is on
    expect(canSteer("codex", null)).toBe(true);
  });

  it("Claude steers only when the experimental setting started the turn that way", () => {
    expect(canSteer("claude", s())).toBe(false);
    expect(canSteer("claude", s({ claude_live_steer: false }))).toBe(false);
    expect(canSteer("claude", s({ claude_live_steer: true }))).toBe(true);
    expect(canSteer("claude", null)).toBe(false);
    // Codex's switches mean nothing to Claude
    expect(canSteer("claude", s({ codex_live: true, permissions: { codex: "supervised" } }))).toBe(false);
  });

  it("no other provider steers, whatever the settings say", () => {
    for (const p of ["opencode", "copilot", "cursor", "grok", "pi", "antigravity"] as const) {
      expect(canSteer(p, s({ claude_live_steer: true, codex_live: true }))).toBe(false);
    }
    expect(canSteer(undefined, s({ claude_live_steer: true }))).toBe(false);
  });
});

describe("claude_live_steer setting", () => {
  it("is imported as a boolean and refused as anything else", () => {
    // (an export always carries a theme or MCP servers: the parser's old guard)
    expect(parseSettingsImport({ settings: { theme: "dark", claude_live_steer: true } })).toEqual({ theme: "dark", claude_live_steer: true });
    expect(parseSettingsImport({ theme: "dark", claude_live_steer: false })).toEqual({ theme: "dark", claude_live_steer: false });
    try {
      parseSettingsImport({ settings: { theme: "dark", claude_live_steer: "yes" } });
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(SettingsImportError);
      expect((e as SettingsImportError).field).toBe("claude_live_steer");
    }
  });

  it("has its strings in both languages, and says it is experimental", () => {
    for (const lang of ["en", "tr"] as const) {
      const d = dict[lang] as Record<string, string>;
      expect(d["claudeSteer.setting"]).toBeTruthy();
      expect(d["claudeSteer.settingDesc"].length).toBeGreaterThan(40);
    }
    expect(dict.en["claudeSteer.setting"]).toMatch(/experimental/i);
    expect(dict.tr["claudeSteer.setting"]).toMatch(/deneysel/i);
    // house style: no em dashes in copy
    for (const k of ["claudeSteer.setting", "claudeSteer.settingDesc"] as const) {
      expect(dict.en[k]).not.toContain("—");
      expect(dict.tr[k]).not.toContain("—");
    }
  });
});
