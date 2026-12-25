import { dec } from "./locale-number";
import type { ChatMsg, CheckResult, Profile, TurnMeta } from "../api";
import type { I18nKey } from "../i18n";
import { interactiveOnly } from "../providers";
import { checkFailureMessage, checkState, type CheckState } from "./check";

// The goal loop ("keep going until the check passes"), pure side. The person
// starts it, sends their request as usual, and from then on Renviel does what
// a person would: when a turn ends it reads the project's check (run by Renviel,
// not by the model), and while the check fails sends the failure back to the
// agent, within bounds. The driver (lib/goal-loop-driver.ts) sends and waits;
// every decision is made HERE, in `nextGoalStep`, so the rules are tested.
//
// What it never does: loop for an account whose terms need a person to send
// every turn (an OpenCode coding plan: `interactiveOnly`),
// switch account or provider, or go on past a usage limit or an error.

export const GOAL_DEFAULT_MAX = 5;
export const GOAL_MAX_TURNS = 20;
export const GOAL_DEFAULT_BUDGET = 2_000_000;
export const GOAL_MIN_BUDGET = 100_000;
export const GOAL_MAX_BUDGET = 50_000_000;
/** turns in a row without a file change that end the loop */
export const STALL_TURNS = 2;

export interface GoalPlan {
  /** most turns the loop may use (the first one, the person's request, counts) */
  max: number;
  /** most tokens the loop's turns may add up to */
  budget: number;
}

const clampInt = (v: unknown, lo: number, hi: number, dflt: number): number => {
  if (v == null || v === "") return dflt;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/** a plan a person typed (or a stored one) made safe: whole numbers inside the limits */
export function normalizePlan(p: { max?: unknown; budget?: unknown } | null | undefined): GoalPlan {
  return {
    max: clampInt(p?.max, 1, GOAL_MAX_TURNS, GOAL_DEFAULT_MAX),
    budget: clampInt(p?.budget, GOAL_MIN_BUDGET, GOAL_MAX_BUDGET, GOAL_DEFAULT_BUDGET),
  };
}

const PLAN_KEY = "renviel-goal-plan";

/** the plan the person used last (per viewer, localStorage), else the defaults */
export function loadPlan(): GoalPlan {
  try {
    const raw = localStorage.getItem(PLAN_KEY);
    return normalizePlan(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizePlan(null);
  }
}

export function savePlan(p: GoalPlan) {
  try {
    localStorage.setItem(PLAN_KEY, JSON.stringify(normalizePlan(p)));
  } catch {
    /* storage unavailable: the next loop starts from the defaults */
  }
}

/** why a loop ended */
export type GoalStop =
  | "passed" // the check passed: the goal
  | "max" // the turns the plan allowed are used
  | "stall" // the agent changed no files in STALL_TURNS turns in a row
  | "budget" // the turns used the token budget
  | "limit" // the turn ended at a usage limit (never retried, never another account)
  | "error" // the turn failed
  | "stopped" // the person pressed Stop
  | "typed" // the person sent a message themselves
  | "deleted" // the session is gone
  | "account" // the account needs a person to send every turn
  | "switched" // the session's account changed
  | "nocheck" // the turn ended but no check result came with it
  | "checkerror" // the check could not start (nothing the agent can fix)
  | "send"; // the follow-up could not be sent

/** what the loop knows between turns */
export interface GoalState extends GoalPlan {
  /** turns finished so far */
  turns: number;
  /** tokens those turns used */
  tokens: number;
  /** consecutive turns (the latest ones) that changed no files */
  stalled: number;
}

export const newGoalState = (plan: GoalPlan): GoalState => ({ ...plan, turns: 0, tokens: 0, stalled: 0 });

/** How the turn that just ended came out, read from the session. */
export interface TurnOutcome {
  /** ok = it ended without an error row; none = nothing came of it */
  end: "ok" | "error" | "limit" | "none";
  /** what the project's check said after it (null = it didn't run) */
  check: CheckResult | null;
  /** it changed files (true), changed none (false), or nobody knows — no checkpoint (null) */
  changed: boolean | null;
  /** tokens it used */
  tokens: number;
  /** the session's account needs a person to send every turn (or is gone) */
  interactive: boolean;
}

export type GoalStep =
  | { do: "send"; state: GoalState; check: CheckResult }
  | { do: "stop"; reason: GoalStop; state: GoalState };

/**
 * What to do when a turn of the loop has ended. Pure: the same inputs, the same
 * answer. Order matters, and is the rule:
 *   1. a usage limit or an error ends it (never a retry, never another account);
 *   2. no check result, or a check that couldn't start, ends it (the agent can't fix that);
 *   3. a passing check is the goal, whatever else is true (a pass that changed nothing is still a pass);
 *   4. an account that needs a person to send every turn never gets a follow-up;
 *   5. the bounds: the turns the plan allowed, the token budget (reached counts), a stall.
 * Only then does it ask for another turn.
 */
export function nextGoalStep(state: GoalState, o: TurnOutcome): GoalStep {
  const next: GoalState = {
    ...state,
    turns: state.turns + 1,
    tokens: state.tokens + Math.max(0, o.tokens),
    // no checkpoint = unknown: that is not a turn that changed nothing
    stalled: o.changed === false ? state.stalled + 1 : 0,
  };
  const stop = (reason: GoalStop): GoalStep => ({ do: "stop", reason, state: next });
  if (o.end === "limit") return stop("limit");
  if (o.end === "error" || o.end === "none") return stop("error");
  if (!o.check) return stop("nocheck");
  // a check the mode held back (the account confirms each action) is no result
  if (o.check.skipped) return stop("nocheck");
  if (o.check.error) return stop("checkerror");
  if (o.check.ok) return stop("passed");
  if (o.interactive) return stop("account");
  if (next.turns >= next.max) return stop("max");
  if (next.tokens >= next.budget) return stop("budget");
  if (next.stalled >= STALL_TURNS) return stop("stall");
  return { do: "send", state: next, check: o.check };
}

/** the tokens a turn used: what the CLI reported, else the guess from the reply's length */
export function turnTokens(meta: Pick<TurnMeta, "tokens_in" | "tokens_out" | "tokens_est"> | null | undefined): number {
  if (!meta) return 0;
  const real = (meta.tokens_in ?? 0) + (meta.tokens_out ?? 0);
  return real || (meta.tokens_est ?? 0);
}

/**
 * The turn the session's latest request started, read from its transcript:
 * how it ended, its check, whether it changed files, its tokens. The loop owns
 * the session while it runs, so the last user message is the request it sent.
 */
export function readTurn(messages: ChatMsg[]): Omit<TurnOutcome, "interactive"> {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      start = i;
      break;
    }
  }
  const none = { end: "none" as const, check: null, changed: null, tokens: 0 };
  if (start < 0) return none;
  const after = messages.slice(start + 1);
  let meta: TurnMeta | null = null;
  for (let i = after.length - 1; i >= 0; i--) {
    const m = after[i];
    if (m.turn && !(m.role === "agent" && m.kind === "second")) {
      meta = m.turn;
      break;
    }
  }
  const failure = after.find((m) => m.role === "system" && (m.kind === "error" || m.kind === "usagelimit"));
  const replied = after.some((m) => m.role === "agent" && m.kind !== "second" && m.text.trim());
  const end = failure ? (failure.kind === "usagelimit" ? "limit" : "error") : meta || replied ? "ok" : "none";
  // files changed in the turn; a turn without a checkpoint can't say
  const changed = meta?.pre ? (meta.files?.length ?? 0) > 0 || (meta.files_total ?? 0) > 0 : null;
  return { end, check: meta?.check ?? null, changed, tokens: turnTokens(meta) };
}

/** why a loop can't be started on a session (null = it can) */
export type GoalBlock = "interactive" | "account" | "check" | "busy" | "workflow";

/**
 * Whether a loop may start on a session. An interactive-only account is
 * refused first and for good: every turn of its sessions has to come from a
 * person, a loop's follow-ups would not.
 */
export function goalBlock(c: {
  profile: Pick<Profile, "provider" | "account_hint"> | null | undefined;
  hasCheck: boolean;
  running: boolean;
  workflowBusy?: boolean;
}): GoalBlock | null {
  if (!c.profile) return "account";
  if (interactiveOnly(c.profile)) return "interactive";
  if (!c.profile.account_hint) return "account";
  if (!c.hasCheck) return "check";
  if (c.running) return "busy";
  if (c.workflowBusy) return "workflow";
  return null;
}

export const GOAL_BLOCK_KEY: Record<GoalBlock, I18nKey> = {
  interactive: "goal.err.interactive",
  account: "goal.err.account",
  check: "goal.err.noCheck",
  busy: "goal.err.busy",
  workflow: "goal.err.workflow",
};

type T = (k: I18nKey, v?: Record<string, string | number>) => string;

/** "640k", "2M", "1.3M" */
export function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${dec((n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, ""))}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

/** the follow-up the loop sends: the failure, with the loop's marker on top —
 *  plain visible text in the transcript, like anything a person would send */
export function goalFollowUp(check: CheckResult, attempt: number, max: number, t: T): string {
  return checkFailureMessage(check, t, t("goal.followup.marker", { n: attempt, max }));
}

const STOP_KEY: Record<Exclude<GoalStop, "passed" | "max" | "stopped" | "typed" | "deleted">, I18nKey> = {
  stall: "goal.stop.stall",
  budget: "goal.stop.budget",
  limit: "goal.stop.limit",
  error: "goal.stop.error",
  account: "goal.stop.account",
  switched: "goal.stop.switched",
  nocheck: "goal.stop.nocheck",
  checkerror: "goal.stop.checkerror",
  send: "goal.stop.send",
};

/** the reason a loop ended, in words ("reached 5 turns", "the token budget is used up") */
export function describeStop(reason: GoalStop, state: Pick<GoalState, "max" | "turns">, t: T): string {
  if (reason === "max") return t("goal.stop.max", { n: state.max });
  if (reason in STOP_KEY) return t(STOP_KEY[reason as keyof typeof STOP_KEY]);
  return "";
}

/** A loop as the UI keeps it (in memory only: a restart ends it, like a workflow run's). */
export interface GoalRun {
  sid: string;
  /** armed = on, waiting for the person's request; running; ended = a card with the reason */
  status: "armed" | "running" | "ended";
  state: GoalState;
  /** the attempt in flight, or the last one (1-based) */
  attempt: number;
  /** what the latest check said (null = none yet) */
  lastCheck: CheckState | null;
  /** the account it started with: a change of account ends it */
  profileId: string;
  command: string;
  reason?: GoalStop;
  /** which start of a loop this is (0 = armed, not started): a drive that outlived its loop can tell */
  epoch: number;
}

/** the bar above the composer: its words and tone */
export function goalBarText(run: GoalRun, t: T): { tone: "running" | "good" | "warn"; text: string } {
  const tokens = run.state.tokens > 0 ? t("goal.bar.tokens", { n: compactTokens(run.state.tokens) }) : "";
  if (run.status === "ended") {
    if (run.reason === "passed") {
      const n = run.state.turns;
      return { tone: "good", text: [n === 1 ? t("goal.bar.reachedOne") : t("goal.bar.reached", { n }), tokens].filter(Boolean).join(" · ") };
    }
    const why = describeStop(run.reason ?? "error", run.state, t);
    return { tone: "warn", text: [t("goal.bar.stopped", { why }), tokens].filter(Boolean).join(" · ") };
  }
  const phase = run.lastCheck && run.lastCheck !== "passed" ? t("goal.bar.checkFailed") : t("goal.bar.working");
  return {
    tone: "running",
    text: [t("goal.bar.title"), t("goal.bar.attempt", { n: run.attempt, max: run.state.max }), phase, tokens].filter(Boolean).join(" · "),
  };
}

/** the chip's words while the loop is on: "Loop until the check passes · max 5" */
export const goalChipText = (run: Pick<GoalRun, "state">, t: T) => t("goal.chipOn", { n: run.state.max });

/** the state a finished check puts on the run's bar */
export const checkBarState = (c: CheckResult | null): CheckState | null => (c ? checkState(c) : null);
