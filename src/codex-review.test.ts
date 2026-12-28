import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMsg, Profile, Session } from "./api";
import { setCurrentLanguage } from "./i18n";
import codexRpcRs from "../src-tauri/src/codex_rpc.rs?raw";
import { CODEX_REVIEW, nativeReviewer, parseCodexReview, replySummary, reviewQuestion } from "./lib/diff-review";
import { clearReview, reviewComments, reviewRuns } from "./lib/review";
import { reviewChanges, settleReview, type ReviewDeps } from "./lib/use-diff-review";

// Codex's own reviewer in the diff review: the review Codex renders
// (`review/start` → `exitedReviewMode`, seen on codex-cli 0.155.1 and 0.169.0
// with src-tauri/scripts/fake-responses.py) read back into line findings.

const ROOTS = { workdir: "/work/app", extra: ["/work/lib"] };

/** what codex-rs review_format.rs renders for a list of findings */
const RENDERED = [
  "The change adds a line nobody reads.",
  "",
  "Full review comments:",
  "",
  "- [P1] Second line breaks parsing — /work/app/src/a.ts:2-3",
  "  The new line two is never read.",
  "  Check the loop.",
  "",
  "- [P3] Name the constant — /work/lib/util.ts:10-10",
  "  A magic number.",
  "",
  "- [P2] Outside every folder — /etc/passwd:1-1",
  "  Not ours to place.",
  "",
  "- No location at all",
  "  Still a finding.",
].join("\n");

describe("reading Codex's rendered review", () => {
  it("turns each item into a finding with its priority, file and first line", () => {
    const r = parseCodexReview(RENDERED, ROOTS);
    expect(r.json).toBe(true);
    expect(r.summary).toBe("The change adds a line nobody reads.");
    expect(r.findings.map((f) => [f.severity, f.title, f.path, f.line])).toEqual([
      ["high", "Second line breaks parsing", "src/a.ts", 2],
      ["low", "Name the constant", "/work/lib/util.ts", 10],
      // an absolute path outside the session's folders is no file of its
      ["medium", "Outside every folder", "", 0],
      ["medium", "No location at all", "", 0],
    ]);
    expect(r.findings[0].body).toBe("The new line two is never read.\nCheck the loop.");
  });

  it("reads one comment under the singular heading, and a review with none", () => {
    const one = parseCodexReview("Looks risky.\n\nReview comment:\n\n- [P0] Data loss — /work/app/db.ts:7-9\n  Drops a table.", ROOTS);
    expect(one.findings.map((f) => [f.severity, f.path, f.line])).toEqual([["high", "db.ts", 7]]);
    // no heading: a plain answer, never a claimed clean review (Codex renders
    // a clean review, a reviewer answer outside its format and its own
    // failure alike)
    for (const text of ["The patch looks correct. No issues found.", "Reviewer failed to output a response.", "Line 4 of a.ts drops the error."]) {
      expect(parseCodexReview(text, ROOTS)).toEqual({ json: false, findings: [], dropped: 0, summary: text });
    }
  });

  it("drops repeats and hidden characters", () => {
    const twice = ["x", "", "Full review comments:", "", "- [P2] Same​ — /work/app/a.ts:1-1", "  b", "", "- [P2] Same — /work/app/a.ts:1-1", "  b"].join("\n");
    const r = parseCodexReview(twice, ROOTS);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].title).toBe("Same");
    expect(r.dropped).toBe(1);
  });

  it("leaves the list out of the card's text", () => {
    expect(replySummary(RENDERED, true)).toBe("The change adds a line nobody reads.");
    // a review that found nothing is shown whole
    expect(replySummary("All good.", true)).toBe("All good.");
  });

  it("the question's answer format is what the backend leaves out for Codex's reviewer", () => {
    // main.rs hands a session's own files to `review/start` as custom
    // instructions without the format block (codex_rpc.rs review_instructions)
    const q = reviewQuestion([{ path: "src/a.ts", status: "M", added: 1, removed: 0, ranges: [[2, 2]] }], "tr").split("\n");
    const from = q.findIndex((l) => l.startsWith("Answer with a one-line summary"));
    const to = q.findIndex((l) => l.startsWith("Use a file path from the list"));
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const rust = codexRpcRs;
    expect(rust).toContain('line.starts_with("Answer with a one-line summary")');
    expect(rust).toContain('line.starts_with("Use a file path from the list")');
  });

  it("is what a Codex account reviews with", () => {
    expect(nativeReviewer({ provider: "codex" })).toBe(true);
    // Claude has its own (claude-review.test.ts)
    expect(nativeReviewer({ provider: "grok" })).toBe(false);
  });
});

describe("a Codex review end to end against a fake app", () => {
  const sid = "cr-run";
  afterEach(() => clearReview(sid));
  const session = (messages: ChatMsg[] = []): Session => ({
    id: sid,
    title: "t",
    workdir: "/work/app",
    profile_id: "claude",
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
        turn: { duration_ms: 1, steps: 1, tokens_in: 0, tokens_out: 0, files: [{ path: "src/a.ts", status: "M", added: 2, removed: 1 }] } as never,
      },
      ...messages,
    ],
  });
  const codex = { id: "codex", provider: "codex", label: "Work", account_hint: "w@x.dev", created_at: 0 } as Profile;

  function fakeApp(reply: { text: string; detail?: string }) {
    let saved = session();
    let resolve: (ok: boolean) => void = () => {};
    const deps: ReviewDeps = {
      getSession: vi.fn(async () => saved),
      sessionDiff: vi.fn(async () => "@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n c\n"),
      waitDone: vi.fn(() => ({ promise: new Promise<boolean>((r) => (resolve = r)), cancel: () => {} })),
      startSecond: vi.fn(async () => {
        setTimeout(() => {
          saved = session([{ role: "agent", kind: "second", text: reply.text, detail: reply.detail, ts: 2000 } as ChatMsg]);
          resolve(true);
        }, 0);
      }),
      now: () => 1999,
      lang: () => "en",
    };
    return deps;
  }

  it("asks for Codex's own reviewer and places its findings", async () => {
    setCurrentLanguage("en");
    const deps = fakeApp({ text: RENDERED, detail: CODEX_REVIEW });
    const out = await reviewChanges(deps, session(), codex);
    // the fourth argument asks the backend for `review/start`
    expect((deps.startSecond as ReturnType<typeof vi.fn>).mock.calls[0].slice(3)).toEqual([true, false]);
    expect(out.kind).toBe("findings");
    settleReview(sid, codex, out);
    expect(reviewComments(sid).map((c) => [c.path, c.line, c.finding?.severity])).toEqual([
      ["src/a.ts", 2, "high"],
      // this session has no extra folder: /work/lib is outside it
      ["", 0, "low"],
      ["", 0, "medium"],
      ["", 0, "medium"],
    ]);
    expect(reviewRuns(sid).map((r) => r.count)).toEqual([4]);
  });

  it("reads a fallback answer (an older codex) like any reviewer's", async () => {
    setCurrentLanguage("en");
    const deps = fakeApp({ text: 'One.\n```json\n[{"file": "src/a.ts", "line": 3, "title": "T", "body": "B"}]\n```' });
    const out = await reviewChanges(deps, session(), codex);
    expect(out.kind).toBe("findings");
    settleReview(sid, codex, out);
    expect(reviewComments(sid).map((c) => [c.path, c.line])).toEqual([["src/a.ts", 3]]);
  });
});
