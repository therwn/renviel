import { describe, expect, it } from "vitest";
import type { Quota } from "./api";
import { arcDash, contextTone, limitTone, reportsContext, ringLabel, ringState } from "./lib/context-ring";
import { windowAside } from "./lib/context-window";
import { setCurrentLanguage, tt } from "./i18n";
import chatSrc from "./components/Chat.tsx?raw";
import frameSrc from "./components/ComposerFrame.tsx?raw";
import ringSrc from "./components/ContextRing.tsx?raw";

const NOW = Date.UTC(2026, 10, 15, 12, 0, 0);
const q = (used: number, minutes: number, resetInMin: number | null): Quota =>
  ({
    used_percent: used,
    window_minutes: minutes,
    resets_at: resetInMin === null ? null : String(Math.round((NOW + resetInMin * 60_000) / 1000)),
  }) as Quota;

describe("context ring state", () => {
  it("shows no reading as empty, never invents one", () => {
    const s = ringState({ ctx: null, unmeasuredWindow: 272000, quota: null, signedIn: true, now: NOW });
    expect(s.ctx).toBeNull();
    expect(s.unmeasuredWindow).toBe(272000);
    expect(s.limit).toBeNull();
    expect(s.windows).toEqual([]);
    // a zero window is no reading
    expect(ringState({ ctx: { used: 5, window: 0, stale: false }, signedIn: true, now: NOW }).ctx).toBeNull();
  });

  it("keeps the context thresholds and the stale flag", () => {
    expect(contextTone(0.5)).toBe("muted");
    expect(contextTone(0.8)).toBe("warn");
    expect(contextTone(0.95)).toBe("bad");
    const s = ringState({ ctx: { used: 230_000, window: 272_000, stale: true }, unmeasuredWindow: 1, signedIn: true, now: NOW });
    expect(s.ctx).toMatchObject({ pct: 85, tone: "warn", stale: true });
    // a reading wins over the catalog's window
    expect(s.unmeasuredWindow).toBeNull();
    // a reading past the window draws a full ring, the number stays true
    const over = ringState({ ctx: { used: 300, window: 200, stale: false }, signedIn: true, now: NOW });
    expect(over.ctx).toMatchObject({ share: 1, pct: 150, tone: "bad" });
  });

  it("takes the account's tightest live window, and none from a reset or signed-out one", () => {
    const quota = [q(30, 300, 60), q(85, 10080, 3 * 1440), q(99, 300, -5)];
    const s = ringState({ ctx: null, quota, signedIn: true, now: NOW });
    // the expired 99% window is history: the weekly 85% one is the tightest
    expect(s.windows.map((w) => w.window_minutes)).toEqual([10080, 300]);
    expect(s.limit).toMatchObject({ left: 15, tone: "warn" });
    expect(s.limit!.usedShare).toBeCloseTo(0.85);
    expect(ringState({ ctx: null, quota, signedIn: false, now: NOW }).limit).toBeNull();
  });

  it("colours a limit by what is left", () => {
    expect(limitTone(64)).toBe("muted");
    expect(limitTone(20)).toBe("warn");
    expect(limitTone(0)).toBe("bad");
  });

  it("draws arcs within the circle", () => {
    expect(arcDash(0, 8)).toBe(`0.00 ${(16 * Math.PI).toFixed(2)}`);
    expect(arcDash(2, 8)).toBe(`${(16 * Math.PI).toFixed(2)} ${(16 * Math.PI).toFixed(2)}`);
    expect(arcDash(0.5, 4)).toBe(`${(4 * Math.PI).toFixed(2)} ${(8 * Math.PI).toFixed(2)}`);
  });

  it("says both parts in one line, in both languages", () => {
    const fmt = { tokens: (n: number) => String(n), window: () => "Weekly", reset: () => "17:40" };
    for (const lang of ["en", "tr"] as const) {
      setCurrentLanguage(lang);
      const full = ringLabel(
        ringState({ ctx: { used: 50, window: 100, stale: false }, quota: [q(36, 10080, 60)], signedIn: true, now: NOW }),
        tt,
        fmt
      );
      expect(full).toContain(lang === "en" ? "50%" : "%50");
      expect(full).toContain(lang === "en" ? "64% left" : "%64 kaldı");
      expect(full).toContain("17:40");
      const empty = ringLabel(ringState({ ctx: null, signedIn: true, now: NOW }), tt, fmt);
      expect(empty).toBe(`${tt("chat.ring.ctxNone")} · ${tt("chat.ring.limitNone")}`);
      expect(full + empty).not.toContain("—");
    }
    setCurrentLanguage("system");
  });
});

describe("model rows' windows", () => {
  it("say the one window the CLI runs the model with, never an \"up to\" (owner, 2026-11-27)", () => {
    expect(windowAside({ context_window: 500_000, max_context_window: 872_000 } as never)).toBe("500k");
    expect(windowAside({ context_window: 272_000 })).toBe("272k");
    expect(windowAside({ max_context_window: 872_000 } as never)).toBeNull();
  });
});

describe("where the ring sits", () => {
  it("is always in the composer's row, under the send button, in every Chat", () => {
    // no longer only when a reading exists
    expect(chatSrc).not.toMatch(/\{ctx && \(\s*\/\/ the context ring/);
    // Send's centre: 1 px stroke + 8 px gap + its 14 = the line's 11 + the ring's 12
    expect(chatSrc).toMatch(/className=\{COMPOSER_LINE\}[\s\S]*<ContextRing\s+ctx=/);
    expect(frameSrc).toMatch(/COMPOSER_LINE = "[^"]*pr-\[11px\]"/);
    // the Settings → Usage door closes the panel first
    expect(ringSrc).toMatch(/setOpen\(false\);\s*onOpenUsage\(\);/);
  });
});

describe("an empty reading promises nothing", () => {
  it("says a CLI that never reports context doesn't, and words the rest without a promise", () => {
    // every CLI Renviel runs reports one now (Kiro, which didn't, went on 2026-11-26)
    expect(reportsContext("pi")).toBe(true);
    expect(reportsContext("claude")).toBe(true);
    expect(reportsContext(undefined)).toBe(true);
    for (const lang of ["en", "tr"] as const) {
      setCurrentLanguage(lang);
      const text = tt("chat.ring.notMeasured");
      expect(text).not.toMatch(/next reply|after the next|sonraki yanıt/i);
    }
    setCurrentLanguage("en");
    expect(ringSrc).toMatch(/!reportsContext\(provider\)\s*\?\s*t\("chat\.ring\.notReported"\)/);
  });
});
