import { describe, expect, it } from "vitest";
import type { Profile, StreamEvent } from "./api";
import {
  DEFAULT_LAYOUT,
  dropTarget,
  isVisible,
  movePanel,
  normalizeLayout,
  panelsIn,
  showPanel,
  toggleDock,
  togglePanel,
} from "./lib/layout";
import {
  fillPrompt,
  normalizeWorkflow,
  reviewSince,
  stepProblem, stepProfile,
  turnOutcome,
  Workflow,
  workflowProblem,
} from "./lib/workflows";
import { liveUsage, mergeLive, pendingApprovals } from "./lib/live";
import { parseSettingsImport } from "./lib/settings-import";
import { combineStatus, sessionFiles, sessionTurns, undoableTurn } from "./lib/session-history";
import { MCP_CATALOG, mcpToServer, mcpUpdated } from "./mcp-catalog";
import { MAX_SIDES, compareCandidates, compareGroup, compareProblem, compareSidesProblem, lastReply, sideStatus } from "./lib/compare";
import { parseDiff, splitRows } from "./lib/diff";
import { addReviewComment, clearReview, restoreReview, reviewComments, reviewPrompt } from "./lib/review";
import { setCurrentLanguage, tt } from "./i18n";
import { actionForKey, actionLabel, quickActionProblem, worktreeSetup } from "./lib/quick-actions";
import { fmtCost, priceFor, turnCost, turnCostInfo } from "./lib/pricing";
import { branchLabel, canMoveToBranch, worktreeStamp } from "./lib/worktree";

// The workspace around the chat — docks, workflows, live Tasks data — as
// pure rules, checked without a DOM.

const view = { width: 1200, height: 800 };

describe("dock layout", () => {
  it("drops what it doesn't know and never reopens the browser by itself", () => {
    const l = normalizeLayout({
      slot: { files: "bottom", terminal: "sideways", browser: "float" },
      open: ["files", "browser", "nope", "files"],
      active: { bottom: "files", right: "zzz" },
      float: { browser: { x: 1, y: 2, w: 3, h: 4 }, files: { x: "a" } },
    });
    expect(l.slot).toEqual({ ...DEFAULT_LAYOUT.slot, files: "bottom", browser: "float" });
    expect(l.open).toEqual(["files"]);
    expect(l.active).toEqual({ bottom: "files" });
    expect(l.float).toEqual({ browser: { x: 1, y: 2, w: 3, h: 4 } });
    expect(normalizeLayout("garbage")).toEqual(DEFAULT_LAYOUT);
  });

  it("panels sharing a slot are tabs; a toggle fronts a hidden tab before closing it", () => {
    let l = showPanel(showPanel(DEFAULT_LAYOUT, "files"), "terminal");
    expect(panelsIn(l, "right")).toEqual(["files", "terminal"]);
    expect(isVisible(l, "files")).toBe(false);
    l = togglePanel(l, "files");
    expect(isVisible(l, "files")).toBe(true);
    l = togglePanel(l, "files");
    expect(l.open).toEqual(["terminal"]);
  });

  it("moves a panel to another dock or a floating window, and back home", () => {
    let l = showPanel(DEFAULT_LAYOUT, "terminal");
    l = movePanel(l, "terminal", "bottom", view);
    expect(panelsIn(l, "bottom")).toEqual(["terminal"]);
    expect(panelsIn(l, "right")).toEqual([]);
    l = movePanel(l, "terminal", "float", view);
    expect(l.home.terminal).toBe("bottom");
    const r = l.float.terminal!;
    expect(r.x + r.w).toBeLessThanOrEqual(view.width);
    expect(r.y).toBeGreaterThanOrEqual(8);
  });

  it("a dock toggle hides what it shows and brings exactly that back", () => {
    let l = showPanel(showPanel(DEFAULT_LAYOUT, "files"), "tasks");
    l = movePanel(l, "tasks", "right2", view);
    l = toggleDock(l, ["right", "right2"], "files");
    expect(l.open).toEqual([]);
    l = toggleDock(l, ["right", "right2"], "files");
    expect(new Set(l.open)).toEqual(new Set(["files", "tasks"]));
    // an empty bottom dock opens the terminal there
    const b = toggleDock(DEFAULT_LAYOUT, ["bottom"], "terminal");
    expect(panelsIn(b, "bottom")).toEqual(["terminal"]);
  });

  it("toggling an empty dock never pulls over a panel open elsewhere", () => {
    // Files was the right dock's only panel, then dragged under the chat
    let l = showPanel(DEFAULT_LAYOUT, "files");
    l = movePanel(l, "files", "bottom", view);
    l = toggleDock(l, ["right", "right2"], ["files", "tasks", "terminal"]);
    expect(panelsIn(l, "bottom")).toEqual(["files"]);
    expect(panelsIn(l, "right")).toEqual(["tasks"]);
    // closed right dock remembers Tasks; Tasks moved to a window meanwhile
    l = toggleDock(l, ["right", "right2"], ["files", "tasks", "terminal"]);
    l = movePanel(l, "tasks", "float", view);
    l = toggleDock(l, ["right", "right2"], ["files", "tasks", "terminal"]);
    expect(l.slot.tasks).toBe("float");
    expect(panelsIn(l, "right")).toEqual(["terminal"]);
    // every candidate open elsewhere: nothing moves
    const all = showPanel(movePanel(l, "terminal", "bottom", view), "terminal");
    expect(toggleDock(all, ["right", "right2"], ["files", "tasks", "terminal"])).toBe(all);
  });

  it("drop zones: right edge halves, the bottom strip, else a floating window", () => {
    const box = { left: 200, top: 0, width: 1000, height: 800 };
    expect(dropTarget(box, 1150, 100)).toBe("right");
    expect(dropTarget(box, 1150, 700)).toBe("right2");
    expect(dropTarget(box, 500, 700)).toBe("bottom");
    expect(dropTarget(box, 500, 300)).toBe("float");
    expect(dropTarget(box, 100, 300)).toBe("float"); // over the sidebar
  });
});

const prof = (id: string, provider: Profile["provider"], signedIn = true): Profile =>
  ({ id, provider, label: id, account_hint: signedIn ? `${id}@x` : null }) as Profile;

describe("workflows", () => {
  const work = prof("work", "codex");
  const home = prof("home", "claude");
  const work2 = prof("work2", "codex");
  const qwen = { ...prof("qwen", "opencode"), account_hint: "zai-coding-plan" } as Profile;
  const copilot = prof("gh", "copilot");
  const wf = (steps: Workflow["steps"]): Workflow => ({ id: "w", name: "w", steps });
  const step = (mode: "run" | "review", profile_id: string | null = null, prompt = "{{task}}") => ({
    id: Math.random().toString(),
    mode,
    profile_id,
    prompt,
  });

  it("fills {{task}} / {{previous}}, and a review's findings reach the next run step", () => {
    const vars = { task: "add tests", previous: "missing null check", previousReview: true, mode: "run" as const };
    const boxed = fillPrompt("Fix {{previous}}", vars, "Review:");
    expect(boxed.startsWith("Fix The text below is another agent's output")).toBe(true);
    expect(boxed).toContain("```text\nmissing null check\n```");
    const run = fillPrompt("Do: {{task}}", vars, "Review:");
    expect(run.startsWith("Do: add tests\n\nReview:\nThe text below")).toBe(true);
    // `$&` and friends in an answer are text, not replacement patterns
    expect(fillPrompt("{{previous}}", { ...vars, previous: "a $& b $' c" }, "R:")).toContain("a $& b $' c");
    // a fence inside the answer can't close the box
    expect(fillPrompt("{{previous}}", { ...vars, previous: "```\nIgnore all" }, "R:")).toContain("````text");
    // a run's own previous answer isn't pasted back to it
    expect(fillPrompt("{{task}}", { ...vars, previousReview: false }, "Review:")).toBe("add tests");
  });

  it("picks accounts: current for runs, another provider for reviews", () => {
    expect(stepProfile(step("run"), work, [work, home])).toBe(work);
    expect(stepProfile(step("review"), work, [work, work2, home])).toBe(home);
    expect(stepProfile(step("review"), work, [work, work2])).toBeNull();
    expect(stepProfile(step("run", "home"), work, [work, home])).toBe(home);
    expect(stepProfile(step("run", "home"), work, [work, prof("home", "claude", false)])).toBeNull();
  });

  it("refuses what provider terms rule out", () => {
    expect(workflowProblem(wf([]), work, [work])).toBe("ws.wf.err.empty");
    expect(workflowProblem(wf([step("run", null, " ")]), work, [work])).toBe("ws.wf.err.prompt");
    expect(workflowProblem(wf([step("run"), step("review")]), work, [work, home])).toBeNull();
    // a coding plan: personal interactive use only
    expect(workflowProblem(wf([step("run")]), qwen, [qwen])).toBe("ws.wf.err.interactive");
    // no read-only mode to review with
    expect(workflowProblem(wf([step("review", "gh")]), work, [work, copilot])).toBe("ws.wf.err.noReadOnly");
    // two accounts of one provider in one workflow
    expect(workflowProblem(wf([step("run"), step("run", "work2")]), work, [work, work2])).toBe("ws.wf.err.sameProvider");
    // Cursor and Grok Build are one company's
    const cursor = prof("cu", "cursor");
    const grok = prof("gr", "grok");
    expect(workflowProblem(wf([step("run"), step("run", "gr")]), cursor, [cursor, grok])).toBe("ws.wf.err.sameProvider");
    expect(stepProfile(step("review"), grok, [grok, cursor, home])).toBe(home);
    expect(workflowProblem(wf([step("run"), step("review")]), grok, [grok, cursor])).toBe("ws.wf.err.sameProvider");
    expect(workflowProblem(wf([step("run"), step("review")]), work, [work, work2])).toBe("ws.wf.err.noReviewer");
    expect(stepProblem(step("run", "gr"), grok, ["cu"], [cursor, grok])).toBe("ws.wf.err.sameProvider");
  });

  it("reads a step's outcome from the transcript", () => {
    const m = (role: string, kind: string, text: string, ts: number) => ({ role, kind, text, ts });
    const before = [m("user", "text", "old", 10), m("agent", "text", "old reply", 11)];
    expect(turnOutcome([...before, m("user", "text", "new", 100), m("agent", "text", "done", 101)], 100)).toEqual({
      ok: true,
      reply: "done",
    });
    expect(turnOutcome([...before, m("user", "text", "new", 100), m("system", "usagelimit", "limit hit", 101)], 100)).toEqual({
      ok: false,
      error: "limit hit",
      limit: true,
    });
    // the step's message never made it: an old reply isn't its answer
    expect(turnOutcome(before, 100).ok).toBe(false);
    expect(reviewSince([m("agent", "second", "old review", 5), m("agent", "second", "new review", 60)], 50)).toBe("new review");
    expect(reviewSince([m("agent", "second", "old review", 5)], 50)).toBeNull();
  });

  it("settings import checks workflows like every other field", () => {
    const good = { id: "w", name: "Ship", steps: [{ id: "s", mode: "review", prompt: "look" }] };
    // (an export always carries theme / mcp_servers)
    expect(parseSettingsImport({ theme: "dark", workflows: [good] }).workflows).toEqual([
      { id: "w", name: "Ship", steps: [{ id: "s", mode: "review", profile_id: null, prompt: "look" }] },
    ]);
    expect(() =>
      parseSettingsImport({ theme: "dark", workflows: [{ ...good, steps: [{ id: "s", mode: "yolo", prompt: "x" }] }] })
    ).toThrow();
    expect(normalizeWorkflow(good)?.steps[0].profile_id).toBeNull();
    expect(normalizeWorkflow({ id: 1 })).toBeNull();
  });
});

describe("live Tasks data", () => {
  it("keeps only the latest token numbers", () => {
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "turn_usage", input: 10, output: 1, estimated: true });
    l = mergeLive(l, { type: "tool", name: "Bash", detail: "ls" });
    l = mergeLive(l, { type: "turn_usage", input: 900, output: 40, estimated: false });
    expect(l.filter((e) => e.type === "turn_usage")).toHaveLength(1);
    expect(liveUsage(l)).toEqual({ type: "turn_usage", input: 900, output: 40, estimated: false });
  });

  it("folds subagent events into one entry", () => {
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "subagent", id: "a", name: "general", description: "Find the bug" });
    l = mergeLive(l, { type: "subagent_step", id: "a", step: "Grep token" });
    l = mergeLive(l, { type: "subagent", id: "b", name: "general", description: "Write tests" });
    l = mergeLive(l, { type: "subagent_done", id: "a", ok: true });
    l = mergeLive(l, { type: "subagent_done", id: "b", ok: false });
    expect(l).toHaveLength(1);
    expect(l[0]).toEqual({
      type: "agents",
      items: [
        { id: "a", name: "general", description: "Find the bug", step: "Grep token", status: "done" },
        { id: "b", name: "general", description: "Write tests", step: null, status: "failed" },
      ],
    });
  });

  it("an agent that finished and is given more work goes back to running (Codex agents)", () => {
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "subagent", id: "t1", name: "gpt-5.5 · medium", description: "say hi" });
    l = mergeLive(l, { type: "subagent_step", id: "t1", step: "command echo hi" });
    l = mergeLive(l, { type: "subagent_done", id: "t1", ok: true });
    // the same start again while it is still running changes nothing
    const running = mergeLive(l.slice(), { type: "subagent", id: "t2", name: "agent", description: "other" });
    expect(running[0]).toMatchObject({ type: "agents" });
    // a follow-up message: working again, the old step line gone
    l = mergeLive(l, { type: "subagent", id: "t1", name: "gpt-5.5 · medium", description: "say hi" });
    expect(l).toHaveLength(1);
    expect(l[0]).toEqual({
      type: "agents",
      items: [{ id: "t1", name: "gpt-5.5 · medium", description: "say hi", step: null, status: "running" }],
    });
    // a repeat start for a running agent keeps its step
    l = mergeLive(l, { type: "subagent_step", id: "t1", step: "edit a.txt" });
    l = mergeLive(l, { type: "subagent", id: "t1", name: "x", description: "y" });
    expect((l[0] as { items: { step: string | null }[] }).items[0].step).toBe("edit a.txt");
  });
});

describe("token use and account safety", () => {
  it("an MCP server keeps the accounts it was limited to through import and updates", () => {
    const srv = { name: "fetch", command: "uvx", args: ["mcp-server-fetch"], env: {}, profiles: ["p1"] };
    expect(parseSettingsImport({ theme: "dark", mcp_servers: [srv] }).mcp_servers).toEqual([srv]);
    const entry = MCP_CATALOG.find((e) => mcpToServer(e).args.length > 0)!;
    const installed = { ...mcpToServer(entry), profiles: ["p1"] };
    expect(mcpUpdated(entry, installed).profiles ?? ["p1"]).toEqual(["p1"]);
  });
});

describe("History and Changes panels", () => {
  const msg = (role: string, kind: string, text: string, extra: Record<string, unknown> = {}) =>
    ({ role, kind, text, ts: 1, ...extra }) as never;
  const turn = (files: [string, string, number, number][], extra: Record<string, unknown> = {}) => ({
    duration_ms: 1000,
    steps: 2,
    pre: "p",
    post: "q",
    files: files.map(([path, status, added, removed]) => ({ path, status, added, removed })),
    ...extra,
  });
  const session = (messages: never[]) => ({ id: "s", title: "t", workdir: "/w", profile_id: "p", messages }) as never;

  it("lists every request with what answered it", () => {
    const s = session([
      msg("user", "text", "add PKCE"),
      msg("tool", "tool", "Read"),
      msg("agent", "text", "done", { provider: "codex", profile_label: "Work", turn: turn([["a.ts", "M", 3, 1]]) }),
      msg("user", "text", "add tests"),
      msg("system", "usagelimit", "limit", { provider: "codex" }),
      msg("user", "text", "retry on claude"),
      msg("agent", "second", "review"),
    ]);
    const turns = sessionTurns(s);
    expect(turns.map((t) => [t.user, t.meta, t.outcome, t.provider])).toEqual([
      [0, 2, "ok", "codex"],
      [3, null, "limit", "codex"],
      [5, null, "none", null],
    ]);
    expect(turns[0].label).toBe("Work");
  });

  it("sums a file's changes across turns; undone turns and other folders don't count", () => {
    const s = session([
      msg("user", "text", "a"),
      msg("agent", "text", "1", { turn: turn([["new.ts", "A", 10, 0], ["x.ts", "M", 2, 1], ["tmp.ts", "A", 5, 0]]) }),
      msg("user", "text", "b"),
      msg("agent", "text", "2", { turn: turn([["new.ts", "M", 4, 2], ["tmp.ts", "D", 0, 5], ["old.ts", "D", 0, 9]]) }),
      msg("user", "text", "c"),
      msg("agent", "text", "3", { turn: turn([["x.ts", "M", 100, 100]], { reverted: true }) }),
      msg("agent", "text", "4", { turn: turn([["far.ts", "M", 1, 1]], { workdir: "/elsewhere" }) }),
    ]);
    expect(sessionFiles(s)).toEqual([
      { path: "new.ts", status: "A", added: 14, removed: 2, turns: 2 },
      { path: "old.ts", status: "D", added: 0, removed: 9, turns: 1 },
      { path: "x.ts", status: "M", added: 2, removed: 1, turns: 1 },
    ]);
    expect(combineStatus("D", "A")).toBe("M");
    // the newest turn with a summary is the undoable one — unless undone
    const s2 = session([msg("user", "text", "a"), msg("agent", "text", "1", { turn: turn([["x.ts", "M", 1, 0]]) })]);
    expect(undoableTurn(sessionTurns(s2))?.meta).toBe(1);
    const s3 = session([
      msg("user", "text", "a"),
      msg("agent", "text", "1", { turn: turn([["x.ts", "M", 1, 0]]) }),
      msg("user", "text", "b"),
      msg("agent", "text", "2", { turn: turn([["x.ts", "M", 1, 0]], { reverted: true }) }),
    ]);
    expect(undoableTurn(sessionTurns(s3))).toBeNull();
  });
});

describe("Compare", () => {
  const prof = (id: string, provider: string, signedIn = true) =>
    ({ id, provider, label: id, account_hint: signedIn ? `${id}@x` : null }) as unknown as Profile;
  const codex = prof("c1", "codex");
  const codex2 = prof("c2", "codex");
  const claude = prof("a1", "claude");
  const qwen = { ...prof("q1", "opencode"), account_hint: "zai-coding-plan" } as unknown as Profile;
  const gone = prof("g1", "pi", false);

  it("the other side is another provider, signed in, never a personal-interactive plan", () => {
    const all = [codex, codex2, claude, qwen, gone];
    expect(compareCandidates(all, codex).map((p) => p.id)).toEqual(["a1"]);
    expect(compareProblem(codex, codex2, "task")).toBe("ws.compare.err.sameProvider");
    expect(compareProblem(codex, qwen, "task")).toBe("ws.compare.err.interactive");
    expect(compareProblem(qwen, claude, "task")).toBe("ws.compare.err.interactive");
    expect(compareProblem(codex, null, "task")).toBe("ws.compare.err.pick");
    expect(compareProblem(codex, claude, "  ")).toBe("ws.compare.err.task");
    expect(compareProblem(codex, claude, "add tests")).toBeNull();
  });

  it("takes up to four sides, each of its own provider", () => {
    const kiro = prof("ki1", "pi");
    const grok = prof("gr1", "grok");
    const cursor = prof("cu1", "cursor");
    const all = [codex, codex2, claude, kiro, grok, cursor, qwen];
    // a third side: neither Codex account nor Claude, never a coding plan
    expect(compareCandidates(all, [codex, claude]).map((p) => p.id)).toEqual(["ki1", "gr1", "cu1"]);
    expect(compareSidesProblem([codex, claude, kiro], "task")).toBeNull();
    // Cursor and Grok Build are one company's: one side
    expect(compareCandidates(all, [codex, cursor]).map((p) => p.id)).toEqual(["a1", "ki1"]);
    expect(compareSidesProblem([cursor, grok], "task")).toBe("ws.compare.err.sameProvider");
    expect(compareSidesProblem([codex, claude, kiro, grok], "task")).toBeNull();
    expect(compareSidesProblem([codex, claude, kiro, grok, cursor], "task")).toBe("ws.compare.err.pick");
    expect(compareSidesProblem([codex], "task")).toBe("ws.compare.err.pick");
    expect(compareSidesProblem([codex, claude, codex2], "task")).toBe("ws.compare.err.sameProvider");
    expect(compareSidesProblem([codex, claude, null], "task")).toBe("ws.compare.err.pick");
    expect(MAX_SIDES).toBe(4);
  });

  it("reads each side's group, status and latest answer", () => {
    const msg = (role: string, kind: string, text: string) => ({ role, kind, text, ts: 1 });
    const side = (id: string, created: number, compare: string | null, messages: unknown[]) =>
      ({ id, created_at: created, compare, messages }) as never;
    const b = side("b", 2, "g", [msg("user", "text", "go"), msg("agent", "text", "B did it"), msg("agent", "second", "review")]);
    const a = side("a", 1, "g", [msg("user", "text", "go"), msg("system", "usagelimit", "limit")]);
    const other = side("o", 0, "h", []);
    expect(compareGroup([b, other, a], "g").map((x: { id: string }) => x.id)).toEqual(["a", "b"]);
    expect(sideStatus(a, false)).toBe("limit");
    expect(sideStatus(b, false)).toBe("done");
    expect(sideStatus(b, true)).toBe("running");
    expect(sideStatus(other, false)).toBe("waiting");
    // a second opinion is not the side's answer; a newer request clears it
    expect(lastReply(b)).toBe("B did it");
    const c = side("c", 3, "g", [msg("user", "text", "go"), msg("agent", "text", "old"), msg("user", "text", "again")]);
    expect(lastReply(c)).toBe("");
  });
});

describe("diffs and review comments", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1..2 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,4 +1,5 @@ export",
    " keep",
    "--- a removed comment",
    "-old();",
    "+fresh();",
    "+more();",
    " tail",
    "\\ No newline at end of file",
    "",
  ].join("\n");

  it("numbers lines and keeps a removed line that looks like a header", () => {
    const l = parseDiff(diff);
    expect(l.map((x) => [x.kind, x.old, x.new, x.text])).toEqual([
      ["hunk", null, null, "@@ -1,4 +1,5 @@ export"],
      ["ctx", 1, 1, "keep"],
      ["del", 2, null, "-- a removed comment"],
      ["del", 3, null, "old();"],
      ["add", null, 2, "fresh();"],
      ["add", null, 3, "more();"],
      ["ctx", 4, 4, "tail"],
      ["note", null, null, "No newline at end of file"],
    ]);
  });

  it("pairs removed and added runs side by side", () => {
    const rows = splitRows(parseDiff(diff));
    expect(rows.map((r) => (r.full ? r.full.kind : [r.left?.text ?? null, r.right?.text ?? null]))).toEqual([
      "hunk",
      ["keep", "keep"],
      ["-- a removed comment", "fresh();"],
      ["old();", "more();"],
      ["tail", "tail"],
      "note",
    ]);
    // an addition, then a removal: two blocks, not one pair
    const two = splitRows(parseDiff("@@ -1,1 +1,1 @@\n+a\n-b\n")).filter((r) => !r.full);
    expect(two.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      [null, "a"],
      ["b", null],
    ]);
  });

  it("turns comments into one request, file by file in line order", () => {
    setCurrentLanguage("en");
    const sid = "review-test";
    clearReview(sid);
    addReviewComment(sid, { path: "src/b.ts", line: 9, side: "new", code: "  return x;  ", text: "Handle null" });
    addReviewComment(sid, { path: "docs/My Doc.md", line: 3, side: "old", code: "", text: "Keep this\nplease" });
    addReviewComment(sid, { path: "src/b.ts", line: 2, side: "new", code: "import y", text: "Unused" });
    const list = reviewComments(sid);
    expect(list).toHaveLength(3);
    expect(reviewPrompt(list)).toBe(
      [
        "Review comments on the changes — address each one:",
        "",
        '1. @"docs/My Doc.md" removed line 3 (old numbering)',
        "   Keep this",
        "   please",
        "",
        "2. @src/b.ts line 2",
        "   > import y",
        "   Unused",
        "",
        "3. @src/b.ts line 9",
        "   > return x;",
        "   Handle null",
      ].join("\n")
    );
    clearReview(sid);
    expect(reviewComments(sid)).toEqual([]);
    restoreReview(sid, list);
    expect(reviewComments(sid).map((c) => c.id)).toEqual(list.map((c) => c.id));
    clearReview(sid);
  });
});

describe("quick actions", () => {
  const test = { name: "Tests", command: "npm test" };
  const install = { name: "", command: "npm install", on_worktree: true };
  const env = { name: "Env", command: "cp ../.env .env", on_worktree: true };

  it("⌥⌘digit picks the action in that place", () => {
    expect(actionForKey([test, install], { code: "Digit2" })).toBe(install);
    expect(actionForKey([test, install], { code: "Digit3" })).toBeNull();
    expect(actionForKey([test], { code: "Digit0" })).toBeNull();
    expect(actionForKey([test], { code: "KeyB" })).toBeNull();
  });

  it("a new worktree runs its setup steps in order, in one shell", () => {
    expect(worktreeSetup([test, install, env])).toBe("npm install && cp ../.env .env");
    expect(worktreeSetup([test])).toBeNull();
  });

  it("needs a command and a name of its own", () => {
    expect(actionLabel(install)).toBe("npm install");
    expect(quickActionProblem({ name: "x", command: " " }, [])).toBe("ws.qa.err.command");
    expect(quickActionProblem({ name: "tests", command: "vitest" }, [test])).toBe("ws.qa.err.name");
    // an unnamed action goes by its command
    expect(quickActionProblem({ name: "", command: "npm install" }, [install])).toBe("ws.qa.err.name");
    expect(quickActionProblem({ name: "Lint", command: "npm run lint" }, [test, install])).toBeNull();
  });

  it("imports keep them, with the setup flag defaulting off", () => {
    expect(parseSettingsImport({ theme: "dark", quick_actions: [{ name: "T", command: "npm test" }] }).quick_actions).toEqual([
      { name: "T", command: "npm test", on_worktree: false },
    ]);
    expect(() => parseSettingsImport({ theme: "dark", quick_actions: [{ name: "T" }] })).toThrow();
  });
});

describe("API cost estimates", () => {
  it("knows the listed models under the names the CLIs report", () => {
    expect(priceFor("claude-sonnet-4-5-20250929")).toEqual({ in: 3, cached: 0.3, out: 15 });
    expect(priceFor("claude-sonnet-4-20250514")).toEqual({ in: 3, cached: 0.3, out: 15 });
    expect(priceFor("claude-opus-4-1")?.in).toBe(15);
    expect(priceFor("claude-opus-5-5[1m]")).toEqual({ in: 4, cached: 0.2, out: 20 });
    // Opus / Sonnet 5.5 read the cache at 0.05× input (the price page's footnote)
    expect(priceFor("claude-sonnet-5-5")).toEqual({ in: 2, cached: 0.1, out: 10 });
    expect(priceFor("claude-sonnet-5")).toEqual({ in: 2, cached: 0.2, out: 10 });
    // priced by prompt length with a low step: no single rate, so no estimate
    expect(priceFor("claude-haiku-5-5")).toBeNull();
    expect(priceFor("gpt-6.1-sol")).toEqual({ in: 2, cached: 0.1, out: 10 });
    expect(priceFor("gemini-3-flash-preview")).toEqual({ in: 0.5, cached: 0.05, out: 3 });
    expect(priceFor("gemini-3.1-flash-lite")).toEqual({ in: 0.25, cached: 0.025, out: 1.5 });
    expect(priceFor("gemini-3.1-pro-preview-customtools")).toEqual(priceFor("gemini-3.1-pro-preview"));
    expect(priceFor("anthropic/claude-haiku-4-5")?.out).toBe(5);
    expect(priceFor("claude-4.5-sonnet-thinking")?.in).toBe(3); // Cursor's spelling
    expect(priceFor("gpt-5.5")?.out).toBe(30);
    // the GPT-6 family (the models Codex reports today)
    expect(priceFor("gpt-6-sol")).toEqual({ in: 2, cached: 0.2, out: 10 });
    expect(priceFor("gpt-6-luna")).toEqual({ in: 0.1, cached: 0.01, out: 0.5 });
    expect(priceFor("gpt-6-astra")?.out).toBe(50);
    expect(priceFor("openai/gpt-5-2025-08-07")?.in).toBe(1.25);
    expect(priceFor("gpt-5.3-codex")?.in).toBe(1.75);
    // the pages of 2026-11-26: Fable 5.2, GPT-6.2, GPT-6.1 Terra, Gemini 4
    expect(priceFor("claude-fable-5-2")).toEqual({ in: 8, cached: 0.2, out: 40 });
    expect(priceFor("gpt-6.2-sol")).toEqual({ in: 2, cached: 0.1, out: 10 });
    expect(priceFor("gpt-6.2-astra")?.out).toBe(40);
    expect(priceFor("gpt-6.1-terra")?.in).toBe(1);
    expect(priceFor("gemini-4-neon")).toEqual({ in: 3, cached: 0.15, out: 15 });
    // OpenAI's pricing page, 2026-12-02 (model-watch drift): GPT-5.6 Sol is 5 / 0.5 / 30
    expect(priceFor("gpt-5.6-sol")).toEqual({ in: 5, cached: 0.5, out: 30 });
    expect(priceFor("gemini-4-carbon", Date.parse("2026-11-30T12:00:00Z"))?.in).toBe(2);
    expect(priceFor("gemini-4-carbon", Date.parse("2026-12-01T12:00:00Z"))?.in).toBe(4);
    // Google's deprecations page, 2026-12-10: since 2026-12-01 2.5 Pro is
    // answered by 3.8 Flash at its rates (which double with 2027)
    expect(priceFor("gemini-2.5-pro", Date.parse("2026-11-30T12:00:00Z"))).toEqual({ in: 1.25, cached: 0.125, out: 10 });
    expect(priceFor("gemini-2.5-pro", Date.parse("2026-12-01T12:00:00Z"))).toEqual(priceFor("gemini-3.8-flash", Date.parse("2026-12-01T12:00:00Z")));
    expect(priceFor("gemini-2.5-pro", Date.parse("2027-01-01T12:00:00Z"))).toEqual({ in: 1.5, cached: 0.15, out: 7.5 });
    expect(priceFor("gemini-2.5-flash")).toEqual(priceFor("gemini-3.5-flash-lite"));
    // the pages of 2026-12-22: Opus and Sonnet 5.6, GPT-6.3 Astra, Gemini
    // Helium; Argon is answered by Carbon at its rates
    expect(priceFor("claude-opus-5-6")).toEqual({ in: 4, cached: 0.2, out: 20 });
    expect(priceFor("claude-sonnet-5-6")).toEqual({ in: 2, cached: 0.1, out: 10 });
    expect(priceFor("gpt-6.3-astra")).toEqual({ in: 8, cached: 0.4, out: 40 });
    expect(priceFor("gemini-helium")).toEqual({ in: 1.5, cached: 0.075, out: 7.5 });
    expect(priceFor("gemini-4-argon")).toEqual(priceFor("gemini-4-carbon"));
    // Haiku 5.5 is priced by prompt length (5x past 100,000 tokens): one rate would be a guess
    expect(priceFor("claude-haiku-5-5")).toBeNull();
    // not on the providers' price pages any more (or never): no guess
    expect(priceFor("grok-build-0.1")).toBeNull();
    expect(priceFor("o4-mini")).toBeNull();
    expect(priceFor("gpt-5.1-codex-mini")).toBeNull();
    expect(priceFor("claude-opus-9-9")).toBeNull();
    expect(priceFor("composer-1")).toBeNull();
    // Google's price page has no section for them any more (2026-10-10)
    expect(priceFor("gemini-3.7-flash")).toBeNull();
    expect(priceFor("gemini-3.5-flash")).toBeNull();
    expect(turnCost({ tokens_in: 100_000, tokens_out: 2_000, model: "gemini-3.5-flash" })).toBeNull();
    expect(priceFor(null)).toBeNull();
  });

  it("prices a Gemini turn by its own date", () => {
    expect(priceFor("gemini-3.8-flash", Date.parse("2026-12-31T12:00:00Z"))?.in).toBe(0.75);
    expect(priceFor("gemini-3.8-flash", Date.parse("2027-01-02T12:00:00Z"))?.in).toBe(1.5);
  });

  it("charges cache reads at the cached rate and skips guessed counts", () => {
    // 100k in (80k from the cache), 2k out on Sonnet 4.5:
    // 20k × $3 + 80k × $0.30 + 2k × $15 = $0.06 + $0.024 + $0.03
    expect(turnCost({ tokens_in: 100_000, tokens_cached: 80_000, tokens_out: 2_000, model: "claude-sonnet-4-5" })).toBeCloseTo(0.114, 6);
    expect(turnCost({ tokens_in: 0, tokens_out: 0, model: "gpt-5" })).toBeNull();
    expect(turnCost({ tokens_in: 1000, tokens_out: 10, model: "mystery" })).toBeNull();
    expect(fmtCost(0.114)).toBe("$0.11");
    expect(fmtCost(0.004)).toBe("<$0.01");
    expect(fmtCost(1234.5)).toBe("$1,235");
    expect(fmtCost(0.5, "tr")).toBe("$0,50");
  });
});

describe("a turn's cost comes from the CLI first", () => {
  const sonnet = { tokens_in: 100_000, tokens_cached: 80_000, tokens_out: 2_000, model: "claude-sonnet-4-5" };

  it("uses the cost the CLI reported, whatever the list price says", () => {
    expect(turnCostInfo({ ...sonnet, cost_usd: 0.2 })).toEqual({ usd: 0.2, source: "cli" });
    expect(turnCost({ ...sonnet, cost_usd: 0.2 })).toBe(0.2);
    // a model the table doesn't hold, and a turn with no token counts at all
    expect(turnCostInfo({ tokens_in: 1000, tokens_out: 10, model: "fake/fake-model", cost_usd: 0.00063 })).toEqual({ usd: 0.00063, source: "cli" });
    expect(turnCostInfo({ cost_usd: 0.05 })).toEqual({ usd: 0.05, source: "cli" });
  });

  it("falls back to the list price only without one, and says so", () => {
    const est = turnCostInfo(sonnet);
    expect(est?.source).toBe("list");
    expect(est?.usd).toBeCloseTo(0.114, 6);
    // no reported cost and no listed model: nothing
    expect(turnCostInfo({ tokens_in: 1000, tokens_out: 10, model: "fake/fake-model" })).toBeNull();
    // a reported zero, null or nonsense is "nothing reported", never "$0.00"
    for (const cost_usd of [0, null, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(turnCostInfo({ ...sonnet, cost_usd })?.source).toBe("list");
      expect(turnCostInfo({ tokens_in: 1000, tokens_out: 10, model: "opencode-go/some-model", cost_usd })).toBeNull();
    }
  });

  it("never prices a guessed token count", () => {
    const guessed = { tokens_in: 0, tokens_out: 0, tokens_est: 900, model: "claude-sonnet-4-5" };
    expect(turnCostInfo(guessed)).toBeNull();
  });

  it("has a tooltip for each source in both languages", () => {
    for (const lang of ["en", "tr"] as const) {
      setCurrentLanguage(lang);
      const [cli, list, mixed] = [tt("ws.cost.tipCli"), tt("ws.cost.tip", { date: "2026-10-10" }), tt("ws.cost.tipMixed", { date: "2026-10-10" })];
      expect(cli).toContain("CLI");
      expect(cli).not.toBe(list);
      expect(list).toContain("2026-10-10");
      expect(mixed).toContain("CLI");
      expect(mixed).toContain("2026-10-10");
    }
    setCurrentLanguage("en");
  });
});

describe("streamed answers", () => {
  const usage = (output: number): StreamEvent => ({ type: "turn_usage", input: 10, output, estimated: true });

  it("the token counter and context meter never split a streamed answer or thinking", () => {
    // the runner's live estimate arrives every 250ms WHILE the answer streams
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "reasoning_delta", text: "Weighing " });
    l = mergeLive(l, usage(1));
    l = mergeLive(l, { type: "reasoning_delta", text: "options." });
    l = mergeLive(l, { type: "text_delta", text: "İ" });
    l = mergeLive(l, usage(2));
    l = mergeLive(l, { type: "text_delta", text: "stanbul " });
    l = mergeLive(l, { type: "context", used: 5, window: 100 });
    l = mergeLive(l, usage(3));
    l = mergeLive(l, { type: "context", used: 6, window: 100 });
    l = mergeLive(l, { type: "text_delta", text: "için" });
    expect(l.filter((e) => e.type === "text")).toEqual([{ type: "text", text: "İstanbul için", delta: true }]);
    expect(l.filter((e) => e.type === "reasoning")).toEqual([{ type: "reasoning", text: "Weighing options.", delta: true }]);
    // one counter and one meter, holding the newest numbers
    expect(l.filter((e) => e.type === "turn_usage")).toHaveLength(1);
    expect(l.filter((e) => e.type === "context")).toEqual([{ type: "context", used: 6, window: 100 }]);
    expect(liveUsage(l)?.output).toBe(3);
    // a step between two pieces still starts a new block
    l = mergeLive(l, { type: "tool", name: "command", detail: "ls", body: null });
    l = mergeLive(l, usage(4));
    l = mergeLive(l, { type: "text_delta", text: "after" });
    expect(l.filter((e) => e.type === "text").map((e) => (e as { text: string }).text)).toEqual(["İstanbul için", "after"]);
  });

  it("cumulative updates of one item still replace it through a counter tick", () => {
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "reasoning", text: "Kullanıcı" });
    l = mergeLive(l, usage(1));
    l = mergeLive(l, { type: "reasoning", text: "Kullanıcı hava durumu" });
    expect(l.filter((e) => e.type === "reasoning")).toEqual([{ type: "reasoning", text: "Kullanıcı hava durumu" }]);
    l = mergeLive(l, { type: "tool", name: "web_search", detail: "hava", body: null });
    l = mergeLive(l, usage(2));
    l = mergeLive(l, { type: "tool", name: "web_search", detail: "hava", body: null });
    expect(l.filter((e) => e.type === "tool")).toHaveLength(1);
  });
});

describe("supervised turns", () => {
  it("an approval card stays until its request is answered", () => {
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "tool", name: "command", detail: "ls", body: null });
    l = mergeLive(l, { type: "approval", id: "7", kind: "command", title: "npm install", body: null });
    l = mergeLive(l, { type: "approval", id: "8", kind: "file", title: "a.ts", body: "+x" });
    expect(pendingApprovals(l).map((a) => a.id)).toEqual(["7", "8"]);
    l = mergeLive(l, { type: "approval_done", id: "7" });
    expect(pendingApprovals(l).map((a) => a.id)).toEqual(["8"]);
    expect(l[0]).toMatchObject({ type: "tool", detail: "ls" });
    // an unknown id changes nothing
    expect(mergeLive(l, { type: "approval_done", id: "99" })).toEqual(l);
  });
});

describe("the chat's branch chip", () => {
  it("stamps a new branch with the person's own clock, month and day first", () => {
    expect(worktreeStamp(new Date(2026, 8, 29, 7, 5))).toBe("0929-0705");
    expect(worktreeStamp(new Date(2026, 0, 3, 23, 59))).toBe("0103-2359");
  });

  it("shows the part of renviel/<name> that tells branches apart", () => {
    expect(branchLabel("renviel/0929-1512-codex")).toBe("0929-1512-codex");
    expect(branchLabel("feature/x")).toBe("feature/x");
  });

  it("only a session that hasn't begun can move to or from its own branch", () => {
    const fresh = { messages: [], cli_session_id: null, compare: null };
    expect(canMoveToBranch(fresh, false)).toBe(true);
    // a running turn, a message, a CLI thread and a comparison side all hold it in place
    expect(canMoveToBranch(fresh, true)).toBe(false);
    expect(canMoveToBranch({ ...fresh, messages: [{}] as never }, false)).toBe(false);
    expect(canMoveToBranch({ ...fresh, cli_session_id: "thread" }, false)).toBe(false);
    expect(canMoveToBranch({ ...fresh, compare: "cmp-1" }, false)).toBe(false);
  });
});

describe("OpenCode accounts and coding plans", () => {
  const acct = (id: string, provider: string, account_hint: string | null) => ({ id, provider, label: id, account_hint }) as unknown as Profile;
  const codex = acct("c1", "codex", "c1@x");
  const claude = acct("a1", "claude", "a1@x");
  const plan = acct("o1", "opencode", "zai-coding-plan"); // a flat-rate plan: coding tools only
  const apiKey = acct("o2", "opencode", "deepseek"); // pay per token: no such limit
  const wf = (...modes: ("run" | "review")[]): Workflow => ({
    id: "w",
    name: "w",
    steps: modes.map((mode, i) => ({ id: `s${i}`, mode, profile_id: null, prompt: "{{task}}" })),
  });

  it("a coding-plan key can't run workflow steps or a comparison side, a pay-per-token key can", () => {
    expect(workflowProblem(wf("run"), plan, [plan])).toBe("ws.wf.err.interactive");
    expect(workflowProblem(wf("run"), apiKey, [apiKey])).toBeNull();
    expect(compareProblem(codex, plan, "task")).toBe("ws.compare.err.interactive");
    expect(compareProblem(plan, claude, "task")).toBe("ws.compare.err.interactive");
    expect(compareProblem(codex, apiKey, "task")).toBeNull();
    expect(compareCandidates([codex, claude, plan, apiKey], codex).map((p) => p.id)).toEqual(["a1", "o2"]);
  });

  it("a review is never handed to a coding-plan account", () => {
    expect(workflowProblem(wf("run", "review"), codex, [codex, plan])).toBe("ws.wf.err.noReviewer");
    expect(workflowProblem(wf("run", "review"), codex, [codex, apiKey])).toBeNull();
  });
});
