import { describe, expect, it } from "vitest";
import type { ChatMsg, CheckResult, Profile, TurnMeta } from "./api";
import { t as translate, type I18nKey } from "./i18n";
import {
  compactTokens,
  describeStop,
  GOAL_DEFAULT_BUDGET,
  GOAL_DEFAULT_MAX,
  GOAL_MAX_BUDGET,
  GOAL_MAX_TURNS,
  GOAL_MIN_BUDGET,
  goalBarText,
  goalBlock,
  goalFollowUp,
  newGoalState,
  nextGoalStep,
  normalizePlan,
  readTurn,
  STALL_TURNS,
  turnTokens,
  type GoalRun,
  type GoalState,
  type GoalStep,
  type TurnOutcome,
} from "./lib/goal-loop";

// The goal loop's rules: when it sends another turn and every way it ends.

const en = (k: I18nKey, v?: Record<string, string | number>) => translate("en", k, v);
const FAIL: CheckResult = { command: "npm test", ok: false, code: 1, ms: 5000, tail: "1 failed" };
const PASS: CheckResult = { command: "npm test", ok: true, code: 0, ms: 5000, tail: "12 passed" };
const TIMEOUT: CheckResult = { command: "npm test", ok: false, code: null, ms: 600_000, tail: "", timed_out: true };
const NOSTART: CheckResult = { command: "npm test", ok: false, code: null, ms: 3, tail: "", error: "couldn't start" };

const state = (over: Partial<GoalState> = {}): GoalState => ({ ...newGoalState({ max: 5, budget: 2_000_000 }), ...over });
/** why a step stopped ("send" when it didn't) */
const why = (s: GoalStep) => (s.do === "stop" ? s.reason : "send");
const turn = (over: Partial<TurnOutcome> = {}): TurnOutcome => ({ end: "ok", check: FAIL, changed: true, tokens: 100_000, interactive: false, ...over });

describe("the plan", () => {
  it("is made safe: whole numbers inside the limits, the defaults for anything else", () => {
    expect(normalizePlan(null)).toEqual({ max: GOAL_DEFAULT_MAX, budget: GOAL_DEFAULT_BUDGET });
    expect(normalizePlan({ max: 3.6, budget: 500_000.4 })).toEqual({ max: 4, budget: 500_000 });
    expect(normalizePlan({ max: 0, budget: 1 })).toEqual({ max: 1, budget: GOAL_MIN_BUDGET });
    expect(normalizePlan({ max: 999, budget: 9e12 })).toEqual({ max: GOAL_MAX_TURNS, budget: GOAL_MAX_BUDGET });
    expect(normalizePlan({ max: "7", budget: "" })).toEqual({ max: 7, budget: GOAL_DEFAULT_BUDGET });
    expect(normalizePlan({ max: "many", budget: NaN })).toEqual({ max: GOAL_DEFAULT_MAX, budget: GOAL_DEFAULT_BUDGET });
    expect(GOAL_DEFAULT_MAX).toBe(5);
    expect(GOAL_DEFAULT_BUDGET).toBe(2_000_000);
  });
});

describe("what happens when a turn of the loop ends", () => {
  it("stops when the check passes, counting the turn", () => {
    const s = nextGoalStep(state({ turns: 2, tokens: 300_000 }), turn({ check: PASS, tokens: 50_000 }));
    expect(s).toMatchObject({ do: "stop", reason: "passed", state: { turns: 3, tokens: 350_000 } });
  });

  it("asks for another turn while the check fails and the bounds allow", () => {
    const s = nextGoalStep(state(), turn());
    expect(s).toMatchObject({ do: "send", check: FAIL, state: { turns: 1, tokens: 100_000, stalled: 0 } });
    // a timed out check is a failure the agent may fix too
    expect(nextGoalStep(state(), turn({ check: TIMEOUT })).do).toBe("send");
  });

  it("stops at the last allowed turn, not before (attempt == max)", () => {
    expect(nextGoalStep(state({ turns: 3 }), turn()).do).toBe("send"); // the 4th of 5 failed: a 5th is allowed
    expect(nextGoalStep(state({ turns: 4 }), turn())).toMatchObject({ do: "stop", reason: "max", state: { turns: 5 } });
    // one turn allowed: the first failure is the end
    expect(nextGoalStep(state({ max: 1 }), turn())).toMatchObject({ do: "stop", reason: "max" });
    // …and a pass on the last turn is still a pass
    expect(why(nextGoalStep(state({ turns: 4 }), turn({ check: PASS })))).toBe("passed");
  });

  it("stops when the turns used the token budget, exactly at it too", () => {
    const s = state({ budget: 1_000_000, tokens: 800_000 });
    expect(nextGoalStep(s, turn({ tokens: 199_999 })).do).toBe("send");
    expect(nextGoalStep(s, turn({ tokens: 200_000 }))).toMatchObject({ do: "stop", reason: "budget", state: { tokens: 1_000_000 } });
    expect(why(nextGoalStep(s, turn({ tokens: 200_001 })))).toBe("budget");
    // a pass over the budget is still a pass
    expect(why(nextGoalStep(s, turn({ tokens: 900_000, check: PASS })))).toBe("passed");
  });

  it("stops after two turns in a row that changed no files; a change or an unknown resets it", () => {
    expect(STALL_TURNS).toBe(2);
    const one = nextGoalStep(state(), turn({ changed: false }));
    expect(one).toMatchObject({ do: "send", state: { stalled: 1 } });
    if (one.do !== "send") throw new Error("unreachable");
    expect(nextGoalStep(one.state, turn({ changed: false }))).toMatchObject({ do: "stop", reason: "stall", state: { stalled: 2 } });
    // a change in between starts the count again
    const changed = nextGoalStep(one.state, turn({ changed: true }));
    expect(changed).toMatchObject({ do: "send", state: { stalled: 0 } });
    // no checkpoint = unknown: that is not a stall
    expect(nextGoalStep(one.state, turn({ changed: null }))).toMatchObject({ do: "send", state: { stalled: 0 } });
  });

  it("counts a pass that changed nothing as a pass, never a stall", () => {
    expect(nextGoalStep(state({ stalled: 1 }), turn({ check: PASS, changed: false }))).toMatchObject({ do: "stop", reason: "passed" });
  });

  it("when several bounds are reached at once, the turns come first, then the budget, then a stall", () => {
    const all = state({ turns: 4, tokens: 1_950_000, stalled: 1 });
    expect(why(nextGoalStep(all, turn({ changed: false, tokens: 100_000 })))).toBe("max");
    const noMax = state({ turns: 1, tokens: 1_950_000, stalled: 1 });
    expect(why(nextGoalStep(noMax, turn({ changed: false, tokens: 100_000 })))).toBe("budget");
  });

  it("never goes on past a usage limit or an error, whatever else is true", () => {
    expect(nextGoalStep(state(), turn({ end: "limit", check: null }))).toMatchObject({ do: "stop", reason: "limit" });
    expect(nextGoalStep(state(), turn({ end: "limit", check: FAIL }))).toMatchObject({ do: "stop", reason: "limit" });
    expect(nextGoalStep(state(), turn({ end: "error", check: PASS }))).toMatchObject({ do: "stop", reason: "error" });
    // a turn that left nothing behind is no basis to go on
    expect(nextGoalStep(state(), turn({ end: "none", check: null }))).toMatchObject({ do: "stop", reason: "error" });
  });

  it("stops when there is no check result, or the check could not even start", () => {
    expect(nextGoalStep(state(), turn({ check: null }))).toMatchObject({ do: "stop", reason: "nocheck" });
    expect(nextGoalStep(state(), turn({ check: NOSTART }))).toMatchObject({ do: "stop", reason: "checkerror" });
    // a check the mode held back is no result either: never read as a failure to fix
    const held: CheckResult = { command: "npm test", ok: false, code: null, ms: 0, tail: "", skipped: "asks" };
    expect(nextGoalStep(state(), turn({ check: held }))).toMatchObject({ do: "stop", reason: "nocheck" });
  });

  it("never asks for another turn on an account that needs a person to send every turn", () => {
    expect(nextGoalStep(state(), turn({ interactive: true }))).toMatchObject({ do: "stop", reason: "account" });
    // a pass is not a send, and it is still the goal (the reason isn't "account")
    expect(nextGoalStep(state(), turn({ interactive: true, check: PASS }))).toMatchObject({ do: "stop", reason: "passed" });
    // exhaustively: no combination of state and outcome with an interactive-only account sends
    const ends = ["ok", "error", "limit", "none"] as const;
    const checks = [null, PASS, FAIL, TIMEOUT, NOSTART];
    const changes = [true, false, null];
    let cases = 0;
    for (const end of ends)
      for (const check of checks)
        for (const changed of changes)
          for (const tokens of [0, 1, 1_999_999, 2_000_000, 5_000_000])
            for (const turns of [0, 1, 2, 3, 4, 5, 6])
              for (const stalled of [0, 1, 2, 3])
                for (const max of [1, 5, 20]) {
                  const s = nextGoalStep(state({ turns, stalled, max }), { end, check, changed, tokens, interactive: true });
                  expect(s.do, JSON.stringify({ end, check: check?.ok, changed, tokens, turns, stalled, max })).toBe("stop");
                  cases++;
                }
    expect(cases).toBeGreaterThan(10_000);
  });

  it("tells the whole story of a loop: fails twice, then passes", () => {
    let st = newGoalState({ max: 5, budget: 2_000_000 });
    const outcomes = [turn({ check: FAIL }), turn({ check: FAIL }), turn({ check: PASS })];
    const log: string[] = [];
    for (const o of outcomes) {
      const step = nextGoalStep(st, o);
      log.push(step.do === "send" ? "send" : step.reason);
      st = step.state;
      if (step.do === "stop") break;
    }
    expect(log).toEqual(["send", "send", "passed"]);
    expect(st).toMatchObject({ turns: 3, tokens: 300_000 });
  });
});

const msg = (role: ChatMsg["role"], kind: string, extra: Partial<ChatMsg> = {}): ChatMsg => ({ role, kind, text: "x", ts: 1, ...extra });
const withTurn = (meta: Partial<TurnMeta>, role: ChatMsg["role"] = "agent", kind = "text"): ChatMsg =>
  msg(role, kind, { turn: { duration_ms: 1000, steps: 1, ...meta } });

describe("reading the turn from the transcript", () => {
  it("takes how it ended, its check, its file changes and its tokens from the latest request's turn", () => {
    const out = readTurn([
      msg("user", "text"),
      withTurn({ check: PASS, pre: "a", files: [{ path: "a.ts", status: "M", added: 1, removed: 0 }], tokens_in: 100 }),
      msg("user", "text"),
      msg("tool", "Bash"),
      withTurn({ check: FAIL, pre: "b", post: "c", files: [{ path: "b.ts", status: "M", added: 3, removed: 1 }], tokens_in: 900, tokens_out: 100 }),
    ]);
    expect(out).toEqual({ end: "ok", check: FAIL, changed: true, tokens: 1000 });
  });

  it("knows a turn that changed nothing from one nobody could check", () => {
    const base = [msg("user", "text")];
    expect(readTurn([...base, withTurn({ pre: "a", post: "a", files: [] })]).changed).toBe(false);
    // no checkpoint: unknown
    expect(readTurn([...base, withTurn({ files: [] })]).changed).toBeNull();
    // a big turn lists only the first rows, the count says more changed
    expect(readTurn([...base, withTurn({ pre: "a", files: [], files_total: 400 })]).changed).toBe(true);
  });

  it("reads a usage limit and an error, and ignores a second opinion", () => {
    expect(readTurn([msg("user", "text"), msg("system", "usagelimit"), withTurn({}, "system", "usagelimit")]).end).toBe("limit");
    expect(readTurn([msg("user", "text"), msg("agent", "text"), msg("system", "error")]).end).toBe("error");
    const second = msg("agent", "second", { turn: { duration_ms: 1, steps: 0, check: PASS, tokens_in: 777 } });
    const out = readTurn([msg("user", "text"), withTurn({ check: FAIL, tokens_in: 5 }), second]);
    expect(out.check).toEqual(FAIL);
    expect(out.tokens).toBe(5);
  });

  it("finds the summary on a turn that only ran tools, and says none when nothing came of it", () => {
    expect(readTurn([msg("user", "text"), msg("tool", "Bash"), withTurn({ check: FAIL }, "system", "turn")]).end).toBe("ok");
    expect(readTurn([msg("user", "text")]).end).toBe("none");
    expect(readTurn([]).end).toBe("none");
    expect(readTurn([msg("agent", "text")]).end).toBe("none");
    // a reply without a summary is still a turn that ended
    expect(readTurn([msg("user", "text"), msg("agent", "text")])).toMatchObject({ end: "ok", check: null, changed: null, tokens: 0 });
  });

  it("falls back to the guess from the reply's length when the CLI reported no tokens", () => {
    expect(turnTokens({ tokens_in: 10, tokens_out: 5, tokens_est: 99 })).toBe(15);
    expect(turnTokens({ tokens_est: 99 })).toBe(99);
    expect(turnTokens(null)).toBe(0);
    expect(turnTokens({})).toBe(0);
  });
});

const profile = (provider: Profile["provider"], hint: string | null = "me@x.dev"): Pick<Profile, "provider" | "account_hint"> => ({ provider, account_hint: hint });

describe("who may loop", () => {
  const ok = { hasCheck: true, running: false };
  it("refuses every account whose terms need a person to send each turn, before anything else", () => {
    for (const p of [
      profile("opencode", "zai-coding-plan"),
      profile("opencode", "deepseek, xiaomi-token-plan-cn"),
      profile("opencode", "kimi-code-plan-global"),
    ]) {
      expect(goalBlock({ profile: p, ...ok })).toBe("interactive");
      // not even with nothing else in the way, and the reason doesn't change with it
      expect(goalBlock({ profile: p, hasCheck: false, running: true, workflowBusy: true })).toBe("interactive");
    }
  });

  it("lets the others loop, once a check is set and the session is idle", () => {
    expect(goalBlock({ profile: profile("codex"), ...ok })).toBeNull();
    expect(goalBlock({ profile: profile("claude"), ...ok })).toBeNull();
    // OpenCode's own plan and a pay-per-token key are fine
    expect(goalBlock({ profile: profile("opencode", "opencode-go"), ...ok })).toBeNull();
    expect(goalBlock({ profile: profile("opencode", "deepseek"), ...ok })).toBeNull();
    expect(goalBlock({ profile: profile("codex"), hasCheck: false, running: false })).toBe("check");
    expect(goalBlock({ profile: profile("codex"), hasCheck: true, running: true })).toBe("busy");
    expect(goalBlock({ profile: profile("codex"), ...ok, workflowBusy: true })).toBe("workflow");
    expect(goalBlock({ profile: undefined, ...ok })).toBe("account");
    expect(goalBlock({ profile: profile("codex", null), ...ok })).toBe("account");
  });
});

describe("the words", () => {
  it("send the failure back as plain visible text with the loop's marker on top", () => {
    const m = goalFollowUp(FAIL, 2, 5, en);
    expect(m).toBe("_Goal loop · attempt 2/5_\n\nThe check `npm test` failed (exit 1). Output tail:\n\n```\n1 failed\n```\n\nFix it; I'll run the check again.");
  });

  it("describe every reason a loop ends on its own", () => {
    const st = { max: 5, turns: 5 };
    expect(describeStop("max", st, en)).toBe("reached 5 turns");
    expect(describeStop("stall", st, en)).toContain("no files in 2 turns");
    expect(describeStop("budget", st, en)).toContain("token budget");
    expect(describeStop("limit", st, en)).toBe("usage limit reached");
    for (const r of ["error", "account", "switched", "nocheck", "checkerror", "send"] as const) expect(describeStop(r, st, en).length).toBeGreaterThan(5);
    // what the person did themselves needs no explanation
    for (const r of ["stopped", "typed", "deleted", "passed"] as const) expect(describeStop(r, st, en)).toBe("");
  });

  it("show the bar the way the owner asked", () => {
    const run = (over: Partial<GoalRun>): GoalRun => ({
      sid: "s",
      status: "running",
      state: state({ turns: 1, tokens: 640_000 }),
      attempt: 2,
      lastCheck: "failed",
      profileId: "p",
      command: "npm test",
      epoch: 1,
      ...over,
    });
    expect(goalBarText(run({}), en)).toEqual({ tone: "running", text: "Goal loop · attempt 2 of 5 · check failed · ≈ 640k tokens" });
    expect(goalBarText(run({ attempt: 1, lastCheck: null, state: state() }), en).text).toBe("Goal loop · attempt 1 of 5 · working");
    expect(goalBarText(run({ status: "ended", reason: "passed", state: state({ turns: 3, tokens: 900_000 }) }), en)).toEqual({ tone: "good", text: "Goal reached in 3 turns · ≈ 900k tokens" });
    expect(goalBarText(run({ status: "ended", reason: "passed", state: state({ turns: 1, tokens: 0 }) }), en).text).toBe("Goal reached in 1 turn");
    expect(goalBarText(run({ status: "ended", reason: "stall", state: state({ turns: 2, tokens: 120_000 }) }), en)).toEqual({
      tone: "warn",
      text: "Goal loop stopped: the agent changed no files in 2 turns in a row · ≈ 120k tokens",
    });
    expect(goalBarText(run({ status: "ended", reason: "max", state: state({ turns: 5 }) }), en).text).toBe("Goal loop stopped: reached 5 turns");
  });

  it("round token counts the way a person reads them", () => {
    expect(compactTokens(640_000)).toBe("640k");
    expect(compactTokens(2_000_000)).toBe("2M");
    expect(compactTokens(1_250_000)).toBe("1.3M");
    expect(compactTokens(12_000_000)).toBe("12M");
    expect(compactTokens(999)).toBe("999");
    expect(compactTokens(1500)).toBe("2k");
  });
});
