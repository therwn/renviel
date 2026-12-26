import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CHOICE, isGitScope, lastTurn, loadChoice, plainRev, readChoice, saveChoice, scopeReviewPath, SCOPES } from "./lib/review-scope";
import type { Session } from "./api";
import panelsSrc from "./components/SessionPanels.tsx?raw";
import scopeSrc from "./components/ReviewScope.tsx?raw";

const HASH = "a".repeat(40);

describe("review scopes", () => {
  beforeEach(() => {
    const mem = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
  });

  it("revisions are what git_scope.rs plain_rev takes", () => {
    for (const ok of [HASH, "0f".repeat(32), "HEAD", "HEAD~3"]) expect(plainRev(ok)).toBe(true);
    for (const bad of ["main", "HEAD^", "--all", "a..b", "A".repeat(40), "HEAD~12345", ""]) expect(plainRev(bad)).toBe(false);
  });

  it("a stored choice is read back only when it is one of the scopes", () => {
    expect(readChoice({ scope: "commit", rev: HASH })).toEqual({ scope: "commit", rev: HASH });
    expect(readChoice({ scope: "commit", rev: "--output=x" })).toEqual({ scope: "commit", rev: null });
    expect(readChoice({ scope: "staged", rev: HASH })).toEqual({ scope: "staged", rev: null });
    expect(readChoice({ scope: "everything" })).toEqual(DEFAULT_CHOICE);
    expect(readChoice(null)).toEqual(DEFAULT_CHOICE);
    expect(SCOPES.filter(isGitScope)).toEqual(["unstaged", "staged", "commit", "branch"]);
  });

  it("the choice is kept per session; the session scope keeps nothing", () => {
    saveChoice("s1", { scope: "branch", rev: null });
    saveChoice("s2", { scope: "commit", rev: HASH });
    expect(loadChoice("s1")).toEqual({ scope: "branch", rev: null });
    expect(loadChoice("s2")).toEqual({ scope: "commit", rev: HASH });
    expect(loadChoice("s3")).toEqual(DEFAULT_CHOICE);
    saveChoice("s1", DEFAULT_CHOICE);
    expect(JSON.parse(localStorage.getItem("renviel-review-scope")!)).not.toHaveProperty("s1");
  });

  it("only the newest hundred sessions keep a choice", () => {
    for (let i = 0; i < 105; i++) saveChoice(`s${i}`, { scope: "staged", rev: null }, i);
    const kept = Object.keys(JSON.parse(localStorage.getItem("renviel-review-scope")!));
    expect(kept).toHaveLength(100);
    expect(kept).not.toContain("s0");
    expect(kept).toContain("s104");
  });

  it("the last turn is the latest one with a summary", () => {
    const turn = { duration_ms: 1, files: [{ path: "a.ts", status: "M", added: 1, removed: 0 }] };
    const s = {
      messages: [
        { role: "user", kind: "", text: "one", ts: 1 },
        { role: "agent", kind: "", text: "ok", ts: 2, turn },
        { role: "user", kind: "", text: "two", ts: 3 },
      ],
    } as unknown as Session;
    expect(lastTurn(s)?.request).toBe("one");
    expect(lastTurn({ messages: [] } as unknown as Session)).toBeNull();
  });

  it("a review comment names a sub-folder session's file by its whole path", () => {
    expect(scopeReviewPath("/r", "/r/", "a.ts")).toBeUndefined();
    expect(scopeReviewPath("/r", "/r/web", "api/a.ts")).toBe("/r/api/a.ts");
    // git spells a Windows root with slashes
    expect(scopeReviewPath("C:/r", "C:\\r", "a.ts")).toBeUndefined();
    expect(scopeReviewPath("C:/r", "C:\\r\\web", "api/a.ts")).toBe("C:\\r\\api\\a.ts");
  });

  it("the scopes only read: no hunk buttons, no write call", () => {
    expect(scopeSrc).not.toMatch(/hunkActions=\{/);
    expect(scopeSrc).not.toMatch(/api\.git(Stage|Unstage|Discard|ApplyHunk|Commit)\b/);
  });

  it("the session scope keeps the review and findings; the others don't offer them", () => {
    expect(panelsSrc).toContain('const own = choice.scope === "session";');
    expect(panelsSrc).toMatch(/const canReview = own && /);
    for (const part of ["<FindingsCount", "<ReviewRunning", "<FindingsAway"]) {
      const at = panelsSrc.indexOf(part);
      expect(at, part).toBeGreaterThan(0);
      expect(panelsSrc.slice(at - 130, at), part).toMatch(/\{own && /);
    }
    expect(scopeSrc).toContain('findings={choice.scope === "session"}');
  });

  it("the header shows its numbers whole or not at all, whatever stands beside them", () => {
    // no width of its own to appear at: beside "5 findings" they ran under the All diffs button
    const box = panelsSrc.slice(panelsSrc.lastIndexOf("<span", panelsSrc.indexOf("data-changes-summary")), panelsSrc.indexOf("tools={"));
    expect(box).toMatch(/flex h-5 min-w-0 flex-1 [^"]*flex-wrap content-start [^"]*overflow-hidden[^"]*before:h-5 before:w-0/);
    expect(box).not.toMatch(/@\[|truncate/);
    expect(box.indexOf("<Plus")).toBeLessThan(box.indexOf("ws.changes.summary"));
  });
});
