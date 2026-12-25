import { describe, expect, it } from "vitest";
import { parseClaudeUsage, usageTone } from "./lib/claude-usage";
import chatSrc from "./components/Chat.tsx?raw";

// Claude Code 2.1.289's answer to /usage on a subscription login, as the chat stored it
const REAL = `You are currently using your subscription to power your Claude Code usage

Current session: 43% used · resets Oct 27 at 5:30am (Africa/Nairobi) Current week (all models): 25% used · resets Nov 1 at 12pm (Africa/Nairobi) Current week (Fable): 0% used · resets Nov 1 at 12pm (Africa/Nairobi)

What's contributing to your limits usage? Approximate, based on local sessions on this machine — does not include other devices or claude.ai. Behaviors are independent characteristics, not a breakdown.

Last 24h · 11 requests · 1 session Top MCP servers: renviel-approve 13%, renviel 11%

Last 7d · 11 requests · 1 session Top MCP servers: renviel-approve 13%, renviel 11%`;

describe("Claude's /usage as meters", () => {
  it("reads every window, its use and its reset", () => {
    const u = parseClaudeUsage(REAL)!;
    expect(u.lead).toBe("You are currently using your subscription to power your Claude Code usage");
    expect(u.windows).toEqual([
      { name: "Current session", used: 43, resets: "Oct 27 at 5:30am (Africa/Nairobi)" },
      { name: "Current week (all models)", used: 25, resets: "Nov 1 at 12pm (Africa/Nairobi)" },
      { name: "Current week (Fable)", used: 0, resets: "Nov 1 at 12pm (Africa/Nairobi)" },
    ]);
    expect(u.periods).toEqual([
      "Last 24h · 11 requests · 1 session Top MCP servers: renviel-approve 13%, renviel 11%",
      "Last 7d · 11 requests · 1 session Top MCP servers: renviel-approve 13%, renviel 11%",
    ]);
    expect(u.rest).not.toContain("Last 24h");
    expect(u.rest).toContain("What's contributing");
  });

  it("leaves any other reply alone", () => {
    expect(parseClaudeUsage("The tests pass now.")).toBeNull();
    expect(parseClaudeUsage("Disk is 80% used on /dev/disk1")).toBeNull();
  });

  it("colours a bar by how full it is", () => {
    expect([usageTone(10), usageTone(85), usageTone(100)]).toEqual(["ok", "warn", "full"]);
  });

  it("draws only on a Claude reply", () => {
    expect(chatSrc).toMatch(/m\.provider === "claude" \? parseClaudeUsage\(m\.text\) : null/);
  });
});
