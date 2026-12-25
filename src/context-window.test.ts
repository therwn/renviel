import { describe, expect, it } from "vitest";
import { formatWindow, isStaleContext, sameModel } from "./lib/context-window";
import { dict } from "./i18n";

describe("context window helpers", () => {
  it("formats a catalog window", () => {
    expect(formatWindow(272000)).toBe("272k");
    expect(formatWindow(262144)).toBe("262k");
    expect(formatWindow(1_000_000)).toBe("1M");
    expect(formatWindow(1_048_576)).toBe("1.05M");
    expect(formatWindow(0)).toBeNull();
    expect(formatWindow(null)).toBeNull();
    expect(formatWindow(undefined)).toBeNull();
  });

  it("matches the same model under different spellings", () => {
    expect(sameModel("gpt-5", "GPT-5")).toBe(true);
    expect(sameModel("claude-sonnet-4-5-20250929", "claude-sonnet-4-5")).toBe(true);
    expect(sameModel("openai/gpt-5", "gpt-5")).toBe(true);
    expect(sameModel("gpt-5", "gpt-50")).toBe(false);
    expect(sameModel("gpt-5", "claude-opus-4-8")).toBe(false);
  });

  it("is stale only when both models are known and differ", () => {
    expect(isStaleContext("gpt-5", "gpt-6")).toBe(true);
    expect(isStaleContext("gpt-5", "gpt-5")).toBe(false);
    expect(isStaleContext(null, "gpt-6")).toBe(false);
    expect(isStaleContext("gpt-5", null)).toBe(false);
    expect(isStaleContext(undefined, undefined)).toBe(false);
    expect(isStaleContext("", "gpt-6")).toBe(false);
  });

  it("has the new strings in both languages", () => {
    for (const k of ["chat.contextStaleTip", "chat.ring.ctxUnmeasured", "chat.ring.limitReset"]) {
      expect((dict.en as Record<string, string>)[k], k).toBeTruthy();
      expect((dict.tr as Record<string, string>)[k], k).toBeTruthy();
    }
  });
});
