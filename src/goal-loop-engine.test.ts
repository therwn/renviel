import { describe, expect, it } from "vitest";
import type { ChatMsg, CheckResult, Profile, Session, TurnMeta } from "./api";
import { t as translate } from "./i18n";
import { GoalEngine, type GoalDeps } from "./lib/goal-loop-driver";
import type { GoalRun } from "./lib/goal-loop";

// The goal loop's engine against a fake world: the person's request, turns that
// end when the test says, a check result on each, a session that can be deleted
// or switched. Every way a loop starts, goes on and ends — and what it must never do.

const t = (k: Parameters<GoalDeps["t"]>[0], v?: Record<string, string | number>) => translate("en", k, v);
const FAIL: CheckResult = { command: "npm test", ok: false, code: 1, ms: 4000, tail: "1 failed" };
const PASS: CheckResult = { command: "npm test", ok: true, code: 0, ms: 4000, tail: "ok" };

interface Turn {
  check?: CheckResult | null;
  /** files the turn changed */
  files?: number;
  end?: "ok" | "error" | "limit";
  tokens?: number;
  /** the turn stays in flight until `finish()` */
  hold?: boolean;
}

const profile = (id: string, provider: Profile["provider"], hint: string | null = "me@x.dev"): Profile =>
  ({ id, provider, label: id, home_dir: null, account_hint: hint, created_at: 0 }) as Profile;

function world(opts: { checkCommand?: string | null; turns?: Turn[]; profiles?: Profile[]; forcedRejects?: string } = {}) {
  const session = { id: "s1", title: "demo", workdir: "/w", profile_id: "p1", messages: [] as ChatMsg[], handoffs: [], created_at: 0, updated_at: 0 } as Session;
  const profiles = opts.profiles ?? [profile("p1", "codex"), profile("p2", "claude"), profile("k1", "opencode", "zai-coding-plan")];
  const script = [...(opts.turns ?? [])];
  const log: string[] = [];
  const sent: string[] = [];
  const ended: GoalRun[] = [];
  const stopped: string[] = [];
  const forced = new Set<string>();
  const forcedCalls: [string, boolean][] = [];
  const waiters = new Map<string, Set<(ok: boolean) => void>>();
  const w = {
    session,
    profiles,
    log,
    sent,
    ended,
    stopped,
    forced,
    forcedCalls,
    running: false,
    workflowBusy: false,
    sendFails: false,
    getFails: false,
    changes: 0,
    held: null as null | (() => void),
    checkCommand: opts.checkCommand === undefined ? "npm test" : opts.checkCommand,
  };

  const fire = (key: string, ok: boolean) => {
    const set = waiters.get(key);
    waiters.delete(key);
    set?.forEach((f) => f(ok));
  };
  /** the turn ends: its reply, its summary (files, tokens, check), then `done` */
  const complete = (turn: Turn) => {
    const end = turn.end ?? "ok";
    const meta: TurnMeta = {
      duration_ms: 1000,
      steps: 1,
      pre: "a",
      post: "b",
      files: Array.from({ length: turn.files ?? 1 }, (_, i) => ({ path: `f${i}.ts`, status: "M", added: 1, removed: 0 })),
      tokens_in: turn.tokens ?? 100_000,
      tokens_out: 0,
      ...(turn.check === null ? {} : { check: turn.check ?? FAIL }),
    };
    const base = { ts: Math.floor(Date.now() / 1000), text: "x" };
    if (end === "limit") session.messages.push({ ...base, role: "system", kind: "usagelimit", turn: meta });
    else if (end === "error") session.messages.push({ ...base, role: "system", kind: "error", turn: meta });
    else session.messages.push({ ...base, role: "agent", kind: "text", turn: meta });
    w.running = false;
    fire("s1", end === "ok");
  };

  const deps: GoalDeps = {
    getSession: async () => {
      if (w.getFails) throw new Error("session not found");
      return structuredClone(session);
    },
    profiles: () => w.profiles,
    sendTo: async (_sid, text) => {
      log.push("send");
      if (w.sendFails) return false;
      sent.push(text);
      session.messages.push({ role: "user", kind: "text", text, ts: Math.floor(Date.now() / 1000) });
      w.running = true;
      const turn = script.shift() ?? { check: FAIL };
      if (turn.hold) w.held = () => complete(turn);
      else setTimeout(() => complete(turn), 0);
      return true;
    },
    waitDone: (key) => {
      log.push("wait");
      let resolve!: (ok: boolean) => void;
      const promise = new Promise<boolean>((r) => (resolve = r));
      const set = waiters.get(key) ?? new Set();
      waiters.set(key, set);
      set.add(resolve);
      return { promise, cancel: () => void set.delete(resolve) };
    },
    stopTurn: (sid) => void stopped.push(sid),
    isRunning: () => w.running,
    otherBusy: () => w.workflowBusy,
    checkFor: () => w.checkCommand,
    setForced: async (sid, on) => {
      forcedCalls.push([sid, on]);
      if (on && opts.forcedRejects) throw `check:${opts.forcedRejects}`;
      if (on) forced.add(sid);
      else forced.delete(sid);
    },
    clearForced: () => forced.clear(),
    t,
    onEnded: (run) => void ended.push(run),
    onChange: () => void w.changes++,
  };
  const engine = new GoalEngine(() => deps);
  const run = () => engine.snapshot()["s1"];
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (cond()) return;
      await new Promise((r) => setTimeout(r, 2));
    }
    throw new Error(`timed out waiting for: ${what}`);
  };
  /** the person types their request: App's `send` — the loop hears first, then it goes out */
  const personSends = async (text = "make the tests pass") => {
    engine.personSends("s1");
    const ok = await deps.sendTo("s1", text);
    if (!ok) engine.sendFailed("s1");
    return ok;
  };
  // (the same object the fake deps read: a test flips `x.running` and the deps see it)
  return Object.assign(w, { engine, deps, run, until, personSends, finish: () => w.held?.(), fire });
}

describe("a loop that fails twice and then passes", () => {
  it("sends the failure back twice, then ends with the goal reached", async () => {
    const x = world({ turns: [{ check: FAIL }, { check: FAIL }, { check: PASS }] });
    expect(await x.engine.arm(x.session)).toBeNull();
    expect(x.run()).toMatchObject({ status: "armed", attempt: 0 });
    // armed: the backend is told to run the check after every turn, nothing is sent yet
    expect(x.forced.has("s1")).toBe(true);
    expect(x.sent).toEqual([]);

    await x.personSends();
    expect(x.run()).toMatchObject({ status: "running", attempt: 1 });
    expect(x.engine.busy("s1")).toBe(true);
    await x.until(() => x.run()?.status === "ended", "the loop to end");

    expect(x.run()).toMatchObject({ status: "ended", reason: "passed", state: { turns: 3, tokens: 300_000 }, lastCheck: "passed" });
    // the person's request, then two follow-ups: plain text with the marker, the failure and the way on
    expect(x.sent).toHaveLength(3);
    expect(x.sent[1]).toContain("_Goal loop · attempt 2/5_");
    expect(x.sent[1]).toContain("The check `npm test` failed (exit 1). Output tail:");
    expect(x.sent[1]).toContain("Fix it; I'll run the check again.");
    expect(x.sent[2]).toContain("_Goal loop · attempt 3/5_");
    // each wait was registered BEFORE its send (a fast turn can't slip by)
    expect(x.log).toEqual(["wait", "send", "wait", "send", "wait", "send"]);
    // it said how it ended, once; the check is no longer forced; the session is free
    expect(x.ended).toHaveLength(1);
    expect(x.ended[0].reason).toBe("passed");
    expect(x.forced.size).toBe(0);
    expect(x.engine.busy("s1")).toBe(false);
  });

  it("registers the wait before the first send too, and keeps the person's request as the task", async () => {
    const x = world({ turns: [{ check: PASS }] });
    await x.engine.arm(x.session);
    await x.personSends("add the tests");
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.log.slice(0, 2)).toEqual(["wait", "send"]);
    expect(x.sent).toEqual(["add the tests"]);
    expect(x.run()).toMatchObject({ reason: "passed", state: { turns: 1 } });
  });
});

describe("the bounds", () => {
  it("stops at the plan's max turns", async () => {
    const x = world({ turns: Array.from({ length: 6 }, () => ({ check: FAIL })) });
    await x.engine.arm(x.session);
    x.engine.setPlan("s1", { max: 2 });
    expect(x.run().state.max).toBe(2);
    await x.personSends();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()).toMatchObject({ reason: "max", state: { turns: 2 } });
    expect(x.sent).toHaveLength(2);
  });

  it("stops when two turns in a row changed no files", async () => {
    const x = world({ turns: [{ check: FAIL, files: 0 }, { check: FAIL, files: 0 }, { check: PASS }] });
    await x.engine.arm(x.session);
    await x.personSends();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()).toMatchObject({ reason: "stall", state: { turns: 2, stalled: 2 } });
    expect(x.sent).toHaveLength(2);
  });

  it("stops when the turns used the token budget", async () => {
    const x = world({ turns: [{ check: FAIL, tokens: 600_000 }, { check: FAIL, tokens: 600_000 }, { check: FAIL, tokens: 900_000 }, { check: PASS }] });
    await x.engine.arm(x.session);
    await x.personSends();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()).toMatchObject({ reason: "budget", state: { turns: 3, tokens: 2_100_000 } });
  });

  it("never goes on past a usage limit or an error, and never retries", async () => {
    for (const end of ["limit", "error"] as const) {
      const x = world({ turns: [{ check: null, end }, { check: PASS }] });
      await x.engine.arm(x.session);
      await x.personSends();
      await x.until(() => x.run()?.status === "ended", "end");
      expect(x.run()?.reason).toBe(end);
      expect(x.sent).toHaveLength(1);
      expect(x.forced.size).toBe(0);
    }
  });

  it("stops when the turn ended without a check result", async () => {
    const x = world({ turns: [{ check: null }] });
    await x.engine.arm(x.session);
    await x.personSends();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()?.reason).toBe("nocheck");
  });
});

describe("what the person does", () => {
  it("Stop in the bar ends the loop at once, stops the turn in flight and sends nothing more", async () => {
    const x = world({ turns: [{ check: FAIL }, { check: FAIL, hold: true }, { check: PASS }] });
    await x.engine.arm(x.session);
    await x.personSends();
    await x.until(() => x.run()?.attempt === 2 && x.running, "the second turn to be in flight");
    x.engine.stop("s1");
    expect(x.run()).toBeUndefined();
    expect(x.stopped).toEqual(["s1"]);
    expect(x.forced.size).toBe(0);
    expect(x.ended).toHaveLength(0); // the person's own doing: no card, no announcement
    // the stopped turn's `done` arrives: nothing follows it
    x.finish();
    await new Promise((r) => setTimeout(r, 30));
    expect(x.sent).toHaveLength(2);
    expect(x.run()).toBeUndefined();
  });

  it("Stop in the composer ends the loop too (the app stops the turn itself)", async () => {
    const x = world({ turns: [{ check: FAIL, hold: true }] });
    await x.engine.arm(x.session);
    await x.personSends();
    x.engine.personStops("s1");
    expect(x.run()).toBeUndefined();
    expect(x.stopped).toEqual([]);
    x.finish();
    await new Promise((r) => setTimeout(r, 30));
    expect(x.sent).toHaveLength(1);
  });

  it("a message the person types themselves takes the session back", async () => {
    const x = world({ turns: [{ check: FAIL, hold: true }, { check: PASS }] });
    await x.engine.arm(x.session);
    await x.personSends();
    x.engine.personSends("s1"); // typed (queued) while the turn runs
    expect(x.run()).toBeUndefined();
    expect(x.engine.busy("s1")).toBe(false);
    x.finish();
    await new Promise((r) => setTimeout(r, 30));
    expect(x.sent).toHaveLength(1);
    expect(x.ended).toHaveLength(0);
    expect(x.forced.size).toBe(0);
  });

  it("deleting the session ends it; so does a session that is gone when the turn ends", async () => {
    const a = world({ turns: [{ check: FAIL, hold: true }] });
    await a.engine.arm(a.session);
    await a.personSends();
    a.engine.sessionDeleted("s1");
    expect(a.run()).toBeUndefined();
    a.finish();
    await new Promise((r) => setTimeout(r, 30));
    expect(a.sent).toHaveLength(1);

    const b = world({ turns: [{ check: FAIL }] });
    await b.engine.arm(b.session);
    b.getFails = true;
    await b.personSends();
    await b.until(() => b.run() === undefined, "the loop to end");
    expect(b.sent).toHaveLength(1);
    expect(b.forced.size).toBe(0);
  });

  it("a request that didn't go out leaves the loop on, waiting for it", async () => {
    const x = world({ turns: [{ check: PASS }] });
    await x.engine.arm(x.session);
    x.sendFails = true;
    expect(await x.personSends()).toBe(false);
    expect(x.run()).toMatchObject({ status: "armed", attempt: 0 });
    expect(x.forced.has("s1")).toBe(true);
    x.sendFails = false;
    await x.personSends();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()?.reason).toBe("passed");
  });

  it("a follow-up that can't be sent ends the loop with that reason", async () => {
    const x = world({ turns: [{ check: FAIL }] });
    await x.engine.arm(x.session);
    await x.personSends();
    x.sendFails = true; // the loop's own next send fails
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()?.reason).toBe("send");
    expect(x.ended[0].reason).toBe("send");
  });

  it("turning it off while armed lets go of the check; a finished card goes with the next message", async () => {
    const x = world({ turns: [{ check: PASS }, { check: PASS }] });
    await x.engine.arm(x.session);
    x.engine.dismiss("s1");
    expect(x.run()).toBeUndefined();
    expect(x.forcedCalls.at(-1)).toEqual(["s1", false]);
    // a loop that ended leaves a card; the person's next message removes it
    await x.engine.arm(x.session);
    await x.personSends();
    await x.until(() => x.run()?.status === "ended", "end");
    x.engine.personSends("s1");
    expect(x.run()).toBeUndefined();
  });
});

describe("what a loop must never do", () => {
  it("never starts on an account whose terms need a person to send every turn", async () => {
    const x = world();
    x.session.profile_id = "k1";
    const why = await x.engine.arm(x.session);
    expect(why).toBe("This account is for personal, interactive use only, so it can't loop.");
    expect(x.run()).toBeUndefined();
    expect(x.forcedCalls).toEqual([]); // the backend wasn't even asked
    // an OpenCode account holding a coding plan is the same
    const y = world({ profiles: [profile("p1", "opencode", "zai-coding-plan")] });
    expect(await y.engine.arm(y.session)).toContain("personal, interactive use only");
    expect(y.forcedCalls).toEqual([]);
  });

  it("never sends another turn when the account turns out to need a person mid-loop", async () => {
    const x = world({ turns: [{ check: FAIL, hold: true }, { check: PASS }] });
    await x.engine.arm(x.session);
    await x.personSends();
    x.profiles[0] = profile("p1", "opencode", "xiaomi-token-plan-cn"); // the account's plan changed
    x.finish();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()?.reason).toBe("account");
    expect(x.sent).toHaveLength(1);
  });

  it("never changes account: a switch by the person ends it", async () => {
    const x = world({ turns: [{ check: FAIL, hold: true }] });
    await x.engine.arm(x.session);
    await x.personSends();
    x.session.profile_id = "p2"; // the person moved the session to another provider's account
    x.finish();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.run()?.reason).toBe("switched");
    expect(x.sent).toHaveLength(1);
  });

  it("is refused for what is in the way, in words, and asks the backend only when it can", async () => {
    const none = world({ checkCommand: null });
    expect(await none.engine.arm(none.session)).toBe("Set up a check first");
    const busy = world();
    busy.running = true;
    expect(await busy.engine.arm(busy.session)).toBe("Wait for the running turn to finish");
    const wf = world();
    wf.workflowBusy = true;
    expect(await wf.engine.arm(wf.session)).toBe("A workflow is running in this session");
    for (const x of [none, busy, wf]) {
      expect(x.run()).toBeUndefined();
      expect(x.forcedCalls).toEqual([]);
    }
    // the backend has the last word: a read-only session, a check removed meanwhile
    const ro = world({ forcedRejects: "read-only" });
    expect(await ro.engine.arm(ro.session)).toBe("This session can't change files (read-only mode)");
    expect(ro.run()).toBeUndefined();
    const gone = world({ forcedRejects: "none" });
    expect(await gone.engine.arm(gone.session)).toBe("Set up a check first");
  });

  it("is on once: arming again changes nothing", async () => {
    const x = world();
    await x.engine.arm(x.session);
    expect(await x.engine.arm(x.session)).toBeNull();
    expect(x.forcedCalls).toEqual([["s1", true]]);
  });

  it("keeps the queue waiting only while it runs", async () => {
    const x = world({ turns: [{ check: FAIL, hold: true }, { check: PASS }] });
    await x.engine.arm(x.session);
    expect(x.engine.busy("s1")).toBe(false); // armed: nothing is sending
    await x.personSends();
    expect(x.engine.busy("s1")).toBe(true);
    x.finish();
    await x.until(() => x.run()?.status === "ended", "end");
    expect(x.engine.busy("s1")).toBe(false);
    expect(x.changes).toBeGreaterThan(3); // every change was announced (the dispatcher looks again)
  });

  it("starts from nothing forced when a window starts", () => {
    const x = world();
    x.forced.add("old");
    x.engine.clearForced();
    expect(x.forced.size).toBe(0);
  });
});

describe("a queued or steered message", () => {
  it("leaves an armed loop armed: an unrelated turn's done does not start it", async () => {
    const x = world({ turns: [{ check: FAIL, hold: true }, { check: PASS }] });
    expect(await x.engine.arm(x.session)).toBeNull();
    // a turn the loop didn't start is running (a rerun check, auto-continue…);
    // the person presses Enter: the message is queued
    x.running = true;
    x.engine.personQueues("s1");
    expect(x.run()).toMatchObject({ status: "armed", attempt: 0 });
    expect(x.log).not.toContain("wait");
    x.running = false;
    x.fire("s1", true);
    await new Promise((r) => setTimeout(r, 5));
    expect(x.run()).toMatchObject({ status: "armed" });
    expect(x.sent).toEqual([]);
    // the dispatcher sends the queued message: that is the request that starts it
    await x.personSends("the queued request");
    expect(x.run()).toMatchObject({ status: "running", attempt: 1 });
    x.finish();
    await x.until(() => x.run()?.status === "ended", "the loop to end");
    expect(x.sent[0]).toBe("the queued request");
  });

  it("ends a running loop: a person took over", async () => {
    const x = world({ turns: [{ check: FAIL, hold: true }] });
    expect(await x.engine.arm(x.session)).toBeNull();
    await x.personSends();
    expect(x.run()?.status).toBe("running");
    x.engine.personQueues("s1");
    // ended by the person: silently, no card
    expect(x.run()).toBeUndefined();
    expect(x.engine.busy("s1")).toBe(false);
    expect(x.ended).toEqual([]);
  });
});

describe("the daily token budget for unattended work", () => {
  it("hears each turn's tokens, the first turn marked as the loop's run; the loop keeps its own budget", async () => {
    const x = world({ turns: [{ check: FAIL, tokens: 40_000 }, { check: PASS, tokens: 25_000 }] });
    const heard: [string, number, boolean][] = [];
    x.deps.onTurnTokens = (sid, tokens, _cost, first) => void heard.push([sid, tokens, first]);
    await x.engine.arm(x.session);
    await x.personSends();
    await x.until(() => x.run()?.status === "ended", "the loop to end");
    expect(heard).toEqual([
      ["s1", 40_000, true],
      ["s1", 25_000, false],
    ]);
    expect(x.run()).toMatchObject({ reason: "passed", state: { tokens: 65_000 } });
  });
});
