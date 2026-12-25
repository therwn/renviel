import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile, Session } from "./api";
import type { WorkflowRun } from "./lib/workflows";

// The runner is a hook; it keeps its state in refs and calls setState only to
// repaint, so a stand-in React that hands out refs and remembers the last
// state is enough to drive it without a DOM.
let painted: Record<string, WorkflowRun> = {};
vi.mock("react", () => ({
  useState: (init: unknown) => [init, (v: Record<string, WorkflowRun>) => (painted = v)],
  useRef: (init: unknown) => ({ current: init }),
  useCallback: (f: unknown) => f,
  // i18n.ts makes its context as it loads (the numbers go through it)
  createContext: () => ({}),
}));

const { useWorkflowRunner, WF_TOKEN_POLL_MS } = await import("./lib/workflow-runner");

const profile = (id: string, provider: string, hint = "me@x.y"): Profile =>
  ({ id, provider, label: id, account_hint: hint }) as unknown as Profile;

interface Msg {
  role: string;
  kind: string;
  text: string;
  ts: number;
}

/** a world with one session; `reply` decides what a sent turn leaves behind */
function world(opts: {
  profiles: Profile[];
  current: string;
  /** what `done` says for a run step */
  doneOk?: boolean;
  /** rows a turn leaves after the user's message */
  after?: Omit<Msg, "ts">[];
}) {
  const messages: Msg[] = [];
  const sent: string[] = [];
  const reviews: string[] = [];
  let profileId = opts.current;
  const deps = {
    getSession: async () => ({ id: "s1", profile_id: profileId, messages }) as unknown as Session,
    profiles: () => opts.profiles,
    switchTo: async (_sid: string, id: string) => {
      profileId = id;
    },
    sendTo: async (_sid: string, text: string) => {
      sent.push(text);
      const ts = Math.floor(Date.now() / 1000);
      messages.push({ role: "user", kind: "text", text, ts });
      for (const m of opts.after ?? [{ role: "agent", kind: "text", text: `answer ${sent.length}` }]) {
        messages.push({ ...m, ts });
      }
      return true;
    },
    review: async (_sid: string, _id: string, q: string) => {
      reviews.push(q);
    },
    waitDone: () => ({ promise: Promise.resolve(opts.doneOk ?? true), cancel: () => {} }),
    stopTurn: vi.fn(),
    t: (k: string) => k,
    onFinished: vi.fn(),
    onPaused: vi.fn(),
  };
  return { deps, sent, reviews };
}

const step = (mode: "run" | "review", prompt: string, profile_id: string | null = null) => ({
  id: `${mode}-${prompt}`,
  mode,
  profile_id,
  prompt,
});
const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  painted = {};
});

describe("a person's Stop of a step's turn", () => {
  it("pauses the run instead of sending the next step with the partial reply", async () => {
    const w = world({ profiles: [profile("a", "codex")], current: "a", doneOk: false });
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two")] }, "");
    await settle();
    expect(w.sent).toEqual(["one"]);
    expect(painted.s1.status).toBe("paused");
    expect(painted.s1.steps[0].status).toBe("failed");
    expect(painted.s1.steps[1].status).toBe("pending");
    expect(w.deps.onPaused).toHaveBeenCalledTimes(1);
  });

  it("still goes on when the turn ended normally", async () => {
    const w = world({ profiles: [profile("a", "codex")], current: "a", doneOk: true });
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two")] }, "");
    await settle();
    expect(w.sent).toHaveLength(2);
    expect(painted.s1.status).toBe("done");
  });
});

describe("the account rules hold on every way in", () => {
  it("never sends a step to an interactive-only account", async () => {
    const w = world({ profiles: [profile("k", "opencode", "zai-coding-plan")], current: "k" });
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two")] }, "");
    await settle();
    expect(w.sent).toEqual([]);
    expect(painted.s1.status).toBe("paused");
  });

  it("refuses a step whose explicit account turns out interactive-only when it comes up", async () => {
    // the first step is fine; the second names a coding-plan account
    const qwen = profile("q", "opencode", "zai-coding-plan");
    const w = world({ profiles: [profile("a", "codex"), qwen], current: "a" });
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two", "q")] }, "");
    await settle();
    // refused up front: nothing at all was sent
    expect(w.sent).toEqual([]);
    expect(painted.s1.status).toBe("paused");
  });

  it("refuses two accounts of one provider in a run before anything is sent", async () => {
    const w = world({ profiles: [profile("a", "codex"), profile("b", "codex", "b@x.y")], current: "a" });
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two", "b")] }, "");
    await settle();
    expect(w.sent).toEqual([]);
    expect(painted.s1.status).toBe("paused");
  });

  it("re-checks the provider rule when a later step comes up", async () => {
    // the second account becomes a Codex account after the first step went out
    const b = profile("b", "claude");
    const w = world({ profiles: [profile("a", "codex"), b], current: "a" });
    const send = w.deps.sendTo;
    w.deps.sendTo = async (sid: string, text: string) => {
      const ok = await send(sid, text);
      (b as unknown as { provider: string }).provider = "codex";
      return ok;
    };
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two", "b")] }, "");
    await settle();
    expect(w.sent).toEqual(["one"]);
    expect(painted.s1.status).toBe("paused");
    expect(painted.s1.steps[1].status).toBe("failed");
  });

  it("lets an ordinary two-account, two-provider workflow through", async () => {
    const w = world({ profiles: [profile("a", "codex"), profile("c", "claude")], current: "a" });
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two", "c")] }, "");
    await settle();
    expect(w.sent).toHaveLength(2);
    expect(painted.s1.status).toBe("done");
  });
});

describe("a Stop while a step is being set up", () => {
  it("keeps the step from going out when it lands during the account switch", async () => {
    const w = world({ profiles: [profile("a", "codex"), profile("b", "claude")], current: "a" });
    let release!: () => void;
    w.deps.switchTo = (async () => new Promise<void>((r) => (release = r))) as never;
    const r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one", "b")] }, "");
    await settle();
    r.stop("s1");
    release();
    await settle();
    expect(w.sent).toEqual([]);
    expect(painted.s1.status).toBe("stopped");
  });

  it("stops the turn when it lands while the step was being sent", async () => {
    const w = world({ profiles: [profile("a", "codex")], current: "a" });
    const send = w.deps.sendTo;
    let r!: ReturnType<typeof useWorkflowRunner>;
    w.deps.sendTo = (async (sid: string, text: string) => {
      const ok = await send(sid, text);
      r.stop("s1");
      return ok;
    }) as never;
    r = useWorkflowRunner(w.deps as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two")] }, "");
    await settle();
    expect(w.sent).toEqual(["one"]);
    expect(w.deps.stopTurn).toHaveBeenCalledWith("s1");
    expect(painted.s1.status).toBe("stopped");
  });
});

describe("token budgets", () => {
  /** a budget that remembers what was recorded */
  const budget = (cap: number | null, paused = () => false, daily = false) => {
    const records: { tokens: number; run?: boolean; id: string }[] = [];
    return {
      records,
      api: {
        cap: () => cap,
        paused,
        daily: () => daily,
        record: (e: { tokens: number; run?: boolean; id: string }) => void records.push(e),
        runningTokens: async (): Promise<number | null> => null,
        setLive: vi.fn(),
        clearLive: vi.fn(),
      },
    };
  };
  const turn = (n: number) => ({ role: "agent", kind: "text", text: "done", turn: { duration_ms: 1, steps: 1, tokens_in: n, tokens_out: 0 } });

  it("stops the steps left once a run's steps reach its budget, and says why", async () => {
    const w = world({ profiles: [profile("a", "codex")], current: "a", after: [turn(6_000)] });
    const b = budget(10_000);
    const onBudgetStop = vi.fn();
    const r = useWorkflowRunner({ ...w.deps, budget: b.api, onBudgetStop } as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two"), step("run", "three")] }, "");
    await settle();
    expect(w.sent).toEqual(["one", "two"]);
    expect(painted.s1).toMatchObject({ status: "stopped", endReason: "tokens", tokens: 12_000, cap: 10_000 });
    expect(painted.s1.steps.map((s) => s.status)).toEqual(["done", "done", "pending"]);
    expect(onBudgetStop).toHaveBeenCalledTimes(1);
    // the day's tally: one run, both steps' tokens
    expect(b.records).toEqual([
      expect.objectContaining({ id: "w", tokens: 6_000, run: true }),
      expect.objectContaining({ id: "w", tokens: 6_000, run: false }),
    ]);
  });

  it("finishes as usual under its budget, or with none", async () => {
    for (const cap of [null, 100_000]) {
      const w = world({ profiles: [profile("a", "codex")], current: "a", after: [turn(6_000)] });
      const r = useWorkflowRunner({ ...w.deps, budget: budget(cap).api } as never);
      r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two")] }, "");
      await settle();
      expect(w.sent).toHaveLength(2);
      expect(painted.s1).toMatchObject({ status: "done", tokens: 12_000 });
      expect(painted.s1.endReason).toBeUndefined();
    }
  });

  it("holds a step nobody clicked while today's budget for unattended work is used up; Retry sends it", async () => {
    const w = world({ profiles: [profile("a", "codex")], current: "a" });
    const r = useWorkflowRunner({ ...w.deps, budget: budget(null, () => true).api } as never);
    r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two"), step("run", "three")] }, "");
    await settle();
    // the first step is the person's own click
    expect(w.sent).toEqual(["one"]);
    expect(painted.s1.status).toBe("paused");
    expect(painted.s1.steps[1]).toMatchObject({ status: "failed", error: "bud.wf.paused" });
    r.retry("s1");
    await settle();
    expect(w.sent).toEqual(["one", "two"]);
    expect(painted.s1.status).toBe("paused");
  });

  it("lets go of a step's running count and still counts its tokens when the card was dismissed meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const w = world({ profiles: [profile("a", "codex")], current: "a", after: [turn(4_000)] });
      let end!: (ok: boolean) => void;
      w.deps.waitDone = () => ({ promise: new Promise<boolean>((r) => (end = r)), cancel: () => {} });
      // no cap on the run, a daily budget set: the running step is read and counted
      const b = budget(null, () => false, true);
      b.api.runningTokens = async () => 3_000;
      const r = useWorkflowRunner({ ...w.deps, budget: b.api } as never);
      r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two")] }, "");
      await vi.advanceTimersByTimeAsync(WF_TOKEN_POLL_MS);
      expect(b.api.setLive).toHaveBeenCalledWith("wf:s1", 3_000);
      // stopped and dismissed while its turn is still ending
      r.stop("s1");
      r.dismiss("s1");
      end(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(b.api.clearLive).toHaveBeenCalledWith("wf:s1");
      expect(b.records).toEqual([expect.objectContaining({ id: "w", tokens: 4_000, run: true })]);
      expect(w.sent).toEqual(["one"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads no running step while the run has no cap and no daily budget is set", async () => {
    vi.useFakeTimers();
    try {
      const w = world({ profiles: [profile("a", "codex")], current: "a" });
      let end!: (ok: boolean) => void;
      w.deps.waitDone = () => ({ promise: new Promise<boolean>((r) => (end = r)), cancel: () => {} });
      const b = budget(null);
      const read = vi.fn(async () => 1_000);
      b.api.runningTokens = read;
      const r = useWorkflowRunner({ ...w.deps, budget: b.api } as never);
      r.start("s1", { id: "w", name: "W", steps: [step("run", "one")] }, "");
      await vi.advanceTimersByTimeAsync(WF_TOKEN_POLL_MS * 3);
      expect(read).not.toHaveBeenCalled();
      end(true);
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a running step that goes past the budget and sends nothing more", async () => {
    vi.useFakeTimers();
    try {
      const w = world({ profiles: [profile("a", "codex")], current: "a", after: [turn(9_000)] });
      let end!: (ok: boolean) => void;
      w.deps.waitDone = () => ({ promise: new Promise<boolean>((r) => (end = r)), cancel: () => {} });
      const b = budget(5_000);
      b.api.runningTokens = async () => 7_000;
      const r = useWorkflowRunner({ ...w.deps, budget: b.api } as never);
      r.start("s1", { id: "w", name: "W", steps: [step("run", "one"), step("run", "two")] }, "");
      await vi.advanceTimersByTimeAsync(0);
      expect(w.sent).toEqual(["one"]);
      await vi.advanceTimersByTimeAsync(WF_TOKEN_POLL_MS);
      expect(w.deps.stopTurn).toHaveBeenCalledWith("s1");
      expect(b.api.setLive).toHaveBeenCalledWith("wf:s1", 7_000);
      end(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(w.sent).toEqual(["one"]);
      expect(painted.s1).toMatchObject({ status: "stopped", endReason: "tokens", tokens: 9_000 });
      expect(painted.s1.steps[0].status).toBe("failed");
      expect(b.api.clearLive).toHaveBeenCalledWith("wf:s1");
    } finally {
      vi.useRealTimers();
    }
  });
});
