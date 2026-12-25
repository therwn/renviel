import { describe, expect, it } from "vitest";
import type { ChatMsg } from "./api";
import { t as translate } from "./i18n";
import {
  addUsage,
  budgetsFile,
  dayFrom,
  dayState,
  fmtCap,
  importBudgets,
  KEEP_DAYS,
  localDay,
  mergeUsage,
  MAX_CAP,
  MIN_CAP,
  NO_PREFS,
  nextMidnight,
  normalizeCap,
  normalizeLedger,
  normalizePrefs,
  noticedOn,
  overCap,
  parseCap,
  readBudgetsFile,
  resetBudgets,
  stepUsage,
  taskUsageFromRuns,
  taskUsedToday,
  usageBy,
  usageOf,
  usedOn,
  withNoticed,
  type Ledger,
} from "./lib/budgets";
import type { AutomationRun } from "./lib/automations";
import { readLedger, readPrefs, recordUsage, setDailyCap, setWorkflowCap, liftForToday, workflowCap, PREFS_KEY, tell, told } from "./lib/budget-store";

// Token budgets for unattended work: the arithmetic (what a cap field reads,
// what a run used, the per-day tally, today's budget for all unattended work,
// the 7 / 30 day lines of Settings → Usage) and the store that keeps it.

const at = (s: string) => new Date(s).getTime();
const NOON = at("2026-12-09T12:00:00");

describe("a cap field", () => {
  it("reads tokens the way people write them", () => {
    expect(parseCap("")).toEqual({ ok: true, value: null });
    expect(parseCap("   ")).toEqual({ ok: true, value: null });
    expect(parseCap("200k")).toEqual({ ok: true, value: 200_000 });
    expect(parseCap("200K")).toEqual({ ok: true, value: 200_000 });
    expect(parseCap("1.5M")).toEqual({ ok: true, value: 1_500_000 });
    // a Turkish decimal comma
    expect(parseCap("1,5m")).toEqual({ ok: true, value: 1_500_000 });
    expect(parseCap("250000")).toEqual({ ok: true, value: 250_000 });
    // thousands either way
    expect(parseCap("250,000")).toEqual({ ok: true, value: 250_000 });
    expect(parseCap("250.000")).toEqual({ ok: true, value: 250_000 });
    expect(parseCap("2 000 000")).toEqual({ ok: true, value: 2_000_000 });
  });

  it("refuses what isn't a number of tokens, and one so small every run would stop at once", () => {
    for (const bad of ["abc", "-5", "1.5", "12kk", "1e6", "200 tokens", "999", "0", "2000M"]) expect(parseCap(bad).ok, bad).toBe(false);
    expect(parseCap(String(MIN_CAP))).toEqual({ ok: true, value: MIN_CAP });
  });

  it("writes a cap back short", () => {
    expect(fmtCap(200_000)).toBe("200k");
    expect(fmtCap(1_500_000)).toBe("1.5M");
    expect(parseCap(fmtCap(1_500_000))).toEqual({ ok: true, value: 1_500_000 });
  });

  it("keeps a stored cap in range, and zero or junk is no cap", () => {
    expect(normalizeCap(undefined)).toBeNull();
    expect(normalizeCap(null)).toBeNull();
    expect(normalizeCap(0)).toBeNull();
    expect(normalizeCap(-3)).toBeNull();
    expect(normalizeCap("x")).toBeNull();
    expect(normalizeCap(5)).toBe(MIN_CAP);
    expect(normalizeCap(1e12)).toBe(MAX_CAP);
    expect(normalizeCap(123_456.7)).toBe(123_457);
    expect(normalizeCap("50000")).toBe(50_000);
  });

  it("is reached at the cap, never without one (the goal loop's `>=`)", () => {
    expect(overCap(199_999, 200_000)).toBe(false);
    expect(overCap(200_000, 200_000)).toBe(true);
    expect(overCap(10 ** 9, null)).toBe(false);
    expect(overCap(10 ** 9, undefined)).toBe(false);
  });
});

describe("local days", () => {
  it("are the person's calendar days", () => {
    expect(localDay(at("2026-12-09T00:00:00"))).toBe("2026-12-09");
    expect(localDay(at("2026-12-09T23:59:59"))).toBe("2026-12-09");
    expect(dayFrom(NOON, -1)).toBe("2026-12-08");
    expect(dayFrom(NOON, -30)).toBe("2026-11-09");
    expect(dayFrom(at("2026-03-01T12:00:00"), -1)).toBe("2026-02-28");
    expect(nextMidnight(at("2026-12-09T23:30:00"))).toBe(at("2026-12-10T00:00:00"));
  });
});

const msg = (ts: number, turn?: Partial<NonNullable<ChatMsg["turn"]>>, extra: Partial<ChatMsg> = {}) =>
  ({ role: "agent", kind: "text", text: "x", ts, ...(turn ? { turn: { duration_ms: 1, steps: 1, ...turn } } : {}), ...extra }) as ChatMsg;

describe("what a run used", () => {
  it("adds every turn record from a moment on, the reply-length guess where a CLI reported none", () => {
    const messages = [
      msg(100, { tokens_in: 9_000, tokens_out: 1_000 }),
      { role: "user", kind: "text", text: "go", ts: 200 } as ChatMsg,
      msg(210, { tokens_in: 30_000, tokens_out: 2_000 }),
      // a second opinion is a review step's turn: it counts
      msg(220, { tokens_in: 5_000, tokens_out: 500 }, { kind: "second" }),
      msg(230, { tokens_est: 700 }),
      msg(240),
    ];
    expect(usageOf(messages).tokens).toBe(48_200);
    expect(usageOf(messages, 200).tokens).toBe(38_200);
    expect(usageOf([], 0)).toEqual({ tokens: 0, cost: null });
  });

  it("gives a workflow step its own turn only, never the step before's that ended in the same seconds", () => {
    const user = (ts: number) => ({ role: "user", kind: "text", text: "go", ts }) as ChatMsg;
    const messages = [
      user(100),
      msg(150, { tokens_in: 6_000 }),
      // the next step went out a second later
      user(151),
      msg(170, { tokens_in: 4_000 }),
      msg(171, { tokens_in: 9_999 }, { kind: "second" }),
    ];
    expect(stepUsage(messages, 151, "run").tokens).toBe(4_000);
    // a request older than the step (it never went out): nothing is the step's
    expect(stepUsage(messages.slice(0, 2), 151, "run").tokens).toBe(0);
    // a review: the newest second opinion since it started
    expect(stepUsage(messages, 171, "review").tokens).toBe(9_999);
    expect(stepUsage(messages.slice(0, 4), 160, "review").tokens).toBe(0);
  });

  it("costs what the CLI said, else the list price; none without a price", () => {
    const own = usageOf([msg(10, { tokens_in: 1000, tokens_out: 10, cost_usd: 0.25 })]);
    expect(own.cost).toBeCloseTo(0.25);
    expect(usageOf([msg(10, { tokens_in: 1000, tokens_out: 10, model: "no-such-model" })]).cost).toBeNull();
  });
});

describe("the per-day tally", () => {
  it("merges a run into its day's row for its source and counts the run once", () => {
    let l: Ledger = [];
    l = addUsage(l, { kind: "automation", id: "a1", name: "Morning check", at: NOON, tokens: 40_000, cost: 0.5 }, NOON);
    l = addUsage(l, { kind: "automation", id: "a1", name: "Morning check", at: NOON + 1000, tokens: 10_000, cost: null }, NOON);
    // another step of the same workflow run: tokens, not a run
    l = addUsage(l, { kind: "workflow", id: "w1", name: "Build", at: NOON, tokens: 5_000, cost: null }, NOON);
    l = addUsage(l, { kind: "workflow", id: "w1", name: "Build", at: NOON, tokens: 7_000, cost: null, run: false }, NOON);
    expect(l).toEqual([
      { day: "2026-12-09", kind: "automation", id: "a1", name: "Morning check", tokens: 50_000, cost: 0.5, runs: 2 },
      { day: "2026-12-09", kind: "workflow", id: "w1", name: "Build", tokens: 12_000, cost: 0, runs: 1 },
    ]);
    // the next day is a row of its own
    const tomorrow = at("2026-12-10T08:00:00");
    l = addUsage(l, { kind: "automation", id: "a1", name: "Morning check", at: tomorrow, tokens: 1_000, cost: null }, tomorrow);
    expect(usedOn(l, "2026-12-09")).toBe(62_000);
    expect(usedOn(l, "2026-12-10")).toBe(1_000);
    expect(taskUsedToday(l, "a1", tomorrow)).toBe(1_000);
    expect(taskUsedToday(l, "w1", tomorrow)).toBe(0);
  });

  it("forgets days older than it keeps, and leaves the array it was given alone", () => {
    const old: Ledger = [{ day: dayFrom(NOON, -(KEEP_DAYS + 1)), kind: "goal", id: "goal", name: "", tokens: 9, cost: 0, runs: 1 }];
    const next = addUsage(old, { kind: "goal", id: "goal", name: "", at: NOON, tokens: 1, cost: null }, NOON);
    expect(next.map((r) => r.day)).toEqual(["2026-12-09"]);
    expect(old).toHaveLength(1);
  });

  it("drops what isn't a row when it is read back", () => {
    expect(normalizeLedger("nope")).toEqual([]);
    expect(
      normalizeLedger([
        { day: "2026-12-09", kind: "automation", id: "a", name: "A", tokens: 5, cost: 0.1, runs: 1 },
        { day: "yesterday", kind: "automation", id: "a", tokens: 5 },
        { day: "2026-12-09", kind: "nope", id: "a", tokens: 5 },
        { day: "2026-12-09", kind: "workflow", id: "", tokens: 5 },
        { day: "2026-12-09", kind: "queue", id: "queue", tokens: -4, cost: "x" },
      ])
    ).toEqual([
      { day: "2026-12-09", kind: "automation", id: "a", name: "A", tokens: 5, cost: 0.1, runs: 1 },
      { day: "2026-12-09", kind: "queue", id: "queue", name: "", tokens: 0, cost: 0, runs: 0 },
    ]);
  });
});

describe("the daily budget for all unattended work", () => {
  const ledger: Ledger = [
    { day: "2026-12-09", kind: "automation", id: "a1", name: "A", tokens: 600_000, cost: 0, runs: 3 },
    { day: "2026-12-09", kind: "goal", id: "goal", name: "", tokens: 300_000, cost: 0, runs: 1 },
    { day: "2026-12-08", kind: "automation", id: "a1", name: "A", tokens: 5_000_000, cost: 0, runs: 9 },
  ];

  it("counts today's tally and the runs still going, all sources (the goal loop's turns too)", () => {
    const st = dayState({ ...NO_PREFS, dailyCap: 1_000_000 }, ledger, 50_000, NOON);
    expect(st).toEqual({ cap: 1_000_000, used: 950_000, reached: false, lifted: false, paused: false });
    expect(dayState({ ...NO_PREFS, dailyCap: 1_000_000 }, ledger, 100_000, NOON).paused).toBe(true);
  });

  it("is off without a cap, and a lift holds for the day it was made only", () => {
    expect(dayState(NO_PREFS, ledger, 10 ** 9, NOON).paused).toBe(false);
    const lifted = { ...NO_PREFS, dailyCap: 500_000, liftedDay: "2026-12-09" };
    expect(dayState(lifted, ledger, 0, NOON)).toMatchObject({ reached: true, lifted: true, paused: false });
    // the next day starts from nothing, and the old lift doesn't carry over
    const next = at("2026-12-10T09:00:00");
    expect(dayState(lifted, [...ledger, { day: "2026-12-10", kind: "queue", id: "queue", name: "", tokens: 600_000, cost: 0, runs: 1 }], 0, next)).toMatchObject({
      lifted: false,
      paused: true,
    });
    expect(dayState(lifted, ledger, 0, next).paused).toBe(false);
  });

  it("reads stored prefs, a junk file as none", () => {
    expect(normalizePrefs(null)).toEqual(NO_PREFS);
    expect(normalizePrefs({ dailyCap: "2000000", liftedDay: "today", workflows: { w1: 50_000, w2: 0, w3: "x" }, noticed: { budget: "2026-12-09", x: "soon" } })).toEqual({
      dailyCap: 2_000_000,
      liftedDay: null,
      workflows: { w1: 50_000 },
      noticed: { budget: "2026-12-09" },
    });
  });

  it("remembers what was said today, and only today's", () => {
    let p = withNoticed(NO_PREFS, "budget", "2026-12-08");
    p = withNoticed(p, "daybudget:a1", "2026-12-09");
    expect(p.noticed).toEqual({ "daybudget:a1": "2026-12-09" });
    expect(noticedOn(p, "daybudget:a1", "2026-12-09")).toBe(true);
    expect(noticedOn(p, "budget", "2026-12-09")).toBe(false);
    expect(noticedOn(p, "daybudget:a1", "2026-12-10")).toBe(false);
  });
});

describe("Settings → Data", () => {
  const prefs = { ...NO_PREFS, dailyCap: 2_000_000, liftedDay: "2026-12-09", workflows: { w1: 300_000 }, noticed: { budget: "2026-12-09" } };

  it("exports the caps, not the lift or what was said", () => {
    expect(budgetsFile(prefs)).toEqual({ daily_cap: 2_000_000, workflows: { w1: 300_000 } });
    expect(JSON.parse(JSON.stringify(budgetsFile(NO_PREFS)))).toEqual({ daily_cap: null, workflows: {} });
  });

  it("imports a file's caps over the ones here; an older file without them changes nothing", () => {
    expect(readBudgetsFile(undefined)).toBeNull();
    expect(readBudgetsFile("x")).toBeNull();
    const f = readBudgetsFile({ daily_cap: 500_000, workflows: { w2: 80_000, w3: -1 } })!;
    expect(f).toEqual({ daily_cap: 500_000, workflows: { w2: 80_000 } });
    expect(importBudgets(prefs, f)).toEqual({ ...prefs, dailyCap: 500_000, workflows: { w1: 300_000, w2: 80_000 } });
    expect(importBudgets(prefs, readBudgetsFile({ daily_cap: null })!).dailyCap).toBeNull();
  });

  it("resets the daily budget; the workflows keep theirs", () => {
    expect(resetBudgets(prefs)).toEqual({ ...prefs, dailyCap: null, liftedDay: null });
  });
});

describe("Settings → Usage", () => {
  const row = (o: Partial<AutomationRun>): AutomationRun => ({
    id: "r",
    source: "automation",
    source_id: "a1",
    name: "Deps",
    trigger: "schedule",
    status: "finished",
    mode: "readonly",
    created_at: NOON - 3_600_000,
    started_at: NOON - 3_600_000,
    ended_at: NOON - 3_000_000,
    due_at: NOON - 3_600_000,
    read: true,
    ...o,
  });
  const sec = (ms: number) => Math.floor(ms / 1000);
  const t = (ts: number, n: number) => ({ ts, turn: { duration_ms: 1, steps: 1, tokens_in: n, tokens_out: 0 } });

  it("reads a scheduled task's runs from Results and their sessions, not what a person sent there later", () => {
    const sessions: Record<string, { ts: number; turn?: ChatMsg["turn"] }[]> = {
      s1: [t(sec(NOON - 3_100_000), 20_000), t(sec(NOON - 60_000), 999_999)],
    };
    const runs = [
      row({ id: "r1", session_id: "s1", tokens: 5_000 }),
      // its session went (a branch run that changed nothing): what the row kept
      row({ id: "r2", session_id: null, tokens: 7_000, cost_usd: 0.05 }),
      // an older row without counts whose session is gone: a run, with no tokens to count
      row({ id: "r3", session_id: "gone" }),
      // skipped slots, other sources and failed sends don't count
      row({ id: "r4", status: "skipped", reason: "daybudget" }),
      row({ id: "r5", source: "issue", source_id: "o/r#1", session_id: "s1" }),
      row({ id: "r6", status: "failed", session_id: null }),
    ];
    const l = taskUsageFromRuns(runs, (id) => sessions[id], NOON);
    expect(l).toEqual([{ day: "2026-12-09", kind: "automation", id: "a1", name: "Deps", tokens: 27_000, cost: 0.05, runs: 3 }]);
  });

  it("merges the inbox's count with the tally: a run in both counts once, Clear loses nothing", () => {
    const tally: Ledger = [
      { day: "2026-12-09", kind: "automation", id: "a1", name: "Deps", tokens: 20_000, cost: 0, runs: 1 },
      { day: "2026-12-08", kind: "automation", id: "a1", name: "Deps", tokens: 9_000, cost: 0, runs: 1 },
      { day: "2026-12-09", kind: "workflow", id: "w1", name: "W", tokens: 1_000, cost: 0, runs: 1 },
    ];
    const inbox: Ledger = [
      { day: "2026-12-09", kind: "automation", id: "a1", name: "Deps", tokens: 21_000, cost: 0.1, runs: 1 },
      { day: "2026-12-01", kind: "automation", id: "a1", name: "Deps", tokens: 4_000, cost: 0, runs: 1 },
    ];
    expect(usageBy(mergeUsage(tally, inbox), "automation", 30, NOON)).toEqual([
      { kind: "automation", id: "a1", name: "Deps", tokens: 34_000, cost: 0.1, runs: 3 },
    ]);
    expect(usageBy(mergeUsage(tally, []), "workflow", 7, NOON)[0].tokens).toBe(1_000);
  });

  it("adds each task's days in the window up, the most tokens first, under its newest name", () => {
    const l: Ledger = [
      { day: "2026-12-09", kind: "automation", id: "a1", name: "Deps", tokens: 10_000, cost: 0.1, runs: 1 },
      { day: "2026-12-05", kind: "automation", id: "a1", name: "Old name", tokens: 30_000, cost: 0.2, runs: 2 },
      { day: "2026-12-01", kind: "automation", id: "a1", name: "Older", tokens: 100_000, cost: 1, runs: 4 },
      { day: "2026-12-08", kind: "automation", id: "a2", name: "CI", tokens: 25_000, cost: 0, runs: 1 },
      { day: "2026-12-09", kind: "workflow", id: "w1", name: "Build", tokens: 99_000, cost: 0, runs: 1 },
    ];
    expect(usageBy(l, "automation", 7, NOON)).toEqual([
      { kind: "automation", id: "a1", name: "Deps", tokens: 40_000, cost: expect.closeTo(0.3, 5), runs: 3 },
      { kind: "automation", id: "a2", name: "CI", tokens: 25_000, cost: 0, runs: 1 },
    ]);
    expect(usageBy(l, "automation", 30, NOON)[0]).toMatchObject({ id: "a1", tokens: 140_000, runs: 7, name: "Deps" });
    expect(usageBy(l, "workflow", 7, NOON)).toEqual([{ kind: "workflow", id: "w1", name: "Build", tokens: 99_000, cost: 0, runs: 1 }]);
    expect(usageBy(l, "queue", 30, NOON)).toEqual([]);
  });
});

describe("the store", () => {
  it("keeps the caps and the tally in this computer's storage", () => {
    const mem = new Map<string, string>();
    const ls = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const g = globalThis as unknown as { localStorage?: unknown };
    const had = g.localStorage;
    g.localStorage = ls;
    try {
      expect(readPrefs()).toEqual(NO_PREFS);
      setDailyCap(2_000_000);
      setWorkflowCap("w1", 300_000);
      liftForToday(NOON);
      expect(readPrefs()).toEqual({ dailyCap: 2_000_000, liftedDay: "2026-12-09", workflows: { w1: 300_000 }, noticed: {} });
      tell("budget", "2026-12-09");
      expect(told("budget", "2026-12-09")).toBe(true);
      expect(readPrefs().dailyCap).toBe(2_000_000);
      expect(workflowCap("w1")).toBe(300_000);
      setWorkflowCap("w1", null);
      expect(workflowCap("w1")).toBeNull();
      setDailyCap(null);
      expect(JSON.parse(mem.get(PREFS_KEY)!).dailyCap).toBeNull();
      recordUsage({ kind: "automation", id: "a1", name: "A", at: Date.now(), tokens: 12_000, cost: null });
      recordUsage({ kind: "automation", id: "a1", name: "A", at: Date.now(), tokens: 3_000, cost: 0.02 });
      expect(readLedger()).toEqual([{ day: localDay(Date.now()), kind: "automation", id: "a1", name: "A", tokens: 15_000, cost: 0.02, runs: 2 }]);
    } finally {
      g.localStorage = had;
    }
  });

  it("speaks both languages", () => {
    for (const lang of ["en", "tr"] as const) {
      expect(translate(lang, "bud.paused", { used: "1M", cap: "1M" })).toContain("1M");
      expect(translate(lang, "auto.reason.tokens")).not.toBe("auto.reason.tokens");
    }
  });
});
