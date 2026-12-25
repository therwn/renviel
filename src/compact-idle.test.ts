import { describe, expect, it } from "vitest";
import { compactOfferReason } from "./lib/compact";
import chatSrc from "./components/Chat.tsx?raw";

// a Claude subscription session idle for over an hour
// reads its whole context again (the prompt cache lasted an hour)
describe("the compact offer's reason", () => {
  const now = 10_000_000_000;
  const base = { cliSession: "t", used: 120_000, window: 200_000, offer: true, text: "go on", provider: "claude" as const, subscription: true, lastAt: now - 2 * 3600_000, now };

  it("is the idle one for a big, idle Claude subscription session", () => {
    expect(compactOfferReason(base)).toBe("idle");
    expect(compactOfferReason({ ...base, lastAt: now - 30 * 60_000 })).toBeNull();
    expect(compactOfferReason({ ...base, used: 20_000 })).toBeNull();
    expect(compactOfferReason({ ...base, provider: "codex" })).toBeNull();
    expect(compactOfferReason({ ...base, subscription: false })).toBeNull();
    expect(compactOfferReason({ ...base, offer: false })).toBeNull();
    expect(compactOfferReason({ ...base, text: "/compact" })).toBeNull();
  });

  it("is the full one past 85%, whatever the idle time", () => {
    expect(compactOfferReason({ ...base, used: 190_000 })).toBe("full");
    expect(compactOfferReason({ ...base, used: 190_000, provider: "codex" })).toBe("full");
  });

  it("is shown with its own words", () => {
    expect(chatSrc).toContain('compactOffer.reason === "idle"');
  });
});
