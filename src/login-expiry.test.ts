import { describe, expect, it } from "vitest";
import { LOGIN_WARN_DAYS, loginEndText, loginEndsIn } from "./lib/login-expiry";
import { tt } from "./i18n";

// the account rows warn before a Claude sign-in ends
describe("a sign-in's end", () => {
  const now = Date.UTC(2026, 10, 26, 12);
  const p = (days: number | null, hint: string | null = "me@x") => ({ account_hint: hint, login_expires_at: days === null ? null : Math.floor(now / 1000) + days * 86400 + 60 });

  it("is warned of within ten days, not before, and only for a signed-in account", () => {
    expect(loginEndsIn(p(6), now)).toBe(6);
    expect(loginEndsIn(p(LOGIN_WARN_DAYS + 5), now)).toBeNull();
    expect(loginEndsIn(p(null), now)).toBeNull();
    expect(loginEndsIn(p(3, null), now)).toBeNull();
    expect(loginEndsIn(p(-2), now)).toBeLessThan(0);
  });

  it("is said in words", () => {
    const t = (k: Parameters<typeof tt>[0], v?: Record<string, string | number>) => tt(k, v);
    expect(loginEndText(6, t)).toMatch(/6/);
    expect(loginEndText(0, t)).toBe(tt("login.endsToday"));
    expect(loginEndText(-1, t)).toBe(tt("login.ended"));
  });
});

import settingsModalSrc from "./components/SettingsModal.tsx?raw";
import modelRs from "../src-tauri/src/model.rs?raw";
// Claude's subagent effort has a row of its own
describe("the subagent effort", () => {
  it("is set in Settings and keyed as the backend reads it", () => {
    expect(settingsModalSrc).toContain('const SUBAGENT_EFFORT_KEY = "claude:subagent";');
    expect(modelRs).toContain('pub const SUBAGENT_EFFORT_KEY: &str = "claude:subagent";');
    expect(settingsModalSrc).toContain('label={T("settings.models.subagentEffort")}');
  });
});
