import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMsg, Profile, Session } from "./api";
import { t as translate } from "./i18n";
import {
  AutomationRunner,
  automationSessions,
  BUDGET_SOURCE,
  isAutomationSession,
  TOKEN_POLL_MS,
  type RunnerApi,
  type RunnerBudget,
  type RunnerDeps,
} from "./lib/automation-runner";
import { addUsage, localDay, NO_PREFS, noticedOn, withNoticed, type BudgetPrefs, type Ledger, type UsageEntry } from "./lib/budgets";
import { RUN_BUDGET_MS, STOP_GRACE_MS, type Automation, type AutomationRun } from "./lib/automations";

// The runner against a fake app: a due automation becomes one turn in a
// session of its own, and every way it can end leaves one record in the inbox
// — without an account switch, a retry after a limit, or a run on an account
// a person must drive.

const iso = (s: string) => Date.parse(s);
const H = 3_600_000;
const SLOT = iso("2026-10-03T09:00:00Z");

const profile = (id: string, provider: Profile["provider"], hint: string | null = "me@x.dev"): Profile =>
  ({ id, provider, label: `${provider} ${id}`, account_hint: hint, created_at: 0 }) as Profile;

const auto = (over: Partial<Automation> = {}): Automation => ({
  id: "a1",
  name: "Morning check",
  prompt: "Check the dependencies.",
  profile_id: "codex",
  workdir: "/tmp/demo",
  schedule: { kind: "daily", time: "09:00" },
  mode: "readonly",
  enabled: true,
  armed_at: iso("2026-10-03T00:00:00Z"),
  ...over,
});

const msg = (role: string, kind: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ role, kind, text, ts: 0, ...extra }) as unknown as ChatMsg;

function world(opts: { now?: number; automations?: Automation[]; profiles?: Profile[]; tz?: string } = {}) {
  let now = opts.now ?? SLOT + 20_000;
  let ready = true;
  const busy = new Set<string>();
  const profiles = opts.profiles ?? [profile("codex", "codex"), profile("qwen", "opencode", "zai-coding-plan"), profile("claude", "claude")];
  const sessions = new Map<string, Session>();
  const waiters = new Map<string, (ok: boolean) => void>();
  const log = {
    created: [] as { profileId: string; workdir: string; branch?: string }[],
    renamed: [] as [string, string][],
    armed: [] as [string, string, string][],
    sources: [] as string[],
    sent: [] as [string, string][],
    stops: [] as string[],
    deleted: [] as [string, boolean][],
    saved: [] as AutomationRun[],
    finished: [] as AutomationRun[],
    changed: 0,
    order: [] as string[],
  };
  let n = 0;
  const make = (profileId: string, workdir: string, branch?: string): Session => {
    const id = `s${++n}`;
    const s = {
      id,
      title: "New session",
      workdir,
      profile_id: profileId,
      messages: [],
      handoffs: [],
      created_at: 0,
      updated_at: 0,
      worktree: branch ? { repo: workdir, branch: `renviel/${branch}`, base: "main" } : null,
    } as unknown as Session;
    sessions.set(id, s);
    return s;
  };
  const fail: Record<string, string | undefined> = {};
  const branch = { untouched: true };
  const api: RunnerApi = {
    createSession: vi.fn(async (profileId, workdir) => {
      log.order.push("create");
      log.created.push({ profileId, workdir });
      return make(profileId, workdir);
    }),
    createWorktreeSession: vi.fn(async (profileId, workdir, name) => {
      log.order.push("create");
      log.created.push({ profileId, workdir, branch: name });
      return make(profileId, workdir, name);
    }),
    renameSession: vi.fn(async (id, title) => {
      log.renamed.push([id, title]);
      sessions.get(id)!.title = title;
    }),
    getSession: vi.fn(async (id) => sessions.get(id) ?? null),
    deleteSession: vi.fn(async (id, discard) => {
      log.deleted.push([id, discard]);
      sessions.delete(id);
    }),
    branchUntouched: vi.fn(async () => branch.untouched),
    runningTurns: vi.fn(async () => [...waiters.keys()].map((session_id) => ({ session_id }))),
    armTurn: vi.fn(async (sid, mode, name, source) => {
      log.order.push("arm");
      if (fail.arm) throw fail.arm;
      log.armed.push([sid, mode, name]);
      log.sources.push(source);
    }),
    saveRun: vi.fn(async (run) => void log.saved.push(structuredClone(run))),
    markRead: vi.fn(async () => {}),
    clearRuns: vi.fn(async () => {}),
    saveAutomation: vi.fn(async (a) => [a]),
    deleteAutomation: vi.fn(async () => []),
  };
  const deps: RunnerDeps = {
    api,
    now: () => now,
    ready: () => ready,
    profiles: () => profiles,
    asks: () => false,
    busy: (sid) => busy.has(sid),
    sendTo: vi.fn(async (sid, text) => {
      log.order.push("send");
      if (fail.send) return false;
      log.sent.push([sid, text]);
      sessions.get(sid)!.messages.push(msg("user", "text", text));
      return true;
    }),
    waitDone: (key) => {
      let resolve!: (ok: boolean) => void;
      const promise = new Promise<boolean>((r) => (resolve = r));
      waiters.set(key, resolve);
      return { promise, cancel: () => void waiters.delete(key) };
    },
    stopTurn: (sid) => void log.stops.push(sid),
    sessionsChanged: () => void log.changed++,
    finished: (run) => void log.finished.push(run),
    t: (k, v) => translate("en", k, v),
    lang: () => "en",
    tz: opts.tz ?? "UTC",
  };
  const runner = new AutomationRunner(() => deps);
  runner.setAutomations(opts.automations ?? [auto()]);
  runner.loadRuns([]);
  return {
    runner,
    log,
    api,
    deps,
    sessions,
    fail,
    branch,
    setNow: (t: number) => (now = t),
    setReady: (r: boolean) => (ready = r),
    busy,
    /** the agent answers and the turn ends */
    answer(sid: string, ...rest: ChatMsg[]) {
      sessions.get(sid)!.messages.push(...rest);
      waiters.get(sid)?.(true);
      waiters.delete(sid);
    },
    state: () => runner.getState(),
    run: (id?: string) => (id ? runner.getState().runs.find((r) => r.id === id) : runner.getState().runs[0]),
  };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  automationSessions.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a scheduled run", () => {
  it("is one turn in a session of its own, sent after the backend was told nobody types it", async () => {
    const w = world();
    w.runner.tick();
    // the record exists the moment the tick returns
    expect(w.state().runs).toHaveLength(1);
    expect(w.run()).toMatchObject({ status: "running", trigger: "schedule", source: "automation", source_id: "a1", due_at: SLOT, mode: "readonly" });
    expect(w.state().automations[0].last_run_at).toBe(SLOT + 20_000);
    await flush();
    const sid = "s1";
    expect(w.log.created).toEqual([{ profileId: "codex", workdir: "/tmp/demo" }]);
    // (the person's own clock: this machine's zone)
    const at = new Date(SLOT + 20_000);
    const when = `${at.toLocaleDateString("en", { month: "short", day: "numeric" })}, ${at.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
    expect(w.log.renamed).toEqual([[sid, `Scheduled · Morning check · ${when}`]]);
    expect(w.log.changed).toBeGreaterThan(0);
    // armed first, then sent, once, with the prompt as written
    expect(w.log.order).toEqual(["create", "arm", "send"]);
    expect(w.log.armed).toEqual([[sid, "readonly", "Morning check"]]);
    // the person's own prompt: the backend keeps its MCP tools pre-approved
    expect(w.log.sources).toEqual(["automation"]);
    expect(w.log.sent).toEqual([[sid, "Check the dependencies."]]);
    expect(isAutomationSession(sid)).toBe(true);
    expect(w.run()).toMatchObject({ status: "running", session_id: sid, provider: "codex", account: "codex codex" });

    w.answer(
      sid,
      msg("tool", "Bash", "npm outdated"),
      msg("agent", "text", "## Outdated\nTwo packages have **major** updates.", {
        turn: { duration_ms: 1, steps: 1, files: [{ path: "a", status: "M", added: 1, removed: 0 }, { path: "b", status: "A", added: 3, removed: 0 }] },
      })
    );
    await flush();
    expect(w.run()).toMatchObject({ status: "finished", summary: "Outdated\nTwo packages have major updates.", read: false });
    expect(w.run()!.ended_at).toBeDefined();
    expect(w.log.finished).toHaveLength(1);
    expect(isAutomationSession(sid)).toBe(false);
    // what reached the backend: running, then the final record
    expect(w.log.saved.map((r) => r.status)).toEqual(["running", "running", "finished"]);
    expect(w.log.saved.at(-1)!.trigger).toBe("schedule");
    // nothing else to do until the next slot
    w.runner.tick();
    expect(w.state().runs).toHaveLength(1);
  });

  it("counts no changed files for a read-only run (the folder's diff then is somebody else's edit)", async () => {
    const w = world();
    w.runner.tick();
    await flush();
    const turn = { duration_ms: 1, steps: 1, files: [{ path: "a", status: "M", added: 1, removed: 0 }] };
    w.answer("s1", msg("agent", "text", "Looked.", { turn }));
    await flush();
    expect(w.run()).toMatchObject({ status: "finished", files: 0 });
  });

  it("works in a git worktree on its own branch in branch mode", async () => {
    const w = world({ automations: [auto({ mode: "branch" })] });
    w.runner.tick();
    await flush();
    expect(w.api.createSession).not.toHaveBeenCalled();
    expect(w.log.created).toHaveLength(1);
    expect(w.log.created[0].branch).toMatch(/^auto-morning-check-\d{4}-\d{4}$/);
    expect(w.log.armed[0][1]).toBe("branch");
    expect(w.run()!.branch).toMatch(/^renviel\/auto-morning-check-/);
    const turn = { duration_ms: 1, steps: 2, files: [{ path: "a", status: "M", added: 1, removed: 0 }, { path: "b", status: "A", added: 3, removed: 0 }] };
    w.answer("s1", msg("agent", "text", "Changed it.", { turn }));
    await flush();
    // the worktree is the run's own: every file the turn changed is its work
    expect(w.run()).toMatchObject({ status: "finished", files: 2, branch: expect.stringContaining("renviel/auto-") });
  });

  it("removes the session and branch of a branch run that changed nothing, but keeps one with files", async () => {
    const w = world({ automations: [auto({ mode: "branch" })] });
    w.runner.tick();
    await flush();
    const turn = { duration_ms: 1, steps: 1, files: [] };
    w.answer("s1", msg("agent", "text", "Nothing to do.", { turn }));
    await flush();
    // not forced: a dirty folder or a commit would keep the worktree
    expect(w.log.deleted).toEqual([["s1", false]]);
    expect(w.run()).toMatchObject({ status: "finished", files: 0, session_id: null, branch: null });
  });

  it("keeps the session and branch when the backend can't prove the branch is empty", async () => {
    const w = world({ automations: [auto({ mode: "branch" })] });
    w.branch.untouched = false;
    w.runner.tick();
    await flush();
    w.answer("s1", msg("agent", "text", "Built something.", { turn: { duration_ms: 1, steps: 1, files: [] } }));
    await flush();
    expect(w.log.deleted).toEqual([]);
    expect(w.run()).toMatchObject({ status: "finished", session_id: "s1" });
  });

  it("ends at a usage limit without switching, retrying or sending again", async () => {
    const w = world();
    w.runner.tick();
    await flush();
    w.answer("s1", msg("system", "usagelimit", "You've hit your usage limit. Try again at 5pm.\nMore text"));
    await flush();
    expect(w.run()).toMatchObject({ status: "limit", reason: "You've hit your usage limit. Try again at 5pm." });
    expect(w.log.sent).toHaveLength(1);
    expect(w.log.created).toHaveLength(1);
    expect(w.log.finished[0].status).toBe("limit");
    // the next tick, still the same slot: nothing starts again
    w.runner.tick();
    expect(w.state().runs).toHaveLength(1);
  });

  it("records a failure with the turn's own error", async () => {
    const w = world();
    w.runner.tick();
    await flush();
    w.answer("s1", msg("system", "error", "codex exited with code 1"));
    await flush();
    expect(w.run()).toMatchObject({ status: "failed", reason: "codex exited with code 1" });
  });

  it("ends as stopped when the turn ended with nothing, or a person stopped it", async () => {
    const w = world();
    w.runner.tick();
    await flush();
    w.answer("s1");
    await flush();
    expect(w.run()).toMatchObject({ status: "stopped", reason: "stopped" });

    const x = world();
    x.runner.tick();
    await flush();
    x.runner.stop(x.run()!.id);
    expect(x.log.stops).toEqual(["s1"]);
    // a half-written reply doesn't make a stopped run a finished one
    x.answer("s1", msg("agent", "text", "half an answ"));
    await flush();
    expect(x.run()).toMatchObject({ status: "stopped", reason: "stopped", summary: "half an answ" });
  });
});

describe("what never starts", () => {
  it("skips an account a person must drive, and creates nothing", async () => {
    const w = world({ automations: [auto({ profile_id: "qwen" })] });
    w.runner.tick();
    await flush();
    expect(w.run()).toMatchObject({ status: "skipped", reason: "interactive", trigger: "schedule", read: false });
    expect(w.log.created).toEqual([]);
    expect(w.log.armed).toEqual([]);
    expect(w.log.finished).toEqual([]);
    expect(w.log.saved).toHaveLength(1);
    // the slot is settled: it doesn't come back every tick
    w.runner.tick();
    expect(w.state().runs).toHaveLength(1);
    // and a person's Run now is refused with the reason
    expect(w.runner.runNow("a1")).toEqual({ ok: false, reason: "problem", problem: "auto.err.interactive" });
  });

  it("skips an account that is gone or signed out", async () => {
    const w = world({ automations: [auto({ profile_id: "removed" })] });
    w.runner.tick();
    expect(w.run()).toMatchObject({ status: "skipped", reason: "account" });
    const x = world({ automations: [auto({ profile_id: "out" })], profiles: [profile("out", "codex", null)] });
    x.runner.tick();
    expect(x.run()).toMatchObject({ status: "skipped", reason: "account" });
  });

  it("skips a due run whose previous run is still going", async () => {
    const w = world();
    const first = w.runner.runNow("a1");
    expect(first.ok).toBe(true);
    await flush();
    w.runner.tick();
    expect(w.state().runs.map((r) => `${r.trigger}:${r.status}`).sort()).toEqual(["manual:running", "schedule:skipped"]);
    const skipped = w.state().runs.find((r) => r.status === "skipped")!;
    expect(skipped.reason).toBe("overlap");
    expect(w.log.created).toHaveLength(1);
  });

  it("holds the cap of two at once and starts the third when one has ended", async () => {
    const w = world({ automations: [auto({ id: "a1" }), auto({ id: "a2", name: "Second" }), auto({ id: "a3", name: "Third" })] });
    w.runner.tick();
    // two start, the third stays due
    expect(w.state().runs.filter((r) => r.status === "running").map((r) => r.source_id).sort()).toEqual(["a1", "a2"]);
    await flush();
    w.runner.tick();
    expect(w.state().runs).toHaveLength(2);
    w.answer("s1", msg("agent", "text", "done"));
    await flush();
    w.runner.tick();
    await flush();
    expect(w.state().runs.filter((r) => r.source_id === "a3")).toHaveLength(1);
    // a manual run is held by the same cap
    const x = world();
    x.runner.start({ source: "issue", source_id: "o/r#1", name: "One", prompt: "p", profile_id: "codex", workdir: "/w", mode: "readonly", trigger: "queue" });
    x.runner.start({ source: "issue", source_id: "o/r#2", name: "Two", prompt: "p", profile_id: "codex", workdir: "/w", mode: "readonly", trigger: "queue" });
    expect(x.runner.runNow("a1")).toEqual({ ok: false, reason: "cap" });
  });

  it("records a run that is more than 12 hours late as missed, once", async () => {
    const w = world({ now: SLOT + 13 * H });
    w.runner.tick();
    expect(w.state().runs).toHaveLength(1);
    expect(w.run()).toMatchObject({ status: "missed", reason: "late", due_at: SLOT, trigger: "schedule" });
    expect(w.log.created).toEqual([]);
    w.runner.tick();
    expect(w.state().runs).toHaveLength(1);
    // less than 12 hours late (Renviel was closed): it just runs, once
    const x = world({ now: SLOT + 11 * H });
    x.runner.tick();
    expect(x.run()).toMatchObject({ status: "running", due_at: SLOT });
  });

  it("waits until the accounts and sessions are loaded: an account would look gone", () => {
    const w = world();
    w.setReady(false);
    w.runner.tick();
    expect(w.state().runs).toEqual([]);
    w.setReady(true);
    w.runner.tick();
    expect(w.state().runs).toHaveLength(1);
  });

  it("never touches a disabled automation, and arms one that was never armed", async () => {
    const w = world({ automations: [auto({ enabled: false })] });
    w.runner.tick();
    expect(w.state().runs).toEqual([]);
    const x = world({ automations: [auto({ armed_at: null })] });
    x.runner.tick();
    expect(x.state().runs).toEqual([]);
    expect(x.state().automations[0].armed_at).toBe(SLOT + 20_000);
    await flush();
    expect(x.api.saveAutomation).toHaveBeenCalledTimes(1);
  });
});

describe("a run that can't start", () => {
  it("ends with the backend's own words when it refuses to arm, and the empty session goes", async () => {
    const w = world();
    w.fail.arm = "this account is for personal interactive use only";
    w.runner.tick();
    await flush();
    expect(w.run()).toMatchObject({ status: "failed", reason: "this account is for personal interactive use only", session_id: null });
    expect(w.log.sent).toEqual([]);
    expect(w.log.deleted).toEqual([["s1", true]]);
    expect(w.log.finished).toHaveLength(1);
    expect(isAutomationSession("s1")).toBe(false);
  });

  it("ends as failed when the prompt didn't go out", async () => {
    const w = world();
    w.fail.send = "x";
    w.runner.tick();
    await flush();
    expect(w.run()).toMatchObject({ status: "failed", reason: "send", session_id: null });
    expect(w.log.deleted).toEqual([["s1", true]]);
  });

  it("doesn't send into a session something else is sending to (the queue, a workflow)", async () => {
    const w = world();
    // (a session the runner just made never is; the guard is for the day one is)
    w.busy.add("s1");
    w.runner.tick();
    await flush();
    expect(w.run()).toMatchObject({ status: "failed", reason: "busy", session_id: null });
    expect(w.log.armed).toEqual([]);
    expect(w.log.sent).toEqual([]);
    expect(w.log.deleted).toEqual([["s1", true]]);
  });

  it("ends as failed when the session can't be made (a missing folder)", async () => {
    const w = world();
    (w.api.createSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce("workdir does not exist");
    w.runner.tick();
    await flush();
    expect(w.run()).toMatchObject({ status: "failed", reason: "workdir does not exist" });
    expect(w.log.deleted).toEqual([]);
  });
});

describe("the time limit", () => {
  it("stops a run at 30 minutes and records it as stopped", async () => {
    const w = world();
    w.runner.tick();
    await flush();
    await vi.advanceTimersByTimeAsync(RUN_BUDGET_MS - 1);
    expect(w.log.stops).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.log.stops).toEqual(["s1"]);
    // the CLI ends, with whatever it had written
    w.answer("s1", msg("agent", "text", "partial findings"));
    await flush();
    expect(w.run()).toMatchObject({ status: "stopped", reason: "timeout", summary: "partial findings" });
    expect(w.log.finished[0].reason).toBe("timeout");
  });

  it("gives up on a turn that doesn't stop, kills it with a second stop and frees the slot", async () => {
    const w = world();
    w.runner.tick();
    await flush();
    await vi.advanceTimersByTimeAsync(RUN_BUDGET_MS);
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    expect(w.run()).toMatchObject({ status: "failed", reason: "giveup" });
    expect(w.log.stops).toEqual(["s1", "s1"]);
    expect(w.runner.runningCount()).toBe(0);
  });

  it("also holds it by the clock: a Mac that slept stopped the timers, the next tick enforces both limits", async () => {
    const w = world();
    w.runner.tick();
    await flush();
    const start = SLOT + 20_000;
    w.setNow(start + RUN_BUDGET_MS - 1);
    w.runner.tick();
    expect(w.log.stops).toEqual([]);
    w.setNow(start + RUN_BUDGET_MS + 5_000);
    w.runner.tick();
    expect(w.log.stops).toEqual(["s1"]);
    // asked once, not on every tick; not given up on before the grace period is over
    w.setNow(start + RUN_BUDGET_MS + 5_000 + STOP_GRACE_MS - 1);
    w.runner.tick();
    expect(w.log.stops).toEqual(["s1"]);
    expect(w.run()!.status).toBe("running");
    w.setNow(start + RUN_BUDGET_MS + 5_000 + STOP_GRACE_MS);
    w.runner.tick();
    await flush();
    expect(w.run()).toMatchObject({ status: "failed", reason: "giveup" });
    expect(w.log.stops).toEqual(["s1", "s1"]);
    expect(w.runner.runningCount()).toBe(0);
  });

  it("takes a budget from whoever asks for the run", async () => {
    const w = world();
    const r = w.runner.start({ source: "issue", source_id: "o/r#1", name: "One", prompt: "p", profile_id: "codex", workdir: "/w", mode: "readonly", trigger: "queue", budget_ms: 60_000 });
    expect(r.ok).toBe(true);
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.log.stops).toEqual(["s1"]);
  });
});

describe("Run now and the door other sources use", () => {
  it("is a person starting it: a manual record that doesn't move the schedule", async () => {
    const w = world({ now: SLOT - 3 * H });
    const r = w.runner.runNow("a1");
    expect(r.ok && r.run).toMatchObject({ trigger: "manual", status: "running" });
    expect(w.state().automations[0].last_run_at ?? null).toBeNull();
    await flush();
    w.answer("s1", msg("agent", "text", "ok"));
    const done = r.ok ? await r.done : null;
    expect(done?.status).toBe("finished");
    // saved as a manual run: the backend leaves the automation's schedule alone for it
    expect(w.log.saved.every((x) => x.trigger === "manual")).toBe(true);
  });

  it("refuses a second run of the same source while one is going", async () => {
    const w = world();
    expect(w.runner.runNow("a1").ok).toBe(true);
    expect(w.runner.runNow("a1")).toEqual({ ok: false, reason: "same" });
    expect(w.runner.runNow("nope")).toEqual({ ok: false, reason: "missing" });
  });

  it("starts a run for any source: a prompt, an account, a folder, a mode, a budget", async () => {
    const w = world();
    const r = w.runner.start({
      source: "issue",
      source_id: "owner/repo#231",
      name: "#231 Fix the PKCE check",
      prompt: "Work on issue 231.",
      profile_id: "claude",
      workdir: "/repo",
      mode: "branch",
      branch: "issue-231-fix-the-pkce-check",
      title: "#231 Fix the PKCE check",
      trigger: "queue",
      meta: { issue: 231 },
    });
    expect(r.ok).toBe(true);
    await flush();
    expect(w.log.created).toEqual([{ profileId: "claude", workdir: "/repo", branch: "issue-231-fix-the-pkce-check" }]);
    expect(w.log.renamed[0][1]).toBe("#231 Fix the PKCE check");
    expect(w.log.sent[0][1]).toBe("Work on issue 231.");
    w.answer("s1", msg("agent", "text", "Fixed."));
    const done = r.ok ? await r.done : null;
    expect(done).toMatchObject({ source: "issue", source_id: "owner/repo#231", status: "finished", meta: { issue: 231 }, trigger: "queue" });
    // a queue's run doesn't touch any automation's schedule
    expect(w.state().automations[0].last_run_at ?? null).toBeNull();
  });
});

describe("the inbox", () => {
  it("marks rows read and clears the results, keeping a run that is going", async () => {
    const w = world();
    w.runner.runNow("a1");
    await flush();
    w.answer("s1", msg("agent", "text", "ok"));
    await flush();
    const id = w.run()!.id;
    expect(w.run(id)!.read).toBe(false);
    w.runner.markRead([id]);
    expect(w.run(id)!.read).toBe(true);
    await flush();
    expect(w.api.markRead).toHaveBeenCalledWith([id]);
    w.runner.markAllRead();
    await flush();
    expect(w.api.markRead).toHaveBeenLastCalledWith([]);
    w.runner.start({ source: "issue", source_id: "x", name: "going", prompt: "p", profile_id: "codex", workdir: "/w", mode: "readonly", trigger: "queue" });
    w.runner.clear();
    expect(w.state().runs.map((r) => r.status)).toEqual(["running"]);
    await flush();
    expect(w.api.clearRuns).toHaveBeenCalled();
  });

  it("never lets a copy that is behind move a schedule's anchors back", () => {
    const w = world({ automations: [] });
    w.runner.setAutomations([auto({ last_run_at: 5_000, armed_at: 3_000 })]);
    w.runner.setAutomations([auto({ last_run_at: 1_000, armed_at: 2_000 }), auto({ id: "new", last_run_at: 7 })]);
    const [a, b] = w.state().automations;
    expect([a.last_run_at, a.armed_at, b.id, b.last_run_at]).toEqual([5_000, 3_000, "new", 7]);
    // a delete is a delete
    w.runner.setAutomations([]);
    expect(w.state().automations).toEqual([]);
  });

  it("keeps a record the UI made before the file was read", () => {
    const w = world();
    w.runner.loadRuns([]);
    w.runner.runNow("a1");
    const mine = w.run()!;
    w.runner.loadRuns([{ ...mine, id: "old", status: "finished", created_at: 1 }]);
    expect(w.state().runs.map((r) => r.id)).toEqual([mine.id, "old"]);
  });
});

describe("after the window restarted", () => {
  const orphan = (over: Partial<AutomationRun> = {}): AutomationRun => ({
    id: "r-old",
    source: "automation",
    source_id: "a1",
    name: "Morning check",
    trigger: "schedule",
    status: "running",
    mode: "readonly",
    created_at: SLOT,
    due_at: SLOT,
    started_at: SLOT,
    session_id: "s-old",
    read: false,
    ...over,
  });

  it("takes over a turn that still runs and finishes the record when it ends", async () => {
    const w = world({ now: SLOT + 60_000 });
    w.sessions.set("s-old", { id: "s-old", messages: [msg("user", "text", "p")] } as unknown as Session);
    // the backend says it is still running (a waiter registered for it, as the real list would show)
    (w.api.runningTurns as ReturnType<typeof vi.fn>).mockResolvedValue([{ session_id: "s-old" }]);
    w.runner.loadRuns([orphan()]);
    await w.runner.reconcile();
    expect(w.run()!.status).toBe("running");
    expect(isAutomationSession("s-old")).toBe(true);
    w.answer("s-old", msg("agent", "text", "late answer"));
    await flush();
    expect(w.run()).toMatchObject({ status: "finished", summary: "late answer" });
  });

  it("reads the transcript of a turn that ended while the window was away", async () => {
    const w = world({ now: SLOT + 60_000 });
    w.sessions.set("s-old", { id: "s-old", messages: [msg("user", "text", "p"), msg("agent", "text", "it was done")] } as unknown as Session);
    w.runner.loadRuns([orphan()]);
    await w.runner.reconcile();
    expect(w.run()).toMatchObject({ status: "finished", summary: "it was done" });
    expect(w.log.finished).toHaveLength(1);
  });

  it("waits on a live turn before reading a dead one's transcript", async () => {
    const w = world({ now: SLOT + 60_000 });
    w.sessions.set("s-dead", { id: "s-dead", messages: [msg("user", "text", "p"), msg("agent", "text", "done before")] } as unknown as Session);
    w.sessions.set("s-live", { id: "s-live", messages: [msg("user", "text", "p")] } as unknown as Session);
    (w.api.runningTurns as ReturnType<typeof vi.fn>).mockResolvedValue([{ session_id: "s-live" }]);
    // the dead one's transcript is slow to read
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const get = w.api.getSession as ReturnType<typeof vi.fn>;
    const real = get.getMockImplementation() as (id: string) => Promise<Session | null>;
    get.mockImplementation(async (id: string) => {
      if (id === "s-dead") await slow;
      return real(id);
    });
    w.runner.loadRuns([orphan({ id: "r-dead", session_id: "s-dead" }), orphan({ id: "r-live", session_id: "s-live" })]);
    const done = w.runner.reconcile();
    await flush();
    // the live turn ends while the dead one is still being read
    w.answer("s-live", msg("agent", "text", "live answer"));
    release();
    await done;
    await flush();
    expect(w.run("r-live")).toMatchObject({ status: "finished", summary: "live answer" });
    expect(w.run("r-dead")).toMatchObject({ status: "finished", summary: "done before" });
  });

  it("ends a run that never got a session as interrupted", async () => {
    const w = world();
    w.runner.loadRuns([orphan({ session_id: null })]);
    await w.runner.reconcile();
    expect(w.run()).toMatchObject({ status: "failed", reason: "interrupted" });
  });
});

/* ------------------------------------------------------ token budgets */

function fakeBudget(prefs: Partial<BudgetPrefs> = {}, ledger: Ledger = []) {
  const b = { prefs: { ...NO_PREFS, ...prefs }, ledger: [...ledger], live: new Map<string, number>(), records: [] as UsageEntry[] };
  const api: RunnerBudget = {
    prefs: () => b.prefs,
    ledger: () => b.ledger,
    record: (e) => {
      b.records.push(e);
      b.ledger = addUsage(b.ledger, e, e.at);
    },
    told: (k, d) => noticedOn(b.prefs, k, d),
    tell: (k, d) => void (b.prefs = withNoticed(b.prefs, k, d)),
    setLive: (k, n) => void b.live.set(k, n),
    clearLive: (k) => void b.live.delete(k),
    live: () => [...b.live.values()].reduce((x, y) => x + y, 0),
  };
  return { b, api };
}

const TODAY = localDay(SLOT);
const turnTokens = (tokens_in: number, tokens_out: number) => ({ duration_ms: 1, steps: 1, tokens_in, tokens_out });

describe("token budgets", () => {
  it("stops a run past its token budget the way the time limit does, and says why", async () => {
    const w = world({ automations: [auto({ token_cap: 100_000 })] });
    const { b, api } = fakeBudget();
    w.deps.budget = api;
    const turns = w.api.runningTurns as ReturnType<typeof vi.fn>;
    turns.mockResolvedValue([{ session_id: "s1", tokens_in: 60_000, tokens_out: 1_000 }]);
    w.runner.tick();
    await flush();
    await vi.advanceTimersByTimeAsync(TOKEN_POLL_MS);
    // under the budget: it goes on, and the daily count sees it
    expect(w.log.stops).toEqual([]);
    expect(b.live.get(`auto:${w.run()!.id}`)).toBe(61_000);
    turns.mockResolvedValue([{ session_id: "s1", tokens_in: 99_000, tokens_out: 2_000 }]);
    await vi.advanceTimersByTimeAsync(TOKEN_POLL_MS);
    expect(w.log.stops).toEqual(["s1"]);
    // asked once
    await vi.advanceTimersByTimeAsync(TOKEN_POLL_MS * 2);
    expect(w.log.stops).toEqual(["s1"]);
    w.answer("s1", msg("agent", "text", "partial", { turn: turnTokens(103_000, 2_100) }));
    await flush();
    expect(w.run()).toMatchObject({ status: "stopped", reason: "tokens", tokens: 105_100, summary: "partial" });
    expect(w.log.finished[0].reason).toBe("tokens");
    // its tokens are in the day's tally, under the task; nothing is left counted as running
    expect(b.records).toEqual([{ kind: "automation", id: "a1", name: "Morning check", at: SLOT + 20_000, tokens: 105_100, cost: null }]);
    expect(b.live.size).toBe(0);
  });

  it("would also stop it on the next tick (a timer that slept)", async () => {
    const w = world({ automations: [auto({ token_cap: 50_000 })] });
    w.deps.budget = fakeBudget().api;
    (w.api.runningTurns as ReturnType<typeof vi.fn>).mockResolvedValue([{ session_id: "s1", tokens_in: 80_000, tokens_out: 0 }]);
    w.runner.tick();
    await flush();
    await vi.advanceTimersByTimeAsync(TOKEN_POLL_MS);
    expect(w.log.stops).toEqual(["s1"]);
    // the grace period of the time limit applies: it doesn't stop, it is given up on,
    // and the row still says the token budget is why it ended
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    expect(w.run()).toMatchObject({ status: "stopped", reason: "tokens", tokens: 80_000 });
  });

  it("counts a finished run's tokens from its turn record; no budget set changes nothing", async () => {
    const w = world();
    const { b, api } = fakeBudget();
    w.deps.budget = api;
    w.runner.tick();
    await flush();
    w.answer("s1", msg("agent", "text", "Fine.", { turn: { ...turnTokens(20_000, 500), cost_usd: 0.12 } }));
    await flush();
    expect(w.run()).toMatchObject({ status: "finished", tokens: 20_500, cost_usd: 0.12 });
    expect(b.records[0]).toMatchObject({ kind: "automation", id: "a1", tokens: 20_500, cost: 0.12 });
    expect(w.log.stops).toEqual([]);
  });

  it("skips a task's slots once its runs today reach its day budget: one unread row a day, whatever Clear does", async () => {
    const used: Ledger = [{ day: TODAY, kind: "automation", id: "a1", name: "Morning check", tokens: 400_000, cost: 0, runs: 2 }];
    const hourly = auto({ schedule: { kind: "every", minutes: 60 }, armed_at: SLOT - 60 * 60_000, day_token_cap: 400_000 });
    const w = world({ automations: [hourly] });
    w.deps.budget = fakeBudget({}, used).api;
    w.runner.tick();
    expect(w.run()).toMatchObject({ status: "skipped", reason: "daybudget", read: false });
    // the next slot is spent too, and says nothing more
    w.setNow(SLOT + 60 * 60_000 + 20_000);
    w.runner.tick();
    expect(w.state().runs.map((r) => [r.reason, r.read])).toEqual([["daybudget", false]]);
    expect(w.state().automations[0].last_run_at).toBe(SLOT + 60 * 60_000 + 20_000);
    // Clear, then the next slot: still nothing new
    w.runner.clear();
    w.setNow(SLOT + 2 * 60 * 60_000 + 20_000);
    w.runner.tick();
    expect(w.state().runs).toEqual([]);
    expect(w.log.created).toEqual([]);
    // a person's Run now still runs
    expect(w.runner.runNow("a1").ok).toBe(true);
  });

  it("pauses everything unattended once the day's budget is used up, says so once, and a lift lets it go", async () => {
    const used: Ledger = [{ day: TODAY, kind: "goal", id: "goal", name: "", tokens: 1_000_000, cost: 0, runs: 1 }];
    const w = world();
    const { b, api } = fakeBudget({ dailyCap: 1_000_000 }, used);
    w.deps.budget = api;
    w.runner.tick();
    const rows = w.state().runs;
    // the slot is spent (read: the notice is the one to read), and one row says why
    expect(rows.find((r) => r.source === "automation")).toMatchObject({ status: "skipped", reason: "daycap", read: true });
    expect(rows.filter((r) => r.source === BUDGET_SOURCE)).toEqual([
      expect.objectContaining({ source_id: TODAY, name: "Daily token budget", status: "skipped", reason: "daycap", read: false, tokens: 1_000_000 }),
    ]);
    expect(w.log.created).toEqual([]);
    // the issue queue's runs wait too; a person's Run now doesn't
    const queue = { source: "issue", source_id: "o/r#1", name: "Issue #1", prompt: "p", profile_id: "codex", workdir: "/w", mode: "readonly" as const, trigger: "queue" as const };
    expect(w.runner.start(queue)).toEqual({ ok: false, reason: "budget" });
    w.runner.tick();
    expect(w.state().runs.filter((r) => r.source === BUDGET_SOURCE)).toHaveLength(1);
    // Clear, then tick: the notice was said today, it doesn't come back
    w.runner.clear();
    w.runner.tick();
    w.setNow(SLOT + 60 * 60_000);
    w.runner.tick();
    expect(w.state().runs).toEqual([]);
    expect(w.runner.runNow("a1").ok).toBe(true);
    // lifted for today: the queue may start again
    b.prefs = { ...b.prefs, liftedDay: TODAY };
    expect(w.runner.start(queue).ok).toBe(true);
  });

  it("tasks every half hour, paused all day, leave one row each and never push real results out", async () => {
    const used: Ledger = [{ day: TODAY, kind: "goal", id: "goal", name: "", tokens: 1_000_000, cost: 0, runs: 1 }];
    // from just after local midnight: five tasks every 30 minutes are 240 slots in a day (the inbox keeps 200)
    const start = new Date(SLOT).setHours(0, 1, 0, 0);
    const tasks = [1, 2, 3, 4, 5].map((n) => auto({ id: `a${n}`, schedule: { kind: "every", minutes: 30 }, armed_at: start - 30 * 60_000 }));
    const w = world({ now: start, automations: tasks });
    w.deps.budget = fakeBudget({ dailyCap: 1_000_000 }, used).api;
    const earlier = w.runner.recordOnly(
      { source: "automation", source_id: "a1", name: "Morning check", prompt: "p", profile_id: "codex", workdir: "/w", mode: "readonly", trigger: "schedule" },
      "skipped",
      "overlap"
    );
    for (let i = 0; i < 47; i++) {
      w.setNow(start + i * 30 * 60_000 + 1_000);
      w.runner.tick();
    }
    const rows = w.state().runs;
    expect(rows.filter((r) => r.source === BUDGET_SOURCE)).toHaveLength(1);
    expect(rows.filter((r) => r.reason === "daycap" && r.source === "automation").map((r) => r.source_id).sort()).toEqual(["a1", "a2", "a3", "a4", "a5"]);
    expect(rows.some((r) => r.id === earlier.id)).toBe(true);
    expect(w.log.created).toEqual([]);
  });

  it("reads no running turns while no budget applies", async () => {
    const w = world();
    w.deps.budget = fakeBudget().api;
    w.runner.tick();
    await flush();
    await vi.advanceTimersByTimeAsync(TOKEN_POLL_MS * 3);
    expect(w.api.runningTurns).not.toHaveBeenCalled();
  });

  it("counts an issue's run under the queue, and a run that never went out counts nothing", async () => {
    const w = world();
    const { b, api } = fakeBudget();
    w.deps.budget = api;
    const queue = { source: "issue", source_id: "o/r#1", name: "Issue #1", prompt: "p", profile_id: "codex", workdir: "/w", mode: "readonly" as const, trigger: "queue" as const };
    w.runner.start(queue);
    await flush();
    w.answer("s1", msg("agent", "text", "ok", { turn: turnTokens(1_000, 10) }));
    await flush();
    expect(b.records).toEqual([expect.objectContaining({ kind: "queue", id: "queue", name: "", tokens: 1_010 })]);
    w.fail.send = "no";
    w.runner.start({ ...queue, source_id: "o/r#2" });
    await flush();
    expect(b.records).toHaveLength(1);
  });
});
