import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Profile, Session } from "../api";
import type { I18nKey } from "../i18n";
import { interactiveOnly } from "../providers";
import { turnCost } from "./pricing";
import {
  checkBarState,
  GOAL_BLOCK_KEY,
  goalBlock,
  goalFollowUp,
  loadPlan,
  newGoalState,
  nextGoalStep,
  normalizePlan,
  readTurn,
  savePlan,
  type GoalPlan,
  type GoalRun,
  type GoalStop,
} from "./goal-loop";

// Drives the goal loop: one per session, turn after turn, through the same
// paths a person uses (the composer's send, waiting for the turn's `done`) —
// the way the workflow runner and the usage-limit scheduler do. All decisions
// are `nextGoalStep`'s (lib/goal-loop.ts); this file only sends and waits.
//
// Life of a loop: ARMED (the chip is on, nothing sent) → the person's own
// request starts it (`personSends`; its `done` is registered BEFORE the send, so
// a fast turn can't be missed) → after each turn it reads the check and either
// asks again or ends with a reason. It ends too when the person presses Stop or
// types a message, when the session is deleted or its account changes. State
// lives in memory only: a restart ends a loop (the turns are in the transcript
// anyway). While it is on, the backend runs the session's check after every turn
// (`setForced`), whatever the project's `auto` says.
//
// The engine is a plain class (no React) so every path is tested with fake
// deps; `useGoalLoop` only gives it to a component.

export interface GoalDeps {
  getSession: (sid: string) => Promise<Session>;
  profiles: () => Profile[];
  /** the composer's send path; false = it didn't go out */
  sendTo: (sid: string, text: string) => Promise<boolean>;
  /** resolves with `done`'s ok for `key` (a session id) */
  waitDone: (key: string) => { promise: Promise<boolean>; cancel: () => void };
  stopTurn: (sid: string) => void;
  /** a turn (or a check run by hand) is in flight in the session */
  isRunning: (sid: string) => boolean;
  /** another automatic sender (a workflow) owns the session */
  otherBusy: (sid: string) => boolean;
  /** the project's check command for the session, null = none is set */
  checkFor: (s: Session) => string | null;
  /** the backend runs the session's check after every turn (rejects with `check:…` when it can't) */
  setForced: (sid: string, on: boolean) => Promise<void>;
  /** a window that (re)starts has no loop: nothing stays forced */
  clearForced: () => void;
  t: (k: I18nKey, v?: Record<string, string | number>) => string;
  /** a loop ended by itself (the check passed, a bound was reached…): say so */
  onEnded: (run: GoalRun) => void;
  /** a loop started, changed or ended (the queue dispatcher looks again) */
  onChange?: () => void;
  /** a turn of the loop ended and used this many tokens (the daily budget for
   *  unattended work counts them: lib/budgets.ts); `first` = the loop's first turn */
  onTurnTokens?: (sid: string, tokens: number, cost: number | null, first: boolean) => void;
}

/** the cost of the newest turn record (the one `readTurn` counted), null without a price */
function lastTurnCost(messages: Session["messages"]): number | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") return null;
    if (m.turn && !(m.role === "agent" && m.kind === "second")) return turnCost(m.turn, m.ts * 1000);
  }
  return null;
}

/** the loops the person's own doing ends leave no card behind */
const SILENT: GoalStop[] = ["stopped", "typed", "deleted"];

type Wait = { promise: Promise<boolean>; cancel: () => void };

/** `waitDone` whose cancel also wakes whoever awaits it (it resolves false), so
 *  a loop that ended while waiting doesn't stay suspended for ever */
function waitTurn(d: GoalDeps, sid: string): Wait {
  const w = d.waitDone(sid);
  let wake!: (ok: boolean) => void;
  const woken = new Promise<boolean>((r) => (wake = r));
  return {
    promise: Promise.race([w.promise, woken]),
    cancel: () => {
      w.cancel();
      wake(false);
    },
  };
}

export class GoalEngine {
  private runs: Record<string, GoalRun> = {};
  private listeners = new Set<() => void>();
  private waiting: Record<string, Wait> = {};
  private epochs = 0;

  /** `deps` is read fresh on every use: it may change between renders */
  constructor(private deps: () => GoalDeps) {}

  /** the loops, by session (a new object whenever something changed) */
  snapshot = () => this.runs;
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };

  private put(sid: string, fn: (r: GoalRun) => GoalRun | null) {
    const cur = this.runs[sid];
    if (!cur) return;
    const next = fn(cur);
    const all = { ...this.runs };
    if (next) all[sid] = next;
    else delete all[sid];
    this.runs = all;
    this.changed();
  }

  private changed() {
    this.listeners.forEach((l) => l());
    this.deps().onChange?.();
  }

  /** the loop lets go of the session: no waiting, no forced check */
  private release(sid: string): Promise<void> {
    this.waiting[sid]?.cancel();
    delete this.waiting[sid];
    // awaited by the next `arm` of the session: a late "off" must never land after its "on"
    const done = this.deps()
      .setForced(sid, false)
      .catch(() => {})
      .then(() => {
        if (this.releasing[sid] === done) delete this.releasing[sid];
      });
    this.releasing[sid] = done;
    return done;
  }
  private releasing: Record<string, Promise<void>> = {};

  /** the loop ends: with a card saying why, or silently when the person ended it */
  private end(sid: string, reason: GoalStop) {
    const run = this.runs[sid];
    if (!run || run.status === "ended") return;
    this.release(sid);
    const ended: GoalRun = { ...run, status: "ended", reason };
    this.put(sid, () => (SILENT.includes(reason) ? null : ended));
    if (!SILENT.includes(reason)) this.deps().onEnded(ended);
  }

  private async drive(sid: string, first: Wait, epoch: number) {
    let done = first;
    // (a loop that was stopped and started again in the meantime is not this one)
    const live = () => this.runs[sid]?.status === "running" && this.runs[sid].epoch === epoch;
    for (;;) {
      await done.promise;
      if (!live()) return;
      const d = this.deps();
      let sess: Session;
      try {
        sess = await d.getSession(sid);
      } catch {
        return this.end(sid, "deleted");
      }
      const run = this.runs[sid];
      if (!run || !live()) return;
      const profile = d.profiles().find((p) => p.id === sess.profile_id);
      // the loop never changes account: a person did, so it ends
      if (sess.profile_id !== run.profileId) return this.end(sid, "switched");
      const outcome = { ...readTurn(sess.messages), interactive: !profile || interactiveOnly(profile) };
      d.onTurnTokens?.(sid, outcome.tokens, lastTurnCost(sess.messages), run.state.turns === 0);
      const step = nextGoalStep(run.state, outcome);
      this.put(sid, (r) => ({ ...r, state: step.state, lastCheck: checkBarState(outcome.check) }));
      if (step.do === "stop") return this.end(sid, step.reason);
      // the follow-up, as a person would send it: its `done` is registered first
      const attempt = step.state.turns + 1;
      this.put(sid, (r) => ({ ...r, attempt }));
      done = waitTurn(d, sid);
      this.waiting[sid] = done;
      const sent = await d.sendTo(sid, goalFollowUp(step.check, attempt, run.state.max, d.t));
      if (!sent) {
        done.cancel();
        return this.end(sid, "send");
      }
    }
  }

  /** Turns the loop on for the session (nothing is sent yet). Resolves to null when it is on,
   *  else the words for why it can't be. */
  arm = async (s: Session): Promise<string | null> => {
    const d = this.deps();
    const sid = s.id;
    const cur = this.runs[sid];
    if (cur && cur.status !== "ended") return null;
    const profile = d.profiles().find((p) => p.id === s.profile_id);
    const command = d.checkFor(s);
    const block = goalBlock({ profile, hasCheck: !!command, running: d.isRunning(sid), workflowBusy: d.otherBusy(sid) });
    if (block) return d.t(GOAL_BLOCK_KEY[block]);
    try {
      // (a release still on its way finishes first)
      await this.releasing[sid];
      // the backend refuses too, in its own words (no check, an account for a person, a read-only mode)
      await d.setForced(sid, true);
    } catch (e) {
      const why = /check:(none|interactive|read-only|asks)/.exec(String(e))?.[1];
      const key: I18nKey | null =
        why === "none"
          ? "goal.err.noCheck"
          : why === "interactive"
            ? "goal.err.interactive"
            : why === "read-only"
              ? "goal.err.readOnly"
              : why === "asks"
                ? "goal.err.asks"
                : null;
      return key ? d.t(key) : d.t("goal.err.failed", { error: String(e) });
    }
    const run: GoalRun = {
      sid,
      status: "armed",
      state: newGoalState(loadPlan()),
      attempt: 0,
      lastCheck: null,
      profileId: s.profile_id,
      command: command ?? "",
      epoch: 0,
    };
    this.runs = { ...this.runs, [sid]: run };
    this.changed();
    return null;
  };

  /** The person's own message goes out (the composer, an edit, a retry, a queued one).
   *  Armed: it is the request that starts the loop — its `done` is registered here, before the send.
   *  Running: the person took over, the loop ends. A card left by an earlier loop goes. */
  personSends = (sid: string) => {
    const run = this.runs[sid];
    if (!run) return;
    if (run.status === "armed") {
      const done = waitTurn(this.deps(), sid);
      this.waiting[sid] = done;
      const epoch = ++this.epochs;
      this.put(sid, (r) => ({ ...r, status: "running", attempt: 1, state: newGoalState(r.state), epoch }));
      void this.drive(sid, done, epoch);
    } else if (run.status === "running") {
      this.end(sid, "typed");
    } else {
      this.put(sid, () => null);
    }
  };

  /** The person queued a message or steered one into a running turn: nothing
   *  goes out now. A running loop ends (a person took over); an ARMED one
   *  stays armed and starts with the queued message when the dispatcher sends
   *  it (registering the wait here let an unrelated
   *  turn's `done` start the loop, or ended it as "typed" on Compact and send). */
  personQueues = (sid: string) => {
    if (this.runs[sid]?.status === "running") this.end(sid, "typed");
  };

  /** the request that was to start the loop did not go out: the loop stays on, waiting for it */
  sendFailed = (sid: string) => {
    const run = this.runs[sid];
    if (run?.status !== "running" || run.state.turns !== 0 || run.attempt !== 1) return;
    this.waiting[sid]?.cancel();
    delete this.waiting[sid];
    this.put(sid, (r) => ({ ...r, status: "armed", attempt: 0 }));
  };

  /** the person pressed Stop in the composer (App stops the turn itself) */
  personStops = (sid: string) => {
    if (this.runs[sid]?.status === "running") this.end(sid, "stopped");
  };

  /** the bar's Stop: the loop and the turn (or check) in flight */
  stop = (sid: string) => {
    if (this.runs[sid]?.status !== "running") return;
    this.end(sid, "stopped");
    if (this.deps().isRunning(sid)) this.deps().stopTurn(sid);
  };

  /** turns an armed loop off, stops a running one, removes a finished one's card */
  dismiss = (sid: string) => {
    const run = this.runs[sid];
    if (!run) return;
    if (run.status === "running") return this.stop(sid);
    this.release(sid);
    this.put(sid, () => null);
  };

  /** the plan of an armed loop (max turns, token budget); remembered for the next one */
  setPlan = (sid: string, plan: Partial<GoalPlan>) => {
    const run = this.runs[sid];
    if (!run || run.status !== "armed") return;
    const p = normalizePlan({ ...run.state, ...plan });
    savePlan(p);
    this.put(sid, (r) => ({ ...r, state: newGoalState(p) }));
  };

  sessionDeleted = (sid: string) => this.end(sid, "deleted");

  /** the loop sends by itself right now: queued messages wait for it */
  busy = (sid: string) => this.runs[sid]?.status === "running";

  clearForced = () => this.deps().clearForced();
}

export function useGoalLoop(deps: GoalDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [engine] = useState(() => new GoalEngine(() => depsRef.current));
  const runs = useSyncExternalStore(engine.subscribe, engine.snapshot);
  // a window that (re)starts has no loop: nothing stays forced in the backend
  useEffect(() => {
    engine.clearForced();
  }, [engine]);
  return useMemo(
    () => ({
      runs,
      arm: engine.arm,
      dismiss: engine.dismiss,
      stop: engine.stop,
      setPlan: engine.setPlan,
      personSends: engine.personSends,
      personQueues: engine.personQueues,
      sendFailed: engine.sendFailed,
      personStops: engine.personStops,
      sessionDeleted: engine.sessionDeleted,
      busy: engine.busy,
    }),
    [runs, engine]
  );
}
