import { describe, expect, it } from "vitest";

// Owner, 2026-11-30: no blue progress anywhere in the app. Bars, rings,
// spinners and "running" pills use the text colour; blue (--ring) stays for
// focus rings, links and checks.
const files = import.meta.glob("./components/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("progress is never blue", () => {
  it("draws no running spinner, progress fill or running pill in --ring", () => {
    for (const [f, src] of Object.entries(files)) {
      expect(src, f).not.toMatch(/animate-spin[^"]*text-ring/);
      expect(src, f).not.toMatch(/h-full[^"]*\bbg-ring\b/);
      expect(src, f).not.toMatch(/running: "[^"]*\btext-ring\b/);
      expect(src, f).not.toMatch(/"running" && "bg-ring/);
      expect(src, f).not.toMatch(/stroke-ring/);
    }
    expect(files["./components/ContextRing.tsx"]).toContain('muted: "bg-foreground"');
    expect(files["./components/Onboarding.tsx"]).toContain('i <= idx ? "bg-foreground"');
    expect(files["./components/QuestionCard.tsx"]).toContain('"w-4 bg-foreground"');
  });
});
