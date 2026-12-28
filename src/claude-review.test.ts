import { describe, expect, it } from "vitest";
import { CLAUDE_REVIEW, nativeReviewer, parseClaudeReview } from "./lib/diff-review";
import useSrc from "./lib/use-diff-review.ts?raw";

// Claude's own reviewer (/code-review) in the diff review
describe("Claude's own review", () => {
  const roots = { workdir: "/w", extra: [] as string[] };
  const json = JSON.stringify({
    level: "medium",
    findings: [
      { file: "src/a.ts", line: 12, summary: "Null deref when x is empty", short_summary: "null deref", failure_scenario: "x=[] → crash", severity: "important", category: "correctness" },
      { file: "/w/src/b.ts", line: 3, summary: "Old bug", short_summary: "old bug", failure_scenario: "rare", severity: "pre_existing", category: "correctness" },
      { file: "src/c.ts", line: 0, summary: "Misleading log", short_summary: "log", failure_scenario: "none", severity: "nit", category: "conventions" },
    ],
  });

  it("reads its findings with their severity", () => {
    const r = parseClaudeReview(json, roots);
    expect(r.json).toBe(true);
    expect(r.findings.map((f) => [f.path, f.line, f.severity])).toEqual([
      ["src/a.ts", 12, "high"],
      ["src/b.ts", 3, "medium"],
      ["src/c.ts", 0, "low"],
    ]);
    expect(r.findings[0].title).toBe("null deref");
    expect(r.findings[0].body).toContain("x=[] → crash");
  });

  it("is a plain answer when it isn't the tool's JSON", () => {
    expect(parseClaudeReview("No problems found.", roots).json).toBe(false);
    // no label = important
    const bare = JSON.stringify({ findings: [{ file: "a.ts", line: 1, summary: "s" }] });
    expect(parseClaudeReview(bare, roots).findings[0]?.severity).toBe("high");
    expect(parseClaudeReview(JSON.stringify({ level: "low", findings: [] }), roots)).toMatchObject({ json: true, findings: [] });
  });

  it("is offered for Claude and Codex accounts", () => {
    expect(nativeReviewer({ provider: "claude" })).toBe(true);
    expect(nativeReviewer({ provider: "codex" })).toBe(true);
    expect(nativeReviewer({ provider: "grok" })).toBe(false);
    expect(CLAUDE_REVIEW).toBe("claude-review");
    expect(useSrc).toContain("CLAUDE_REVIEW ? parseClaudeReview(");
  });
});
