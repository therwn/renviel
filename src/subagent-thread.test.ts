import { describe, expect, it } from "vitest";
import src from "./components/SubagentThread.tsx?raw";
import { readTickets } from "./lib/subagent-thread";

describe("subagent drawer reads", () => {
  it("only the latest read's answer counts", () => {
    const t = readTickets();
    const a = t.begin(); // subagent A's read
    t.invalidate(); // the drawer moves to subagent B
    const b = t.begin();
    expect(t.current(a)).toBe(false);
    expect(t.current(b)).toBe(true);
    const refresh = t.begin(); // a quiet refresh of B
    expect(t.current(b)).toBe(false);
    expect(t.current(refresh)).toBe(true);
    t.invalidate(); // closed
    expect(t.current(refresh)).toBe(false);
  });

  it("the drawer checks the ticket before using an answer", () => {
    expect(src).toMatch(/\(th\) => \{\s*if \(!tickets\.current\(ticket\)\) return;\s*setThread\(th\)/);
    expect(src).toMatch(/\(e\) => \{\s*if \(!tickets\.current\(ticket\)\) return;/);
    // (a closing sheet keeps its transcript: the reset waits for the next subagent)
    expect(src).toMatch(/useEffect\(\(\) => \{(\s*\/\/[^\n]*)*\s*if \(!mine\) return;\s*tickets\.invalidate\(\);\s*inFlight\.current = null;/);
  });

  it("a quiet refresh never replaces a read still waiting", () => {
    // a read slower than the refresh interval must still land
    expect(src).toMatch(/if \(quiet && inFlight\.current !== null\) return;\s*const ticket = tickets\.begin\(\);\s*inFlight\.current = ticket;/);
    // the pending mark clears only with the read that is still current
    expect(src).toMatch(/\.finally\(\(\) => \{\s*if \(!tickets\.current\(ticket\)\) return;\s*inFlight\.current = null;/);
    // closing or moving to another subagent clears it too
    expect(src).toMatch(/tickets\.invalidate\(\);\s*inFlight\.current = null;\s*\};/);
  });
});
