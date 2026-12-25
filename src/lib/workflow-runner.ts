import { useCallback, useRef, useState } from "react";
import type { Profile, Session } from "../api";
import type { I18nKey } from "../i18n";
import { accountName } from "./account-name";
import { overCap, stepUsage, type UsageEntry } from "./budgets";
import { turnErrorText } from "./turn-error";
import { fillPrompt, reviewSince, stepProblem, stepProfile, turnOutcome, Workflow, workflowProblem, WorkflowRun } from "./workflows";

// Drives workflow runs: one per session, step by step, through the same
// paths a person uses (switch account → send → wait for `done`; review =
// second opinion). A step that ends in an error or a usage limit pauses the
// run — never an automatic switch to get past a limit — and waits for
// Retry / Skip / Stop. Runs live in memory: a restart stops them (their
// turns are in the transcript anyway).

export interface RunnerDeps {
  getSession: (sid: string) => Promise<Session>;
  profiles: () => Profile[];
  /** switch the session's account now (handoff note owed to the next send) */
  switchTo: (sid: string, profileId: string) => Promise<void>;
  /** the composer's send path; false = it didn't go out */
  sendTo: (sid: string, text: string) => Promise<boolean>;
  /** a read-only review by `profileId` of `question` */
  review: (sid: string, profileId: string, question: string) => Promise<void>;
  /** resolves with `done`'s ok for `key` (a session id, or `<sid>::second`) */
  waitDone: (key: string) => { promise: Promise<boolean>; cancel: () => void };
  stopTurn: (key: string) => void;
  t: (k: I18nKey, v?: Record<string, string | number>) => string;
  onFinished?: (run: WorkflowRun) => void;
  onPaused?: (run: WorkflowRun, error: string) => void;
  /** token budgets (lib/budgets.ts); left out, nothing is counted or capped */
  budget?: WorkflowBudget;
  /** the run stopped by itself at its token cap */
  onBudgetStop?: (run: WorkflowRun) => void;
}

export interface WorkflowBudget {
  /** the workflow's cap per run (null = none) */
  cap(workflowId: string): number | null;
  /** today's cap for all unattended work is used up: a step nobody clicked waits */
  paused(): boolean;
  /** a daily cap for unattended work is set: a running step's tokens count toward it */
  daily(): boolean;
  /** a step ended: its tokens join the day's tally */
  record(e: UsageEntry): void;
  /** the session's running turn has used this many tokens so far (null = none runs) */
  runningTokens(sid: string): Promise<number | null>;
  setLive(key: string, tokens: number): void;
  clearLive(key: string): void;
}

/** how often a running step's tokens are read while the run has a cap or a daily cap is set */
export const WF_TOKEN_POLL_MS = 5_000;

const nowS = () => Math.floor(Date.now() / 1000);

export function useWorkflowRunner(deps: RunnerDeps) {
  const [runs, setRuns] = useState<Record<string, WorkflowRun>>({});
  const runsRef = useRef<Record<string, WorkflowRun>>({});
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const put = useCallback((sid: string, fn: (r: WorkflowRun) => WorkflowRun | null) => {
    const cur = runsRef.current[sid];
    if (!cur) return;
    const next = fn(cur);
    const all = { ...runsRef.current };
    if (next) all[sid] = next;
    else delete all[sid];
    runsRef.current = all;
    setRuns(all);
  }, []);

  const markStep = useCallback(
    (sid: string, i: number, patch: Partial<WorkflowRun["steps"][number]>) =>
      put(sid, (r) => ({ ...r, steps: r.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) })),
    [put]
  );

  const drive = useCallback(
    async (sid: string) => {
      const d = depsRef.current;
      // the first step of a drive is a person's click (Run, Retry, Skip); the ones after it go out by themselves
      let unattended = false;
      for (;;) {
        const run = runsRef.current[sid];
        if (!run || run.status !== "running") return;
        const i = run.step;
        if (i >= run.workflow.steps.length) {
          put(sid, (r) => ({ ...r, status: "done" }));
          d.onFinished?.(runsRef.current[sid]);
          return;
        }
        const step = run.workflow.steps[i];
        // today's cap for unattended work holds the next step; Retry (a person) sends it
        if (unattended && d.budget?.paused()) {
          markStep(sid, i, { status: "failed", ended: Date.now(), error: d.t("bud.wf.paused") });
          put(sid, (r) => ({ ...r, status: "paused" }));
          d.onPaused?.(runsRef.current[sid], d.t("bud.wf.paused"));
          return;
        }
        unattended = true;
        // what a step's turns used joins the day's tally whatever became of the
        // step or its card (a card dismissed while the turn ended: the tokens were
        // spent), and the run's count while the run is still this one
        let overBudget = false;
        const liveKey = `wf:${sid}`;
        const tally = (messages: Session["messages"], sinceSec: number) => {
          d.budget?.clearLive(liveKey);
          const use = stepUsage(messages, sinceSec, step.mode);
          const cur = runsRef.current[sid];
          const same = !!cur && cur.started === run.started;
          d.budget?.record({
            kind: "workflow",
            id: run.workflow.id,
            name: run.workflow.name,
            at: Date.now(),
            tokens: use.tokens,
            cost: use.cost,
            // one run however many steps it has
            run: !(same ? cur.counted : run.counted),
          });
          if (!same) return;
          const tokens = (cur.tokens ?? 0) + use.tokens;
          put(sid, (r) => ({ ...r, tokens, counted: true }));
          if (overCap(tokens, cur.cap)) overBudget = true;
        };
        /** the run reached its cap: the steps left are not sent, and it says why */
        const stopOnBudget = (ok: boolean) => {
          // a step the cap cut off didn't finish; one that reached it did
          markStep(sid, i, { status: ok ? "done" : "failed", ended: Date.now() });
          put(sid, (r) => ({ ...r, status: "stopped", endReason: "tokens" }));
          d.onBudgetStop?.(runsRef.current[sid]);
        };
        /** while a run step's turn goes, its tokens are read (the daily cap counts
         *  them): past the run's cap it is stopped. The cleanup lets go of the
         *  count however the wait ended. (A review step's turn isn't in the
         *  running-turns read: it counts when it ends.) */
        const watch = () => {
          const b = d.budget;
          if (!b || (run.cap == null && !b.daily())) return () => {};
          let on = true;
          let h: ReturnType<typeof setTimeout>;
          const poll = async () => {
            const n = await b.runningTokens(sid).catch(() => null);
            if (!on) return;
            if (n != null) {
              b.setLive(liveKey, n);
              if (overCap((runsRef.current[sid]?.tokens ?? 0) + n, run.cap)) {
                overBudget = true;
                d.stopTurn(sid);
                return;
              }
            }
            h = setTimeout(poll, WF_TOKEN_POLL_MS);
          };
          h = setTimeout(poll, WF_TOKEN_POLL_MS);
          return () => {
            on = false;
            clearTimeout(h);
            b.clearLive(liveKey);
          };
        };
        // still this run and not stopped: a Stop that lands while the step is
        // being set up (the session read, the account switch) must keep its
        // message from going out
        const live = () => runsRef.current[sid]?.status === "running" && runsRef.current[sid]?.started === run.started;
        const fail = (error: string) => {
          if (runsRef.current[sid]?.status !== "running") return;
          markStep(sid, i, { status: "failed", ended: Date.now(), error });
          put(sid, (r) => ({ ...r, status: "paused" }));
          d.onPaused?.(runsRef.current[sid], error);
        };
        let sess: Session;
        try {
          sess = await d.getSession(sid);
        } catch (e) {
          return fail(String(e));
        }
        const profiles = d.profiles();
        const current = profiles.find((p) => p.id === sess.profile_id) ?? null;
        const target = stepProfile(step, current, profiles);
        if (!target) return fail(d.t(step.mode === "review" ? "ws.wf.err.noReviewer" : "ws.wf.err.account"));
        // The account rules (no interactive-only account, one account per
        // provider, a reviewer with a read-only mode) are the Tasks panel's and
        // the editor's too; every way into a run meets them here, before the
        // first send, and each step meets them again when it comes up (an
        // account can change meanwhile). Nothing is sent to an account a
        // person must drive by hand.
        const problem = (i === 0 ? workflowProblem(run.workflow, current, profiles) : null) ?? stepProblem(step, target, run.accounts ?? [], profiles);
        if (problem) return fail(d.t(problem));
        put(sid, (r) => ({ ...r, accounts: r.accounts?.includes(target.id) ? r.accounts : [...(r.accounts ?? []), target.id] }));
        if (!live()) return;
        markStep(sid, i, { status: "running", started: Date.now(), ended: undefined, error: undefined, profile: accountName(target) });
        const prompt = fillPrompt(
          step.prompt,
          { task: run.task, previous: run.previous, previousReview: run.previousReview, mode: step.mode },
          d.t("ws.wf.reviewHeading"),
        );
        let answer: string;
        try {
          if (step.mode === "run") {
            if (target.id !== sess.profile_id) await d.switchTo(sid, target.id);
            if (!live()) return;
            const sentAt = nowS();
            const done = d.waitDone(sid);
            const sent = await d.sendTo(sid, prompt);
            if (!sent) {
              done.cancel();
              return fail(d.t("ws.wf.err.send"));
            }
            // stopped while it went out: the turn it started stops too
            if (!live()) {
              done.cancel();
              d.stopTurn(sid);
              return;
            }
            const unwatch = watch();
            const ok = await done.promise.finally(unwatch);
            // (counted even when a person stopped the run meanwhile: the tokens were spent)
            const after = (await d.getSession(sid)).messages;
            tally(after, sentAt);
            if (runsRef.current[sid]?.status !== "running") return;
            // its cap stopped it (or this step reached it): nothing more is sent
            if (overBudget && (!ok || i + 1 < run.workflow.steps.length)) return stopOnBudget(ok);
            const out = turnOutcome(after, sentAt);
            if (!out.ok) return fail(out.limit ? d.t("ws.wf.err.limit", { error: out.error }) : out.error ? turnErrorText(out.error, d.t) : d.t("ws.wf.err.noReply"));
            // A turn that did not end well and left no error row is one a
            // person stopped: its partial reply is not the step's answer, and
            // the next step must not be sent on their Stop. The run pauses
            // (Retry / Skip / Stop are the card's).
            if (!ok) return fail(d.t("ws.wf.err.stopped"));
            answer = out.reply;
          } else {
            if (!live()) return;
            const since = nowS();
            const done = d.waitDone(`${sid}::second`);
            try {
              await d.review(sid, target.id, prompt);
            } catch (e) {
              done.cancel();
              return fail(String(e));
            }
            if (!live()) {
              done.cancel();
              d.stopTurn(`${sid}::second`);
              return;
            }
            const ok = await done.promise;
            const after = (await d.getSession(sid)).messages;
            tally(after, since);
            if (runsRef.current[sid]?.status !== "running") return;
            if (overBudget && i + 1 < run.workflow.steps.length) return stopOnBudget(ok);
            const text = reviewSince(after, since);
            if (!ok || !text) return fail(text || d.t("ws.wf.err.noReply"));
            answer = text;
          }
        } catch (e) {
          return fail(String(e));
        }
        markStep(sid, i, { status: "done", ended: Date.now() });
        put(sid, (r) => ({ ...r, step: i + 1, previous: answer, previousReview: step.mode === "review" }));
      }
    },
    [markStep, put]
  );

  /** Starts `wf` on session `sid` with `task` as {{task}}. */
  const start = useCallback(
    (sid: string, wf: Workflow, task: string) => {
      const cur = runsRef.current[sid];
      if (cur && (cur.status === "running" || cur.status === "paused")) return false;
      const run: WorkflowRun = {
        sid,
        workflow: wf,
        task,
        step: 0,
        status: "running",
        steps: wf.steps.map(() => ({ status: "pending" as const })),
        previous: null,
        previousReview: false,
        started: Date.now(),
        tokens: 0,
        cap: depsRef.current.budget?.cap(wf.id) ?? null,
      };
      runsRef.current = { ...runsRef.current, [sid]: run };
      setRuns(runsRef.current);
      void drive(sid);
      return true;
    },
    [drive]
  );

  const stop = useCallback(
    (sid: string) => {
      const run = runsRef.current[sid];
      if (!run || run.status === "done" || run.status === "stopped") return;
      const i = run.step;
      const step = run.workflow.steps[i];
      const wasRunning = run.steps[i]?.status === "running";
      put(sid, (r) => ({
        ...r,
        status: "stopped",
        steps: r.steps.map((s, j) => (j === i && s.status === "running" ? { ...s, status: "failed", ended: Date.now(), error: undefined } : s)),
      }));
      if (wasRunning) depsRef.current.stopTurn(step?.mode === "review" ? `${sid}::second` : sid);
    },
    [put]
  );

  const retry = useCallback(
    (sid: string) => {
      const run = runsRef.current[sid];
      if (!run || run.status !== "paused") return;
      put(sid, (r) => ({ ...r, status: "running" }));
      void drive(sid);
    },
    [drive, put]
  );

  const skip = useCallback(
    (sid: string) => {
      const run = runsRef.current[sid];
      if (!run || run.status !== "paused") return;
      const i = run.step;
      put(sid, (r) => ({
        ...r,
        status: "running",
        step: i + 1,
        steps: r.steps.map((s, j) => (j === i ? { ...s, status: "skipped", ended: s.ended ?? Date.now() } : s)),
      }));
      void drive(sid);
    },
    [drive, put]
  );

  /** A finished / stopped run's card goes away. */
  const dismiss = useCallback((sid: string) => put(sid, () => null), [put]);

  /** whether the session's queue must wait (a run is sending on its own) */
  const busy = useCallback((sid: string) => runsRef.current[sid]?.status === "running", []);

  return { runs, start, stop, retry, skip, dismiss, busy };
}
