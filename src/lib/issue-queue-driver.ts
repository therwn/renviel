import type { BranchCheck, FolderCheck, IssueSnapshot, Profile, Session } from "../api";
import type { StartResult } from "./automation-runner";
import type { AutomationRun, RunSpec } from "./automations";
import {
  backToWaiting,
  branchStem,
  checkMetaOf,
  decide,
  endQueue,
  finishItem,
  halt,
  issueMetaOf,
  markRunning,
  markStarting,
  newNonce,
  newQueue,
  ofTheProject,
  queuePrompt,
  runSpecFor,
  skipItem,
  skipReason,
  stopQueue,
  type QueuePlan,
  type QueueState,
  type QueueWorld,
  type SkipReason,
} from "./issue-queue";
import { newId } from "./workflows";

// Drives an issue queue: issue after issue, each one ONE run of the automation
// runner (automation-runner.ts — the unattended turn, its session, its time
// limit, its record in the inbox), so a queue is nothing the runner doesn't
// already do for a schedule. All decisions are issue-queue.ts's (`decide`,
// `skipReason`, `finishItem`…); this file reads the world, starts runs and waits
// for them.
//
// An issue's life: waiting → starting (the folder is checked, the issue is read
// again, the branch is looked for: all of it fresh, because the queue may have
// waited an hour for its turn) → either passed over for a reason of its own
// (closed, its text changed since the person ticked it or was never confirmed,
// its branch exists) or a
// run → finished / failed / usage limit / stopped. A usage limit or a failure
// stops the whole queue when the person asked for that; the account turning
// into one a person must drive, or the folder going away, always does.
//
// It lives in memory: a queue the app quit in the middle of is not resumed (an
// unattended turn is not something to start on its own after a restart; the
// runs that were going end as "interrupted" in the inbox, the rest are simply
// not started). Never an account switch, never a retry after a limit: that is
// the runner's rule, and nothing here changes it.

/** the backend calls the queue needs (the real ones are `api.*`) */
export interface QueueApi {
  /** who wrote each issue and the text, from GitHub; an issue GitHub doesn't find is left out */
  readIssues(workdir: string, numbers: number[], withText: boolean): Promise<IssueSnapshot[]>;
  branches(workdir: string, names: string[]): Promise<BranchCheck[]>;
  checkFolder(workdir: string): Promise<FolderCheck>;
  getSession(id: string): Promise<Session | null>;
}

/** what the queue needs of the automation runner (`AutomationRunner` has all of it) */
export interface QueueRunner {
  start(spec: RunSpec): StartResult;
  stop(runId: string): void;
  recordOnly(spec: RunSpec, status: "skipped" | "failed", reason: string): AutomationRun;
  annotate(runId: string, patch: { meta?: unknown }): void;
  /** unattended turns going right now, every source */
  runningCount(): number;
  subscribe(cb: () => void): () => void;
}

export interface QueueDeps {
  api: QueueApi;
  runner: QueueRunner;
  profiles(): Profile[];
  /** the account's permission asks before each action (a branch run would wait for an answer) */
  asks(p: Profile): boolean;
  now(): number;
  /** a queue ended: say how it went (a toast, a notification) */
  ended(q: QueueState): void;
  /** random parts, for tests */
  nonce?(): string;
  id?(): string;
}

export type StartQueue = { ok: true; queue: QueueState } | { ok: false; reason: "busy" | "empty" };

export class IssueQueueEngine {
  private queue: QueueState | null = null;
  private subs = new Set<() => void>();
  private unwatch: (() => void) | null = null;
  private stepping = false;
  private again = false;

  /** `deps` is read fresh on every use: it may change between renders */
  constructor(private deps: () => QueueDeps) {}

  /** the queue (a new object whenever something changed), null = none */
  snapshot = () => this.queue;
  subscribe = (cb: () => void) => {
    this.subs.add(cb);
    return () => void this.subs.delete(cb);
  };

  /** a queue that has started and not ended */
  get active(): boolean {
    return !!this.queue && !this.queue.ended;
  }

  private set(q: QueueState | null) {
    this.queue = q;
    this.subs.forEach((f) => f());
  }

  private apply(fn: (q: QueueState) => QueueState) {
    if (this.queue) this.set(fn(this.queue));
  }

  /** One queue at a time: the shared unattended turns are few. */
  start(plan: QueuePlan): StartQueue {
    if (this.active) return { ok: false, reason: "busy" };
    if (!plan.issues.length) return { ok: false, reason: "empty" };
    const d = this.deps();
    const q = newQueue(d.id?.() ?? newId(), plan, d.now());
    this.set(q);
    // another run ending (an automation giving a slot back) is a reason to look again
    this.unwatch?.();
    this.unwatch = d.runner.subscribe(() => this.kick());
    this.kick();
    return { ok: true, queue: q };
  }

  /** Stop: nothing new starts, the runs going are stopped, the queue ends when they have. */
  stop() {
    const q = this.queue;
    if (!q || q.ended) return;
    const d = this.deps();
    this.apply(stopQueue);
    for (const i of q.items) if (i.status === "running" && i.runId) d.runner.stop(i.runId);
    this.kick();
  }

  /** forget a queue that has ended (its card goes) */
  dismiss() {
    if (this.queue?.ended) this.set(null);
  }

  /** Look again: what is due, what can start. Cheap; the host calls it on a timer and on the window coming back. */
  kick() {
    if (this.stepping) {
      this.again = true;
      return;
    }
    this.stepping = true;
    try {
      do {
        this.again = false;
        this.step();
      } while (this.again);
    } finally {
      this.stepping = false;
    }
  }

  private step() {
    const q = this.queue;
    if (!q || q.ended) return;
    const d = this.deps();
    const w: QueueWorld = {
      profile: d.profiles().find((p) => p.id === q.plan.profileId),
      asks: d.asks,
      runningAll: d.runner.runningCount(),
    };
    for (const a of decide(q, w)) {
      if (a.kind === "halt") this.apply((s) => halt(s, a.why));
      else if (a.kind === "end") this.finish();
      else {
        this.apply((s) => markStarting(s, a.number));
        void this.launch(a.number);
      }
    }
  }

  private finish() {
    const d = this.deps();
    this.apply((q) => endQueue(q, d.now()));
    this.unwatch?.();
    this.unwatch = null;
    if (this.queue) d.ended(this.queue);
  }

  /** the queue, if this issue is still the one being made ready: a Stop or a halt may have come while it waited for an answer */
  private current(number: number): QueueState | null {
    const q = this.queue;
    const it = q?.items.find((i) => i.number === number);
    if (!q || q.ended || it?.status !== "starting") return null;
    if (q.halt) {
      // nothing new starts any more
      this.apply((s) => backToWaiting(s, number));
      this.kick();
      return null;
    }
    return q;
  }

  /** the issue's run ended (or it never became one): it takes its outcome, the queue looks again */
  private settle(number: number, run: Pick<AutomationRun, "status" | "reason">) {
    const d = this.deps();
    this.apply((q) => finishItem(q, number, run, d.now()));
    this.kick();
  }

  /** an issue passed over for a reason of its own: a row in the inbox, no run */
  private leave(number: number, why: SkipReason, spec: RunSpec) {
    const d = this.deps();
    d.runner.recordOnly(spec, "skipped", why);
    this.apply((q) => skipItem(q, number, why, d.now()));
    this.kick();
  }

  private async launch(number: number) {
    const d = this.deps();
    let q = this.current(number);
    if (!q) return;
    const item = q.items.find((i) => i.number === number)!;
    const { plan } = q;
    const spec = (prompt: string, project = false) => runSpecFor(q!, item, prompt, project);
    let res: StartResult;
    try {
      // the folder first: gone, or not a repository a branch can be cut from any more
      const f = await d.api.checkFolder(plan.workdir);
      if (!(q = this.current(number))) return;
      if (!f.exists || (plan.mode === "branch" && (!f.repo || !f.has_commit))) {
        this.apply((s) => backToWaiting(halt(s, "folder"), number));
        this.kick();
        return;
      }
      // the issue as it is right now: who wrote it, its text, its newest comments
      const [snap] = await d.api.readIssues(plan.workdir, [number], true);
      if (!(q = this.current(number))) return;
      if (!snap) return this.leave(number, "gone", spec(""));
      let taken = false;
      if (plan.mode === "branch") {
        const [b] = await d.api.branches(plan.workdir, [branchStem(item)]);
        if (!(q = this.current(number))) return;
        taken = !!b?.exists;
      }
      const why = skipReason(item, snap, plan.mode, taken);
      if (why) return this.leave(number, why, spec(""));
      const { prompt } = queuePrompt(snap, { mode: plan.mode, nonce: (d.nonce ?? newNonce)() });
      res = d.runner.start(spec(prompt, ofTheProject(snap.author_association)));
    } catch (e) {
      // GitHub or the folder couldn't be read: that issue failed (and says why in the inbox)
      const text = String(e instanceof Error ? e.message : e);
      d.runner.recordOnly(spec(""), "failed", text);
      return this.settle(number, { status: "failed", reason: text });
    }
    if (!res.ok) {
      // today's token cap for unattended work is used up: nothing more starts (what runs finishes)
      if (res.reason === "budget") {
        this.apply((s) => backToWaiting(halt(s, "budget"), number));
        this.kick();
        return;
      }
      // the shared turns were taken meanwhile (an automation): back in line, the runner's next change looks again
      this.apply((s) => backToWaiting(s, number));
      return;
    }
    const { run, done } = res;
    this.apply((s) => markRunning(s, number, run.id));
    this.kick();
    const final = await done;
    this.settle(number, final);
    void this.noteCheck(final);
  }

  /** A branch run that ended fine may have been checked (the project's check runs by itself after a turn):
   *  what it said goes next to the row. */
  private async noteCheck(run: AutomationRun) {
    if (run.mode !== "branch" || run.status !== "finished" || !run.session_id) return;
    const d = this.deps();
    try {
      const s = await d.api.getSession(run.session_id);
      const check = s ? checkMetaOf(s.messages) : null;
      const meta = issueMetaOf(run.meta);
      if (check && meta) d.runner.annotate(run.id, { meta: { ...meta, check } });
    } catch {
      /* the row just has no check on it */
    }
  }
}
