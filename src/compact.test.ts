import { describe, expect, it } from "vitest";
import { compactsNatively, shouldOfferCompact } from "./lib/compact";

const base = { cliSession: "ses_1", used: 90_000, window: 100_000, offer: undefined, text: "next step" };

describe("compact", () => {
  it("knows which CLIs compact themselves", () => {
    expect(compactsNatively("claude")).toBe(true);
    expect(compactsNatively("codex")).toBe(true);
    expect(compactsNatively("opencode")).toBe(false);
    expect(compactsNatively(null)).toBe(false);
  });

  it("offers to compact past 85%", () => {
    expect(shouldOfferCompact(base)).toBe(true);
    expect(shouldOfferCompact({ ...base, used: 84_000 })).toBe(false);
  });

  it("never when switched off, without a thread, a reading, or for /compact itself", () => {
    expect(shouldOfferCompact({ ...base, offer: false })).toBe(false);
    expect(shouldOfferCompact({ ...base, cliSession: null })).toBe(false);
    expect(shouldOfferCompact({ ...base, used: null })).toBe(false);
    expect(shouldOfferCompact({ ...base, window: 0 })).toBe(false);
    expect(shouldOfferCompact({ ...base, stale: true })).toBe(false);
    expect(shouldOfferCompact({ ...base, text: " /compact " })).toBe(false);
  });
});
