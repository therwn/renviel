import type { Profile, Session } from "../api";
import type { I18nKey } from "../i18n";
import { interactiveOnly } from "../providers";
import {
  automationBranch,
  automationProblem,
  automationTitle,
  dueAutomations,
  MAX_CONCURRENT,
  RUN_BUDGET_MS,
  runOutcome,
  specFor,
  STOP_GRACE_MS,
  summaryOf,
  trimRuns,
  type Automation,
  type AutomationMode,
  type AutomationRun,
  type Decision,
  type RunSpec,
} from "./automations";
import { newId } from "./workflows";
import { uniqueAccountName } from "./account-name";
import { dayState, localDay, overCap, taskUsedToday, usageOf, type BudgetPrefs, type Ledger, type UsageEntry } from "./budgets";

// Runs automations: the scheduler's decisions (automations.ts dueAutomations)
// and the executor of one run. A run is ONE turn in a session of its own: make
// the session (a git worktree on a new branch in "branch" mode), tell the
// backend the next send is nobody's typing, send the prompt through the same
// path a person's message takes, wait for `done` (30 minutes at most, then
// Stop), read how it went from the transcript and leave a record in the inbox.
// Never an account switch, never a retry after a usage limit, never a push,
// merge or pull request: the run just ends as what it was.
//
// `start(spec)` is the reusable door: whatever decides a run is due (a
// schedule, a person's "Run now", a queue of issues) hands it "a prompt, an
// account, a folder, a mode and a budget" and gets the result record in the
// same inbox. No React here: the hook (use-automations.ts) wires the timers
// and the app's send path, the tests give it fakes.

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** the inbox row that says the daily cap for unattended work was reached (one a day, `told` keeps it so) */
export const BUDGET_SOURCE = "budget";
/** how often a running run's tokens are read while budgets are on */
export const TOKEN_POLL_MS = 5_000;

/** Token budgets (lib/budgets.ts, lib/budget-store.ts): left out, nothing is counted or capped. */
export interface RunnerBudget {
  prefs(): BudgetPrefs;
  ledger(): Ledger;
  /** a run ended: its tokens join the day's tally */
  record(e: UsageEntry): void;
  /** whether `key` was said on `day` already (kept outside the inbox: Clear and
   *  the inbox's trim must not make the daily notice come back) */
  told(key: string, day: string): boolean;
  /** `key` is said for `day` */
  tell(key: string, day: string): void;
  /** tokens of a run still going (`clearLive` when it ends) */
  setLive(key: string, tokens: number): void;
  clearLive(key: string): void;
  /** tokens of every unattended run still going, this runner's and the workflows' */
  live(): number;
}

/** Sessions the runner made and is still running — the app's own "turn
 *  finished" notification stays quiet for them (the run says it itself). */
export const automationSessions = new Set<string>();
export const isAutomationSession = (id: string) => automationSessions.has(id);

/** the backend calls the runner needs (the real ones are `api.*`) */
export interface RunnerApi {
  createSession(profileId: string, workdir: string): Promise<Session>;
  createWorktreeSession(profileId: string, workdir: string, name: string): Promise<Session>;
  renameSession(id: string, title: string): Promise<unknown>;
  getSession(id: string): Promise<Session | null>;
  deleteSession(id: string, discard: boolean): Promise<void>;
  /** the backend's proof that the session's branch holds nothing (false on any doubt) */
  branchUntouched(id: string): Promise<boolean>;
  runningTurns(): Promise<{ session_id: string }[]>;
  /** declare the session's next send unattended; rejects when it must not run.
   *  `source` = who asked ("automation" = the person's own prompt; anything else
   *  is other people's text, whose MCP tools the backend does not pre-approve) */
  armTurn(sessionId: string, mode: AutomationMode, name: string, source: string): Promise<void>;
  saveRun(run: AutomationRun): Promise<void>;
  markRead(ids: string[]): Promise<void>;
  clearRuns(): Promise<void>;
  saveAutomation(a: Automation): Promise<Automation[]>;
  deleteAutomation(id: string): Promise<Automation[]>;
}

export interface RunnerDeps {
  api: RunnerApi;
  now(): number;
  /** the accounts, the sessions and the settings are loaded: before that an
   *  account would look gone */
  ready(): boolean;
  profiles(): Profile[];
  /** the account's permission asks before each action */
  asks(p: Profile): boolean;
  /** the composer's send path: false = it didn't go out */
  sendTo(sid: string, text: string): Promise<boolean>;
  /** the session is being sent to / dispatched to / driven by a workflow: a
   *  send of the runner's would race it (a session it just made never is) */
  busy(sid: string): boolean;
  /** resolves with `done`'s ok for the session; registered BEFORE the send */
  waitDone(key: string): { promise: Promise<boolean>; cancel: () => void };
  stopTurn(sid: string): void;
  /** a run made (or removed) a session: the list changed */
  sessionsChanged(): void;
  /** a run ended (finished, failed, hit a limit, was stopped) */
  finished(run: AutomationRun): void;
  t: Tr;
  lang(): string;
  /** the time zone schedules are read in (default: this machine's) */
  tz?: string;
  budget?: RunnerBudget;
}

export interface RunnerState {
  automations: Automation[];
  /** the inbox, newest first */
  runs: AutomationRun[];
  /** the inbox has been read from disk */
  loaded: boolean;
}

export type StartResult =
  | { ok: true; run: AutomationRun; done: Promise<AutomationRun> }
  /** `cap`: the unattended turns at once are used up; `same`: that source's run is still going;
   *  `budget`: today's token cap for unattended work is used up (a person's Run now isn't held) */
  | { ok: false; reason: "cap" | "same" | "budget" };

export type RunNowResult = StartResult | { ok: false; reason: "missing" } | { ok: false; reason: "problem"; problem: I18nKey };

interface Active {
  runId: string;
  sid: string | null;
  /** a person (or the app) asked it to stop */
  stopped: boolean;
  /** the wall-clock cap stopped it */
  timedOut: boolean;
  /** its token cap stopped it */
  overBudget: boolean;
  /** the run's token cap (null = none) */
  cap: number | null;
  /** tokens its turn has used so far (the running-turns read) */
  tokens: number;
  /** the prompt went out: the run's tokens count */
  sent: boolean;
  timers: Set<ReturnType<typeof setTimeout>>;
  /** the time limit: "run" until `stopAt`, then Stop was sent and the turn has
   *  until `killAt` to end ("stopping"), after that it is given up on */
  phase: "run" | "stopping" | "gone";
  stopAt: number;
  killAt: number | null;
  /** ends the wait: the turn's done, or the runner gave up on it */
  end?: (how: "done" | "giveup") => void;
  waiter?: { cancel: () => void };
}

const newActive = (runId: string, sid: string | null, cap: number | null = null): Active => ({
  runId,
  sid,
  stopped: false,
  timedOut: false,
  overBudget: false,
  cap,
  tokens: 0,
  sent: false,
  timers: new Set(),
  phase: "run",
  stopAt: Infinity,
  killAt: null,
});

const firstLine = (s: string, max = 300) => s.split("\n")[0].slice(0, max);

export class AutomationRunner {
  private state: RunnerState = { automations: [], runs: [], loaded: false };
  private subs = new Set<() => void>();
  private active = new Map<string, Active>();
  /** backend writes, one after another (a run's records must arrive in order) */
  private chain: Promise<unknown> = Promise.resolve();
  private ticking = false;
  private poller: ReturnType<typeof setTimeout> | null = null;

  constructor(private deps: () => RunnerDeps) {}

  /* ------------------------------------------------------------- the store */

  subscribe = (cb: () => void) => {
    this.subs.add(cb);
    return () => void this.subs.delete(cb);
  };

  getState = (): RunnerState => this.state;

  private setState(patch: Partial<RunnerState>) {
    this.state = { ...this.state, ...patch };
    this.subs.forEach((f) => f());
  }

  private persist(fn: () => Promise<unknown>) {
    this.chain = this.chain.then(fn).catch((e) => console.warn("automations:", e));
  }

  /** Automations as the settings / the backend hold them. A copy that is
   *  behind (the Settings window keeps the list it opened with) never moves a
   *  schedule's anchors back: those only grow. */
  setAutomations(list: Automation[]) {
    const mine = new Map(this.state.automations.map((a) => [a.id, a]));
    this.setState({
      automations: list.map((a) => {
        const m = mine.get(a.id);
        if (!m) return a;
        const last = Math.max(a.last_run_at ?? 0, m.last_run_at ?? 0);
        const armed = Math.max(a.armed_at ?? 0, m.armed_at ?? 0);
        return { ...a, last_run_at: last || null, armed_at: armed || null };
      }),
    });
  }

  loadRuns(runs: AutomationRun[]) {
    // what the UI made before the file was read stays
    const early = this.state.runs.filter((r) => !runs.some((x) => x.id === r.id));
    this.setState({ runs: trimRuns([...early, ...runs]), loaded: true });
  }

  private putRun(run: AutomationRun) {
    this.setState({ runs: trimRuns([run, ...this.state.runs.filter((r) => r.id !== run.id)]) });
    this.persist(() => this.deps().api.saveRun(run));
  }

  runningCount() {
    return this.state.runs.filter((r) => r.status === "running").length;
  }

  isRunning(runId: string) {
    return this.active.has(runId);
  }

  /* ----------------------------------------------------------- the inbox */

  markRead(ids: string[]) {
    const set = new Set(ids);
    this.setState({ runs: this.state.runs.map((r) => (set.has(r.id) ? { ...r, read: true } : r)) });
    this.persist(() => this.deps().api.markRead(ids));
  }

  markAllRead() {
    this.setState({ runs: this.state.runs.map((r) => ({ ...r, read: true })) });
    this.persist(() => this.deps().api.markRead([]));
  }

  /** every result goes; a run still going stays */
  clear() {
    this.setState({ runs: this.state.runs.filter((r) => r.status === "running") });
    this.persist(() => this.deps().api.clearRuns());
  }

  /* --------------------------------------------------- the saved automations */

  /** Saves (the backend refuses what must never run unattended) and returns
   *  the list as saved. */
  async saveAutomation(a: Automation): Promise<Automation[]> {
    const list = await this.deps().api.saveAutomation(a);
    this.setAutomations(list);
    return list;
  }

  async deleteAutomation(id: string): Promise<Automation[]> {
    const list = await this.deps().api.deleteAutomation(id);
    this.setAutomations(list);
    return list;
  }

  /* ------------------------------------------------------------ scheduling */

  /** What is due now, done: runs start, skips and misses are recorded. One
   *  tick at a time; nothing here waits for a run. */
  tick() {
    const clockNow = this.deps().now();
    for (const act of this.active.values()) this.enforce(act, clockNow);
    // a daily budget set while runs go: their tokens start being read
    if (this.active.size) this.watchTokens();
    if (this.ticking || !this.state.loaded || !this.deps().ready()) return;
    this.ticking = true;
    try {
      const d = this.deps();
      const now = d.now();
      const b = d.budget;
      const ledger = b?.ledger() ?? [];
      const decisions = dueAutomations(
        {
          automations: this.state.automations,
          runs: this.state.runs,
          profiles: d.profiles(),
          asks: d.asks,
          tz: d.tz,
          paused: this.paused(now),
          dayUsed: b ? (id) => taskUsedToday(ledger, id, now) : undefined,
        },
        now
      );
      for (const dec of decisions) this.apply(dec, now);
      this.noticeIfPaused(now);
    } finally {
      this.ticking = false;
    }
  }

  /** today's cap for all unattended work is used up and not lifted */
  paused(now = this.deps().now()): boolean {
    const b = this.deps().budget;
    return !!b && dayState(b.prefs(), b.ledger(), b.live(), now).paused;
  }

  /** The day the cap was reached says so once: a row in the inbox (the Tasks
   *  panel's line says it too, with "Lift for today"). */
  noticeIfPaused(now = this.deps().now()) {
    const d = this.deps();
    const b = d.budget;
    if (!b || !this.state.loaded) return;
    const st = dayState(b.prefs(), b.ledger(), b.live(), now);
    if (!st.paused) return;
    const day = localDay(now);
    if (b.told(BUDGET_SOURCE, day)) return;
    b.tell(BUDGET_SOURCE, day);
    this.putRun({
      id: newId(),
      source: BUDGET_SOURCE,
      source_id: day,
      name: d.t("bud.notice.name"),
      trigger: "schedule",
      status: "skipped",
      mode: "readonly",
      created_at: now,
      due_at: now,
      ended_at: now,
      reason: "daycap",
      tokens: st.used,
      read: false,
      meta: { cap: st.cap, used: st.used },
    });
  }

  private apply(dec: Decision, now: number) {
    const a = dec.automation;
    // in memory at once: the next tick must not see this slot as still due
    const bump = (patch: Partial<Automation>) =>
      this.setState({ automations: this.state.automations.map((x) => (x.id === a.id ? { ...x, ...patch } : x)) });
    if (dec.kind === "arm") {
      bump({ armed_at: now });
      this.persist(() => this.deps().api.saveAutomation({ ...a, armed_at: now }));
      return;
    }
    bump({ last_run_at: now });
    if (dec.kind === "run") {
      // (cannot be refused: the decision counted the cap and the overlap)
      if (!this.start(specFor(a, "schedule", now, dec.due_at)).ok) bump({ last_run_at: a.last_run_at });
      return;
    }
    const reason = dec.kind === "skip" ? dec.reason : "late";
    // a budget's skip is said once per task a day: the first slot it takes leaves
    // a row, the later ones that day only move the schedule on (a task every few
    // minutes would otherwise fill the inbox and push real results out)
    const b = this.deps().budget;
    const budgetSkip = reason === "daycap" || reason === "daybudget";
    if (budgetSkip && b) {
      const key = `${reason}:${a.id}`;
      const day = localDay(now);
      // (in memory only: the backend moves a schedule with a run's record; after a
      // reload the one slot that passed meanwhile is decided again, and is told already)
      if (b.told(key, day)) return;
      b.tell(key, day);
    }
    const p = this.deps().profiles().find((x) => x.id === a.profile_id);
    this.putRun({
      ...this.base(specFor(a, "schedule", now, dec.due_at), p, now),
      status: dec.kind === "skip" ? "skipped" : "missed",
      reason,
      ended_at: now,
      // the daily budget's own row (`noticeIfPaused`) is the one to read
      read: reason === "daycap",
    });
  }

  /** a person's "Run now" */
  runNow(automationId: string): RunNowResult {
    const d = this.deps();
    const a = this.state.automations.find((x) => x.id === automationId);
    if (!a) return { ok: false, reason: "missing" };
    const problem = automationProblem(a, d.profiles(), d.asks);
    if (problem) return { ok: false, reason: "problem", problem };
    const now = d.now();
    return this.start(specFor(a, "manual", now, now));
  }

  /* ------------------------------------------------------------- one run */

  private base(spec: RunSpec, p: Profile | undefined, now: number): AutomationRun {
    return {
      id: newId(),
      source: spec.source,
      source_id: spec.source_id,
      name: spec.name,
      trigger: spec.trigger,
      status: "running",
      mode: spec.mode,
      created_at: now,
      due_at: spec.due_at ?? now,
      profile_id: spec.profile_id,
      provider: p?.provider ?? null,
      account: p ? uniqueAccountName(p, this.deps().profiles()) : null,
      read: false,
      meta: spec.meta,
    };
  }

  /** Starts a run: its record exists (running) when this returns, the rest
   *  happens on its own; `done` resolves with the final record and never rejects. */
  start(spec: RunSpec): StartResult {
    const d = this.deps();
    if (this.runningCount() >= MAX_CONCURRENT) return { ok: false, reason: "cap" };
    // nothing unattended starts once today's cap is used up; a person's own Run now still does
    if (spec.trigger !== "manual" && this.paused()) {
      this.noticeIfPaused();
      return { ok: false, reason: "budget" };
    }
    if (this.state.runs.some((r) => r.status === "running" && r.source === spec.source && r.source_id === spec.source_id)) {
      return { ok: false, reason: "same" };
    }
    const now = d.now();
    const run = { ...this.base(spec, d.profiles().find((x) => x.id === spec.profile_id), now), started_at: now };
    this.putRun(run);
    const act = newActive(run.id, null, spec.token_cap ?? null);
    this.active.set(run.id, act);
    const done = this.execute(run, spec, act).catch((e) => this.finish(this.current(run.id) ?? run, { status: "failed", reason: String(e) }));
    return { ok: true, run, done };
  }

  /** Stop a run that is going (a wall-clock stop is the same call). */
  stop(runId: string) {
    const act = this.active.get(runId);
    if (!act) return;
    act.stopped = true;
    if (act.sid) this.deps().stopTurn(act.sid);
  }

  /** A row for something a source decided not to run, or could not even read
   *  (an issue passed over before it started): in the inbox at once, finished,
   *  with no session. It takes no slot and says nothing by itself (`finished`
   *  is not called): the source tells the person how its whole job went. */
  recordOnly(spec: RunSpec, status: "skipped" | "failed", reason: string): AutomationRun {
    const d = this.deps();
    const now = d.now();
    const run: AutomationRun = { ...this.base(spec, d.profiles().find((x) => x.id === spec.profile_id), now), status, reason, ended_at: now };
    this.putRun(run);
    return run;
  }

  /** What a source learned after its run ended and wants next to the row (its
   *  `meta`: the project's check said …). The row stays as it was otherwise. */
  annotate(runId: string, patch: Pick<Partial<AutomationRun>, "meta">) {
    const cur = this.current(runId);
    if (cur) this.putRun({ ...cur, ...patch });
  }

  private current(runId: string): AutomationRun | undefined {
    return this.state.runs.find((r) => r.id === runId);
  }

  /** a progress update to a run's record */
  private update(run: AutomationRun, patch: Partial<AutomationRun>): AutomationRun {
    const next = { ...(this.current(run.id) ?? run), ...patch };
    this.putRun(next);
    return next;
  }

  /** the run's last word: the record is final, its slot free, the app told */
  private finish(run: AutomationRun, patch: Partial<AutomationRun>): AutomationRun {
    const d = this.deps();
    const act = this.active.get(run.id);
    // what the run used: its turn record (conclude), else the last running read
    const used = act?.sent ? { tokens: patch.tokens ?? act.tokens, cost_usd: patch.cost_usd ?? null } : {};
    const next: AutomationRun = { ...(this.current(run.id) ?? run), ...patch, ...used, ended_at: d.now(), read: false };
    this.putRun(next);
    if (act) {
      act.timers.forEach((h) => clearTimeout(h));
      this.active.delete(run.id);
      if (act.sid) automationSessions.delete(act.sid);
      if (d.budget) {
        d.budget.clearLive(`auto:${run.id}`);
        if (act.sent) {
          const own = next.source === "automation";
          d.budget.record({
            kind: own ? "automation" : "queue",
            id: own ? next.source_id : "queue",
            name: own ? next.name : "",
            at: next.started_at ?? next.created_at,
            tokens: next.tokens ?? 0,
            cost: next.cost_usd ?? null,
          });
          this.noticeIfPaused();
        }
      }
    }
    if (next.status === "finished" || next.status === "failed" || next.status === "limit" || next.status === "stopped") d.finished(next);
    return next;
  }

  private async execute(run: AutomationRun, spec: RunSpec, act: Active): Promise<AutomationRun> {
    const d = this.deps();
    let cur = run;
    const p = d.profiles().find((x) => x.id === spec.profile_id);
    if (!p || !p.account_hint) return this.finish(cur, { status: "skipped", reason: "account" });
    if (interactiveOnly(p)) return this.finish(cur, { status: "skipped", reason: "interactive" });
    let sid: string | null = null;
    let sent = false;
    // anything that goes wrong before the prompt is out: the empty session goes too
    const abort = async (reason: string): Promise<AutomationRun> => {
      if (sid && !sent) {
        await d.api.deleteSession(sid, true).catch(() => {});
        d.sessionsChanged();
        return this.finish(cur, { status: "failed", reason, session_id: null, branch: null });
      }
      return this.finish(cur, { status: "failed", reason });
    };
    try {
      const s =
        spec.mode === "branch"
          ? await d.api.createWorktreeSession(spec.profile_id, spec.workdir, spec.branch ?? automationBranch(spec.name, d.now()))
          : await d.api.createSession(spec.profile_id, spec.workdir);
      sid = s.id;
      act.sid = sid;
      automationSessions.add(sid);
      cur = this.update(cur, { session_id: sid, branch: s.worktree?.branch ?? null });
      const title = spec.title ?? automationTitle(spec.name, d.now(), d.lang(), d.t("auto.session.prefix"));
      await d.api.renameSession(sid, title).catch(() => {});
      d.sessionsChanged();
      if (act.stopped) return await abort("stopped");
      if (d.busy(sid)) return await abort("busy");
      // the backend declares the next send unattended; it refuses what must never run on its own
      await d.api.armTurn(sid, spec.mode, spec.note_name ?? spec.name, spec.source);
      const waiter = d.waitDone(sid);
      const ok = await d.sendTo(sid, spec.prompt);
      if (!ok) {
        waiter.cancel();
        return await abort("send");
      }
      sent = true;
      act.sent = true;
      return await this.settle(cur, act, waiter, spec.budget_ms ?? RUN_BUDGET_MS);
    } catch (e) {
      return await abort(String(e instanceof Error ? e.message : e));
    }
  }

  /** Wait for the turn: its budget, then Stop, then a grace period before the
   *  runner gives up on it; after that read how it went. The two limits are
   *  timers AND checked by every tick against the clock: a Mac that sleeps
   *  stops the timers, the wall clock goes on. */
  private async settle(
    run: AutomationRun,
    act: Active,
    waiter: { promise: Promise<boolean>; cancel: () => void },
    budgetMs: number
  ): Promise<AutomationRun> {
    const d = this.deps();
    act.waiter = waiter;
    act.stopAt = d.now() + budgetMs;
    const ended = new Promise<"done" | "giveup">((resolve) => {
      act.end = resolve;
      void waiter.promise.then(() => resolve("done"));
    });
    act.timers.add(setTimeout(() => this.stopOnTime(act), Math.max(0, budgetMs)));
    this.watchTokens();
    const how = await ended;
    // stopped at its token budget and it didn't end in time: the budget is still why it ended
    if (how === "giveup") return this.finish(run, act.overBudget ? { status: "stopped", reason: "tokens" } : { status: "failed", reason: "giveup" });
    return this.conclude(run, act);
  }

  /** the budget is used up: Stop, and start counting the grace period */
  private stopOnTime(act: Active, why: "time" | "tokens" = "time") {
    if (act.phase !== "run" || !act.sid) return;
    const d = this.deps();
    act.phase = "stopping";
    if (why === "time") act.timedOut = true;
    else act.overBudget = true;
    act.killAt = d.now() + STOP_GRACE_MS;
    d.stopTurn(act.sid);
    act.timers.add(setTimeout(() => this.giveUp(act), STOP_GRACE_MS));
  }

  /** it didn't stop when asked: let go of it and kill it with a second stop */
  private giveUp(act: Active) {
    if (act.phase === "gone" || !act.sid) return;
    act.phase = "gone";
    act.waiter?.cancel();
    this.deps().stopTurn(act.sid);
    act.end?.("giveup");
  }

  /** the clock check behind both limits (the timers may have slept) */
  private enforce(act: Active, now: number) {
    if (act.phase === "run" && now >= act.stopAt) this.stopOnTime(act);
    else if (act.phase === "run" && overCap(act.tokens, act.cap)) this.stopOnTime(act, "tokens");
    else if (act.phase === "stopping" && act.killAt != null && now >= act.killAt) this.giveUp(act);
  }

  /** While runs go and a budget applies (a run's cap, the daily budget), their turns' tokens are read every few
   *  seconds (`running_turns`, what the Tasks panel shows): a run past its cap
   *  is stopped the way its time limit stops it, and the daily cap counts them. */
  private watchTokens() {
    const d = this.deps();
    if (!d.budget || this.poller) return;
    const live = () => [...this.active.values()].filter((a) => a.sid && a.sent && a.phase !== "gone");
    // nothing to watch for: no run has a cap and no daily budget is set
    const going = live();
    if (!going.length || (!going.some((a) => a.cap != null) && d.budget.prefs().dailyCap == null)) return;
    this.poller = setTimeout(async () => {
      this.poller = null;
      const turns = await d.api.runningTurns().catch(() => []);
      for (const act of live()) {
        const t = turns.find((x) => x.session_id === act.sid) as { tokens_in?: number; tokens_out?: number } | undefined;
        if (!t) continue;
        const n = (t.tokens_in ?? 0) + (t.tokens_out ?? 0);
        if (n > act.tokens) act.tokens = n;
        d.budget?.setLive(`auto:${act.runId}`, act.tokens);
        if (act.phase === "run" && overCap(act.tokens, act.cap)) this.stopOnTime(act, "tokens");
      }
      this.watchTokens();
    }, TOKEN_POLL_MS);
  }

  /** The result of a turn that has ended, read from its session. */
  private async conclude(run: AutomationRun, act: Active): Promise<AutomationRun> {
    const s = await this.deps().api.getSession(act.sid!).catch(() => null);
    const out = runOutcome(s?.messages ?? [], act.timedOut);
    // the session is the run's own: every turn record in it is the run's
    const use = usageOf(s?.messages ?? []);
    // a read-only run changes nothing: what the folder's diff shows then is somebody else's edit
    const note = {
      summary: summaryOf(out.reply) || null,
      files: run.mode === "readonly" ? 0 : out.files,
      tokens: Math.max(use.tokens, act.tokens),
      cost_usd: use.cost,
    };
    // what stopped it wins over a half-written reply
    if (act.timedOut) return this.finish(run, { ...note, status: "stopped", reason: "timeout" });
    if (act.overBudget) return this.finish(run, { ...note, status: "stopped", reason: "tokens" });
    if (act.stopped) return this.finish(run, { ...note, status: "stopped", reason: "stopped" });
    switch (out.status) {
      case "finished":
        // a branch run that changed nothing leaves nothing worth a checkout: its worktree and
        // untouched branch go (not forced: a dirty folder or a commit keeps them), so a daily
        // automation doesn't pile up one checkout a run. The record keeps the summary.
        // The run's own file count isn't proof (the checkpoint skips build folders and is 0 when
        // disabled), so the backend must confirm the branch is empty first.
        if (run.mode === "branch" && note.files === 0 && act.sid) {
          const api = this.deps().api;
          const sid = act.sid;
          const gone = await api
            .branchUntouched(sid)
            .then((empty) => (empty ? api.deleteSession(sid, false).then(() => true) : false))
            .catch(() => false);
          if (gone) {
            this.deps().sessionsChanged();
            return this.finish(run, { ...note, status: "finished", session_id: null, branch: null });
          }
        }
        return this.finish(run, { ...note, status: "finished" });
      case "limit":
        return this.finish(run, { ...note, status: "limit", reason: firstLine(out.error) });
      case "failed":
        return this.finish(run, { ...note, status: "failed", reason: out.error.slice(0, 600) });
      default:
        return this.finish(run, { ...note, status: "stopped", reason: "stopped" });
    }
  }

  /* ---------------------------------------------------------- after a reload */

  /** The window may have restarted mid-run (a reload, a webview that crashed):
   *  the turn goes on in the backend and this runner knows nothing of it. A run
   *  recorded as going and not driven here is taken over if its turn still
   *  runs, else its transcript tells how it ended. */
  async reconcile() {
    const d = this.deps();
    const orphans = this.state.runs.filter((r) => r.status === "running" && !this.active.has(r.id));
    if (!orphans.length) return;
    const live = new Set((await d.api.runningTurns().catch(() => [])).map((t) => t.session_id));
    // every live orphan's `done` is waited on first: concluding a dead one
    // awaits, and a live turn that ended meanwhile would leave its run
    // "running" to its budget's end, holding a slot
    const dead: [AutomationRun, ReturnType<typeof newActive>][] = [];
    for (const r of orphans) {
      const sid = r.session_id;
      if (!sid) {
        this.finish(r, { status: "failed", reason: "interrupted" });
        continue;
      }
      const owner = r.source === "automation" ? this.state.automations.find((a) => a.id === r.source_id) : undefined;
      const act = newActive(r.id, sid, owner?.token_cap ?? null);
      act.sent = true;
      this.active.set(r.id, act);
      automationSessions.add(sid);
      if (live.has(sid)) {
        const left = (r.started_at ?? r.created_at) + RUN_BUDGET_MS - d.now();
        void this.settle(r, act, d.waitDone(sid), left).catch(() => {});
      } else dead.push([r, act]);
    }
    for (const [r, act] of dead) await this.conclude(r, act);
  }
}
