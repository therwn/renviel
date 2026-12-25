import { describe, expect, it } from "vitest";
import type { StreamEvent } from "./api";
import { LIVE_OUTPUT_CAP, mergeLive, tailOutput } from "./lib/live";
import { fmtToolDuration, liveToolRow, toolViewOf } from "./lib/tool-result";

const run = (evs: StreamEvent[]) => evs.reduce<StreamEvent[]>((l, e) => mergeLive(l, e), []);

describe("tool calls with ids", () => {
  it("folds start, codex's repeated starts, output and end into one row", () => {
    const l = run([
      { type: "tool_start", id: "c1", name: "command", detail: "npm test" },
      { type: "tool_output", id: "c1", delta: "PASS a\n" },
      { type: "tool_output", id: "c1", delta: "PASS b\n" },
      { type: "tool_start", id: "c1", name: "command", detail: "npm test (declined)" },
      { type: "tool_end", id: "c1", ok: false, exit_code: 3, duration_ms: 1200 },
    ]);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ type: "tool", id: "c1", detail: "npm test (declined)", output: "PASS a\nPASS b\n", status: "failed", exit_code: 3, duration_ms: 1200 });
  });
  it("keeps two identical calls as two rows", () => {
    const l = run([
      { type: "tool_start", id: "a", name: "Bash", detail: "ls" },
      { type: "tool_end", id: "a", ok: true },
      { type: "tool_start", id: "b", name: "Bash", detail: "ls" },
    ]);
    expect(l.map((e) => e.type === "tool" && e.status)).toEqual(["ok", "running"]);
  });
  it("still merges an id-less CLI's repeated call, but never into a row with an id", () => {
    const t: StreamEvent = { type: "tool", name: "read", detail: "a.ts" };
    expect(run([t, t])).toHaveLength(1);
    expect(run([{ type: "tool_start", id: "x", name: "read", detail: "a.ts" }, t])).toHaveLength(2);
  });
  it("the end's output replaces the streamed one; output of an unseen call is dropped", () => {
    const l = run([
      { type: "tool_output", id: "zz", delta: "lost" },
      { type: "tool_start", id: "c", name: "Bash", detail: "x" },
      { type: "tool_output", id: "c", delta: "partial" },
      { type: "tool_end", id: "c", ok: true, output: "whole" },
    ]);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ output: "whole", status: "ok" });
  });
  it("caps live output at a line start", () => {
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
    const cut = tailOutput(big);
    expect(cut.length).toBeLessThanOrEqual(LIVE_OUTPUT_CAP);
    expect(cut.endsWith("line 4999")).toBe(true);
    expect(cut.startsWith("line ")).toBe(true);
  });
  it("an approval card shows once whatever the order", () => {
    const a: StreamEvent = { type: "approval", id: "7", kind: "command", title: "ls" };
    expect(run([a, a])).toHaveLength(1);
  });
});

describe("tool row views", () => {
  it("reads a persisted row; no result = no badge after the turn, running during it", () => {
    expect(toolViewOf(null)).toBeNull();
    expect(toolViewOf({ id: "1", ok: false, exit_code: 2 })?.status).toBe("failed");
    expect(toolViewOf({ id: "1" })?.status).toBeNull();
    expect(toolViewOf({ id: "1" }, true)?.status).toBe("running");
  });
  it("turns a live entry into a row with its meta", () => {
    expect(liveToolRow({ type: "tool", name: "Bash", detail: "ls" }).tool).toBeUndefined();
    expect(liveToolRow({ type: "tool", id: "q", name: "Bash", detail: "ls", status: "ok", output: "a" }).tool).toMatchObject({ id: "q", ok: true, output: "a" });
  });
  it("formats durations", () => {
    expect(fmtToolDuration(340)).toBe("340ms");
    expect(fmtToolDuration(1234)).toBe("1.2s");
    expect(fmtToolDuration(125_000)).toBe("2m 05s");
  });
});

import { answerOf, answersOf, parseQuestions, questionKey, takesWords } from "./lib/questions";

describe("agent questions", () => {
  const body = JSON.stringify([
    { question: "Which database?", header: "DB", multi_select: false, options: [{ label: "Postgres", description: "relational" }, { label: "SQLite", description: "" }] },
    { question: "Which checks?", header: "CI", multi_select: true, options: [{ label: "lint", description: "" }, { label: "test", description: "" }] },
  ]);
  it("reads the card's questions and survives a bad body", () => {
    expect(parseQuestions(body).map((q) => q.header)).toEqual(["DB", "CI"]);
    expect(parseQuestions("{oops")).toEqual([]);
    expect(parseQuestions(JSON.stringify([{ question: "  " }]))).toEqual([]);
  });
  it("answers with the label, the labels joined, or the person's own words", () => {
    const [db, ci] = parseQuestions(body);
    expect(answerOf(db, { picked: ["SQLite"], other: "" })).toBe("SQLite");
    expect(answerOf(db, { picked: ["SQLite"], other: " DuckDB " })).toBe("DuckDB");
    // picked order follows the options, not the clicks
    expect(answerOf(ci, { picked: ["test", "lint"], other: "e2e" })).toBe("lint, test, e2e");
    expect(answerOf(ci, undefined)).toBe("");
  });
  it("sends only once every question has an answer", () => {
    const qs = parseQuestions(body);
    expect(answersOf(qs, { "Which database?": { picked: ["Postgres"], other: "" } })).toBeNull();
    expect(
      answersOf(qs, { "Which database?": { picked: ["Postgres"], other: "" }, "Which checks?": { picked: ["lint"], other: "" } }),
    ).toEqual({ "Which database?": "Postgres", "Which checks?": "lint" });
  });
  it("reads Claude's bodies as before: no id, own words allowed, nothing secret", () => {
    const [db] = parseQuestions(body);
    expect(db.id).toBeUndefined();
    expect(questionKey(db)).toBe("Which database?");
    expect(db.allow_other && !db.secret && takesWords(db)).toBe(true);
  });
  // codex_rpc.rs user_input_questions: ids, isOther → allow_other, isSecret → secret
  const codex = JSON.stringify([
    { id: "branch", question: "Which branch?", header: "Branch", multi_select: false, options: [{ label: "main", description: "" }, { label: "dev", description: "" }], allow_other: false, secret: false },
    { id: "token", question: "Paste the token", header: "", multi_select: false, options: [], allow_other: false, secret: true },
    { id: "branch", question: "Twice?", header: "", multi_select: false, options: [], allow_other: true, secret: false },
  ]);
  it("keys Codex's answers by question id and keeps its rules", () => {
    const qs = parseQuestions(codex);
    // one answer per id: the repeated one is dropped
    expect(qs.map(questionKey)).toEqual(["branch", "token"]);
    const [branch, token] = qs;
    // options and no "Other": words are not taken, a pick is needed
    expect(takesWords(branch)).toBe(false);
    expect(answerOf(branch, { picked: [], other: "staging" })).toBe("");
    expect(answerOf(branch, { picked: ["dev"], other: "staging" })).toBe("dev");
    // no options: words only, whatever allow_other says; a secret stays one
    expect(takesWords(token) && token.secret).toBe(true);
    expect(
      answersOf(qs, { branch: { picked: ["main"], other: "" }, token: { picked: [], other: " s3cret " } }),
    ).toEqual({ branch: "main", token: "s3cret" });
  });
});

import { sourceHost, turnSources } from "./lib/sources";

describe("an answer's sources", () => {
  const msg = (role: string, kind: string, text: string, extra: object = {}) => ({ role, kind, text, ts: 0, ...extra }) as never;
  it("collects the turn's search results and opened pages, each once, http(s) only", () => {
    const msgs = [
      msg("user", "text", "old"),
      msg("tool", "web_open", "https://old.example/"),
      msg("user", "text", "find it"),
      msg("tool", "WebSearch", "q", { tool: { id: "t", ok: true, sources: [{ url: "https://a.example/1", title: "A" }, { url: "javascript:x", title: "bad" }] } }),
      msg("tool", "web_open", "https://a.example/1"),
      msg("tool", "web_open", "https://b.example/2"),
      msg("agent", "text", "answer", { turn: { duration_ms: 1, steps: 3 } }),
    ];
    expect(turnSources(msgs, 6)).toEqual([
      { url: "https://a.example/1", title: "A" },
      { url: "https://b.example/2", title: "" },
    ]);
    expect(turnSources(msgs, 1)).toEqual([{ url: "https://old.example/", title: "" }]);
    // the answer's own citations come first, a page cited and searched shows once
    const cited = [...msgs.slice(0, 6), msg("agent", "text", "a", { turn: { duration_ms: 1, steps: 3, sources: [{ url: "https://b.example/2", title: "B" }] } })];
    expect(turnSources(cited, 6).map((s) => s.url)).toEqual(["https://b.example/2", "https://a.example/1"]);
  });
  it("names a source by its host", () => {
    expect(sourceHost("https://www.docs.example.com/a?b")).toBe("docs.example.com");
    expect(sourceHost("not a url")).toBe("not a url");
  });
});
