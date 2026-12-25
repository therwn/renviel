import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMsg, Profile, Session } from "./api";
import { setCurrentLanguage } from "./i18n";
import {
  changedRanges,
  findingPath,
  lineOf,
  MAX_FINDINGS,
  parseReviewReply,
  placeFindings,
  replySummary,
  reviewerCandidates,
  reviewQuestion,
  severityOf,
  worstSeverity,
} from "./lib/diff-review";
import {
  addFindings,
  addReviewComment,
  addReviewRun,
  clearBar,
  clearReview,
  forMessage,
  restoreReview,
  reviewComments,
  reviewPrompt,
  reviewRunFor,
  reviewRuns,
  selectFinding,
  takeForMessage,
} from "./lib/review";
import { reviewChanges, settleReview, type ReviewDeps } from "./lib/use-diff-review";

const profile = (id: string, provider: Profile["provider"], extra: Partial<Profile> = {}): Profile => ({
  id,
  provider,
  label: id,
  account_hint: `${id}@x.dev`,
  created_at: 0,
  ...extra,
});

const ROOTS = { workdir: "/work/app", extra: ["/work/lib"] };

describe("who may review", () => {
  const profiles = [
    profile("codex-a", "codex"),
    profile("codex-b", "codex"),
    profile("claude", "claude"),
    profile("kiro", "pi"),
    profile("copilot", "copilot"), // no read-only mode
    profile("qwen", "opencode", { account_hint: "kimi-code-plan-global" }), // personal interactive use only
    profile("plan", "opencode", { account_hint: "zai-coding-plan" }), // a coding plan
    profile("signed-out", "cursor", { account_hint: null }),
  ];
  const session = (messages: Pick<ChatMsg, "role" | "kind">[] = []) => ({ profile_id: "codex-a", messages });

  it("offers another vendor first, the session's vendor last, never itself", () => {
    expect(reviewerCandidates(profiles, session()).map((p) => p.id)).toEqual(["claude", "kiro", "codex-b"]);
  });

  it("leaves the session's vendor out right after a usage limit", () => {
    const limited = [
      { role: "user" as const, kind: "text" },
      { role: "system" as const, kind: "usagelimit" },
    ];
    expect(reviewerCandidates(profiles, session(limited)).map((p) => p.id)).toEqual(["claude", "kiro"]);
    // a later request (sent after the limit) is no longer "right after" it
    expect(reviewerCandidates(profiles, session([...limited, { role: "user", kind: "text" }])).map((p) => p.id)).toContain("codex-b");
  });

  it("counts Cursor and Grok Build as one vendor", () => {
    const two = [profile("grok", "grok"), profile("cursor", "cursor"), profile("claude", "claude")];
    const on = (kinds: string[]) => ({ profile_id: "grok", messages: kinds.map((kind) => ({ role: "system" as const, kind })) });
    expect(reviewerCandidates(two, on([])).map((p) => p.id)).toEqual(["claude", "cursor"]);
    expect(reviewerCandidates(two, on(["usagelimit"])).map((p) => p.id)).toEqual(["claude"]);
  });

  it("lists every usable account when the session's own is gone", () => {
    expect(reviewerCandidates(profiles, { profile_id: "gone", messages: [] }).map((p) => p.id)).toEqual([
      "codex-a",
      "codex-b",
      "claude",
      "kiro",
    ]);
  });
});

describe("what the reviewer is asked", () => {
  it("finds the changed lines of the current file", () => {
    const diff = [
      "diff --git a/x b/x",
      "--- a/x",
      "+++ b/x",
      "@@ -1,6 +1,7 @@",
      " a",
      "-b",
      "+B",
      "+B2",
      " c",
      "-d",
      " e",
      "@@ -20,3 +21,2 @@",
      " t",
      "-u",
      "",
    ].join("\n");
    // B and B2 (2-3), the removal of d sits on e (5), the last hunk ends with a removal after t (21)
    expect(changedRanges(diff)).toEqual([
      [2, 3],
      [5, 5],
      [21, 21],
    ]);
    expect(changedRanges("")).toEqual([]);
  });

  it("names the files, their changed lines and the answer's shape", () => {
    const q = reviewQuestion(
      [
        { path: "src/a.ts", status: "M", added: 3, removed: 1, ranges: [[2, 4], [9, 9]] },
        { path: "src/old.ts", status: "D", added: 0, removed: 7, ranges: [] },
        { path: "/work/lib/b.ts", status: "A", added: 5, removed: 0, ranges: [[1, 5]] },
      ],
      "en"
    );
    expect(q).toContain("- src/a.ts (modified, +3 -1): lines 2-4, 9");
    expect(q).toContain("- src/old.ts (deleted, +0 -7)\n");
    expect(q).toContain("- /work/lib/b.ts (added, +5 -0): lines 1-5");
    expect(q).toContain("```json");
    expect(q).toContain('"severity": "high"');
    expect(q).not.toContain("Turkish");
    expect(reviewQuestion([], "tr")).toContain("Write the summary, the titles and the bodies in Turkish.");
  });

  it("counts the files past the cap instead of naming them", () => {
    const many = Array.from({ length: 45 }, (_, i) => ({ path: `f${i}.ts`, status: "M" as const, added: 1, removed: 0, ranges: [] }));
    const q = reviewQuestion(many, "en");
    expect(q).toContain("- f39.ts");
    expect(q).not.toContain("- f40.ts");
    expect(q).toContain("- and 5 more changed files");
  });
});

describe("reading a reply", () => {
  const fenced = (json: string, before = "One real problem.") => `${before}\n\n\`\`\`json\n${json}\n\`\`\`\n`;

  it("reads a fenced list, keeps the words around it as the summary", () => {
    const r = parseReviewReply(
      fenced('[{"file": "src/a.ts", "line": 12, "severity": "high", "title": "Off by one", "body": "Use <=.", "confidence": 0.9}]'),
      ROOTS
    );
    expect(r).toEqual({
      json: true,
      dropped: 0,
      summary: "One real problem.",
      findings: [{ path: "src/a.ts", line: 12, severity: "high", title: "Off by one", body: "Use <=." }],
    });
  });

  it("reads a bare list, a wrapper object, trailing commas and an empty list", () => {
    const bare = parseReviewReply('Two notes.\n[{"file": "a.ts", "line": "7", "title": "T", "body": "B"},]', ROOTS);
    expect(bare.json).toBe(true);
    expect(bare.summary).toBe("Two notes.");
    expect(bare.findings.map((f) => [f.path, f.line, f.severity])).toEqual([["a.ts", 7, "medium"]]);
    const wrapped = parseReviewReply(fenced('{"findings": [{"path": "b.ts", "line": 3, "title": "x"}]}'), ROOTS);
    expect(wrapped.findings.map((f) => f.path)).toEqual(["b.ts"]);
    const none = parseReviewReply("Nothing wrong.\n\n```json\n[]\n```", ROOTS);
    expect(none).toEqual({ json: true, findings: [], dropped: 0, summary: "Nothing wrong." });
  });

  it("is a plain answer when no list is there", () => {
    for (const text of [
      "Looks fine to me [1].",
      "See [the docs](https://x.dev) for more.",
      "```ts\nconst a = [1, 2];\n```",
      // JSON it quoted is no findings list
      'The manifest says:\n```json\n[{"name": "app", "version": "1.0.0"}]\n```',
      '```json\n{"compilerOptions": {"strict": true}}\n```',
    ]) {
      const r = parseReviewReply(text, ROOTS);
      expect(r.json, text).toBe(false);
      expect(r.findings).toEqual([]);
      expect(r.summary).toBe(text.trim());
    }
  });

  it("skips a block that isn't a list for one that is", () => {
    const text = "```json\n{not json\n```\n\n```\n[{\"file\": \"a.ts\", \"line\": 1, \"title\": \"t\"}]\n```";
    expect(parseReviewReply(text, ROOTS).findings).toHaveLength(1);
    // an unclosed fence runs to the end, like Markdown reads it
    expect(parseReviewReply('Cut off.\n```json\n[{"title": "t", "file": "a.ts"}]', ROOTS).findings).toHaveLength(1);
    // inline code on its own line opens no fence: the list after it is still found
    const inline = parseReviewReply('```x```\n```json\n[{"title": "t", "file": "a.ts", "line": 2}]\n```', ROOTS);
    expect(inline.findings.map((f) => [f.path, f.line])).toEqual([["a.ts", 2]]);
    expect(inline.summary).toBe("```x```");
    // Windows line endings
    expect(parseReviewReply('Sum.\r\n```json\r\n[{"title": "t", "file": "a.ts"}]\r\n```\r\n', ROOTS).findings).toHaveLength(1);
  });

  it("reads severities and lines tolerantly", () => {
    expect(["critical", "Major", "warning", "nit", "info", "", "weird"].map(severityOf)).toEqual([
      "high",
      "high",
      "medium",
      "low",
      "low",
      "medium",
      "medium",
    ]);
    expect([12, "12", "L12", "line 12", "Lines 12-14", "12-14", 12.5, 0, -3, "abc", null, 1e9].map(lineOf)).toEqual([
      12, 12, 12, 12, 12, 12, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it("takes a line from the path, and drops one without a usable file", () => {
    const r = parseReviewReply(
      fenced(
        JSON.stringify([
          { file: "src/a.ts:40:3", title: "suffix" },
          { file: "/etc/passwd", line: 3, title: "outside" },
          { line: 9, title: "no file" },
        ])
      ),
      ROOTS
    );
    expect(r.findings.map((f) => [f.path, f.line])).toEqual([
      ["src/a.ts", 40],
      ["", 0],
      ["", 0],
    ]);
  });

  it("normalises paths to the session's folders and refuses the rest", () => {
    expect(findingPath("/work/app/src/a.ts", ROOTS)).toBe("src/a.ts");
    expect(findingPath("./src//b.ts", ROOTS)).toBe("src/b.ts");
    expect(findingPath("`src/c.ts`", ROOTS)).toBe("src/c.ts");
    expect(findingPath("@src/d.ts", ROOTS)).toBe("src/d.ts");
    expect(findingPath("src\\win\\e.ts", ROOTS)).toBe("src/win/e.ts");
    // an extra folder's file: by its absolute path, as the Changes panel keys it
    expect(findingPath("/work/lib/x.ts", ROOTS)).toBe("/work/lib/x.ts");
    // Windows: case and separators don't matter, the folder keeps its own spelling
    expect(findingPath("c:\\users\\me\\app\\src\\a.ts", { workdir: "C:\\Users\\me\\app" })).toBe("src/a.ts");
    expect(findingPath("C:/Users/me/lib/y.ts", { workdir: "C:\\Users\\me\\app", extra: ["C:\\Users\\me\\lib\\"] })).toBe(
      "C:\\Users\\me\\lib/y.ts"
    );
    for (const bad of ["../secret.txt", "src/../../x", "/work/app/../other/x", "/work/application/x.ts", "~/x", "C:x", "", "  ", "/", "/work/app"]) {
      expect(findingPath(bad, ROOTS), bad).toBeNull();
    }
  });

  it("cleans the reviewer's text: invisible and control characters out, lengths capped", () => {
    const r = parseReviewReply(
      fenced(
        JSON.stringify([
          { file: "src/a\u200b.ts", line: 1, title: "Hid\u202eden\u0007", body: `ok\u{E0041}\u{E0042}${"x".repeat(3000)}` },
        ])
      ),
      ROOTS
    );
    const f = r.findings[0];
    expect(f.path).toBe("src/a.ts");
    expect(f.title).toBe("Hidden");
    expect(f.body.startsWith("okx")).toBe(true);
    expect(f.body.length).toBe(2000);
    expect(f.body.endsWith("…")).toBe(true);
  });

  it("keeps at most MAX_FINDINGS and counts what it left out", () => {
    const list = [
      ...Array.from({ length: MAX_FINDINGS + 3 }, (_, i) => ({ file: "a.ts", line: i + 1, title: `t${i}` })),
      { file: "a.ts", line: 1, title: "t0" }, // a repeat
      "not an object",
      { file: "a.ts", line: 2 }, // no words
    ];
    const r = parseReviewReply(fenced(JSON.stringify(list)), ROOTS);
    expect(r.findings).toHaveLength(MAX_FINDINGS);
    expect(r.dropped).toBe(6);
  });

  it("gives the card the reply without its list", () => {
    expect(replySummary(fenced("[]", "Fine."))).toBe("Fine.");
    expect(replySummary("No list here.")).toBe("No list here.");
  });
});

describe("where a finding shows", () => {
  it("on a changed file's diff, or in the panel's lists", () => {
    const items = [
      { id: 1, path: "src/a.ts", line: 3 },
      { id: 2, path: "README.md", line: 1 },
      { id: 3, path: "", line: 0 },
      { id: 4, path: "src/a.ts", line: 0 },
      { id: 5, path: "/work/lib/x.ts", line: 2 },
    ];
    const placed = placeFindings(items, [{ path: "src/a.ts" }, { path: "x.ts", folder: "/work/lib" }]);
    expect([...placed.byFile.entries()].map(([k, v]) => [k, v.map((x) => x.id)])).toEqual([
      ["src/a.ts", [1]],
      ["/work/lib/x.ts", [5]],
    ]);
    expect(placed.offDiff.map((x) => x.id)).toEqual([2]);
    expect(placed.noLine.map((x) => x.id)).toEqual([3, 4]);
    expect(worstSeverity([{ severity: "low" }, { severity: "medium" }])).toBe("medium");
    expect(worstSeverity([])).toBeNull();
  });
});

describe("findings beside the person's comments", () => {
  const sid = "dr-store";
  const run = { id: "r1", profile: "claude", provider: "claude" as const, reviewer: "Claude · Personal" };
  const finding = (path: string, line: number, title: string) => ({ path, line, severity: "high" as const, title, body: `${title} body` });
  afterEach(() => clearReview(sid));

  it("picks, lists and clears findings without touching the ones nobody picked", () => {
    setCurrentLanguage("en");
    addReviewComment(sid, { path: "src/b.ts", line: 9, side: "new", code: "  return x;", text: "Handle null" });
    addFindings(sid, run, [finding("src/a.ts", 3, "Off by one"), finding("", 0, "No test")]);
    const [mine, f1, f2] = reviewComments(sid);
    expect(forMessage(reviewComments(sid)).map((c) => c.id)).toEqual([mine.id]);
    selectFinding(sid, f1.id, true, "  for (i = 0; i <= n; i++)");
    selectFinding(sid, f2.id, true);
    expect(forMessage(reviewComments(sid)).map((c) => c.id)).toEqual([mine.id, f1.id, f2.id]);
    expect(reviewPrompt(forMessage(reviewComments(sid)))).toBe(
      [
        "Review comments on the changes — address each one:",
        "Items marked as a finding come from another agent's review. Check that each one is right before you fix it.",
        "",
        "1. @src/a.ts line 3",
        "   > for (i = 0; i <= n; i++)",
        "   Finding (high): Off by one",
        "   Off by one body",
        "",
        "2. @src/b.ts line 9",
        "   > return x;",
        "   Handle null",
        "",
        "3. (no file named)",
        "   Finding (high): No test",
        "   No test body",
      ].join("\n")
    );
    // Clear: the comment goes, the findings go back to their diff; Undo restores both
    const gone = clearBar(sid);
    expect(reviewComments(sid).map((c) => [c.id, !!c.finding?.selected])).toEqual([
      [f1.id, false],
      [f2.id, false],
    ]);
    restoreReview(sid, gone);
    expect(forMessage(reviewComments(sid))).toHaveLength(3);
    // Add to message: what was listed leaves, an unpicked finding stays
    selectFinding(sid, f2.id, false);
    expect(takeForMessage(sid).map((c) => c.id)).toEqual([mine.id, f1.id]);
    expect(reviewComments(sid).map((c) => c.id)).toEqual([f2.id]);
  });

  it("replaces an account's earlier findings nobody picked, keeps the rest", () => {
    addFindings(sid, run, [finding("a.ts", 1, "old one"), finding("a.ts", 2, "old two")]);
    addFindings(sid, { ...run, id: "g1", profile: "kiro", provider: "pi", reviewer: "Pi" }, [finding("a.ts", 5, "kiro's")]);
    const picked = reviewComments(sid).find((c) => c.finding?.title === "old two")!;
    selectFinding(sid, picked.id, true);
    addFindings(sid, { ...run, id: "r2" }, [finding("a.ts", 7, "new one")]);
    expect(reviewComments(sid).map((c) => c.finding?.title)).toEqual(["old two", "kiro's", "new one"]);
  });

  it("remembers which second opinion answered a review", () => {
    for (let i = 0; i < 25; i++) {
      addReviewRun(sid, { ...run, id: `run${i}`, reply: 1000 + i, status: "findings", count: i, dropped: 0 });
    }
    expect(reviewRuns(sid)).toHaveLength(20);
    const m = { role: "agent", kind: "second", ts: 1024 };
    expect(reviewRunFor(reviewRuns(sid), m)?.id).toBe("run24");
    expect(reviewRunFor(reviewRuns(sid), { ...m, kind: "text" })).toBeNull();
    expect(reviewRunFor(reviewRuns(sid), { ...m, ts: 1001 })).toBeNull();
    clearReview(sid);
    expect(reviewRuns(sid)).toEqual([]);
  });
});

describe("one review, end to end against a fake app", () => {
  const sid = "dr-run";
  afterEach(() => clearReview(sid));
  const session = (messages: ChatMsg[] = []): Session => ({
    id: sid,
    title: "t",
    workdir: "/work/app",
    profile_id: "codex",
    handoffs: [],
    created_at: 0,
    updated_at: 0,
    messages: [
      { role: "user", kind: "text", text: "do it", ts: 10 },
      {
        role: "agent",
        kind: "text",
        text: "done",
        ts: 20,
        turn: {
          duration_ms: 1,
          steps: 1,
          tokens_in: 0,
          tokens_out: 0,
          files: [
            { path: "src/a.ts", status: "M", added: 2, removed: 1 },
            { path: "src/gone.ts", status: "D", added: 0, removed: 4 },
          ],
        } as never,
      },
      ...messages,
    ],
  });
  const claude = profile("claude", "claude", { label: "Personal" });
  const diff = "@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n c\n";

  function fakeApp(reply: string | null, ok = true) {
    const order: string[] = [];
    let saved = session();
    let resolve: (ok: boolean) => void = () => {};
    const deps: ReviewDeps = {
      getSession: vi.fn(async () => saved),
      sessionDiff: vi.fn(async (_sid: string, path: string) => (path === "src/a.ts" ? diff : "")),
      waitDone: vi.fn((key: string) => {
        order.push(`wait ${key}`);
        return { promise: new Promise<boolean>((r) => (resolve = r)), cancel: () => order.push("cancel") };
      }),
      startSecond: vi.fn(async (_sid: string, profileId: string) => {
        order.push(`start ${profileId}`);
        // the reviewer answers later: stored as a second opinion, then `done`
        setTimeout(() => {
          if (reply != null) saved = session([{ role: "agent", kind: "second", text: reply, ts: 2000 } as ChatMsg]);
          resolve(ok);
        }, 0);
      }),
      now: () => 1999,
      lang: () => "en",
    };
    return { deps, order };
  }

  it("asks with the changed lines, waits for done and stores the findings", async () => {
    setCurrentLanguage("en");
    const { deps, order } = fakeApp('Two.\n```json\n[{"file": "src/a.ts", "line": 2, "severity": "low", "title": "T", "body": "B"}]\n```');
    const out = await reviewChanges(deps, session(), claude);
    // the wait is registered before the second opinion starts
    expect(order).toEqual([`wait ${sid}::second`, "start claude"]);
    const question = (deps.startSecond as ReturnType<typeof vi.fn>).mock.calls[0][2] as string;
    expect(question).toContain("- src/a.ts (modified, +2 -1): lines 2-3");
    expect(question).toContain("- src/gone.ts (deleted, +0 -4)");
    // a deleted file's diff isn't read
    expect((deps.sessionDiff as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1])).toEqual(["src/a.ts"]);
    expect(out).toMatchObject({ kind: "findings", reply: 2000 });
    const said = settleReview(sid, claude, out);
    expect(said).toEqual({ text: "Claude · Personal found 1 problem. It is in the Changes panel.", found: 1 });
    expect(reviewComments(sid).map((c) => [c.path, c.line, c.finding?.severity, c.finding?.reviewer])).toEqual([
      ["src/a.ts", 2, "low", "Claude · Personal"],
    ]);
    expect(reviewRuns(sid).map((r) => [r.reply, r.status, r.count])).toEqual([[2000, "findings", 1]]);
  });

  it("says so when the answer holds no list, and stores nothing on the diff", async () => {
    setCurrentLanguage("en");
    const { deps } = fakeApp("Looks fine.");
    const out = await reviewChanges(deps, session(), claude);
    expect(out.kind).toBe("plain");
    expect(settleReview(sid, claude, out)?.text).toBe("Claude · Personal answered without line findings. The answer is in the chat.");
    expect(reviewComments(sid)).toEqual([]);
    expect(reviewRuns(sid).map((r) => r.status)).toEqual(["plain"]);
  });

  it("takes nothing from a stopped or failed review", async () => {
    const stopped = fakeApp('```json\n[{"file": "src/a.ts", "line": 2, "title": "partial"}]\n```', false);
    expect((await reviewChanges(stopped.deps, session(), claude)).kind).toBe("unfinished");
    const silent = fakeApp(null);
    expect((await reviewChanges(silent.deps, session(), claude)).kind).toBe("unfinished");
    expect(settleReview(sid, claude, { kind: "unfinished" })?.found).toBe(0);
    expect(reviewComments(sid)).toEqual([]);
  });

  it("cancels its wait when the second opinion refuses to start", async () => {
    const { deps, order } = fakeApp(null);
    deps.startSecond = vi.fn(async () => {
      throw new Error("a second opinion is already running");
    });
    await expect(reviewChanges(deps, session(), claude)).rejects.toThrow("already running");
    expect(order).toEqual([`wait ${sid}::second`, "cancel"]);
  });

  it("refuses a session without changes, and ends quietly when it was deleted", async () => {
    setCurrentLanguage("en");
    const { deps } = fakeApp("x");
    await expect(reviewChanges(deps, { ...session(), messages: [] }, claude)).rejects.toThrow("There are no changes to review.");
    deps.getSession = vi.fn(async () => null);
    const out = await reviewChanges(deps, session(), claude);
    expect(out.kind).toBe("gone");
    expect(settleReview(sid, claude, out)).toBeNull();
  });
});
