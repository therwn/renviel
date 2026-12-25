import { describe, expect, it } from "vitest";
import type { ChatMsg } from "./api";
import {
  ATTENTION_ORDER,
  IDLE,
  approvalsAfter,
  approvalsFromResync,
  questionsWaiting,
  waitingFor,
  attentionCounts,
  attentionMap,
  attentionOf,
  attentionRank,
  attentionReason,
  classify,
  endOfTurn,
  nextAttention,
  parseUnseen,
  pruneUnseen,
  sessionAttention,
  unseenAfterDone,
  wantsLook,
  type ApprovalMap,
  type Attention,
  type AttentionContext,
  type AttentionInput,
  type AttentionState,
} from "./lib/attention";
import { attentionLabel } from "./components/AttentionBadge";
import { t } from "./i18n";

const base: AttentionInput = {
  running: false,
  waiting: null,
  workflow: null,
  queued: 0,
  hold: null,
  unseen: null,
  resumeArmed: false,
};
const of = (over: Partial<AttentionInput>) => classify({ ...base, ...over });

const msg = (role: ChatMsg["role"], kind: string, text = ""): ChatMsg => ({ role, kind, text, ts: 1 });

describe("a session's state", () => {
  it("is idle when nothing is going on", () => {
    expect(of({})).toEqual(IDLE);
    expect(sessionAttention(base)).toBe("idle");
    expect(attentionReason(base)).toBeNull();
  });

  it("needs you when a turn waits for an approval — even while it runs", () => {
    expect(of({ waiting: "approval" })).toEqual({ state: "needs-you", reason: "approval" });
    expect(of({ waiting: "approval", running: true, queued: 2, hold: "limit", unseen: "ok" }).reason).toBe("approval");
  });

  it("needs you when a workflow is paused; a running one is only running", () => {
    expect(of({ workflow: "paused" })).toEqual({ state: "needs-you", reason: "workflow" });
    expect(of({ workflow: "running" })).toEqual({ state: "running", reason: "running" });
    // finished or stopped runs say nothing
    expect(of({ workflow: "done" })).toEqual(IDLE);
    expect(of({ workflow: "stopped" })).toEqual(IDLE);
  });

  it("needs you when queued messages are held, and says which hold", () => {
    expect(of({ queued: 1, hold: "limit" })).toEqual({ state: "needs-you", reason: "queue-limit" });
    expect(of({ queued: 3, hold: "failed" })).toEqual({ state: "needs-you", reason: "queue-failed" });
  });

  it("does not need you for a hold with nothing queued behind it (a usage limit alone holds the session)", () => {
    expect(of({ queued: 0, hold: "limit" })).toEqual(IDLE);
    // …nor for a queue that simply waits for the running turn
    expect(of({ queued: 2, hold: null, running: true })).toEqual({ state: "running", reason: "running" });
    expect(of({ queued: 2, hold: null })).toEqual(IDLE);
  });

  it("runs while a turn is in flight, ahead of how the previous one ended", () => {
    expect(of({ running: true })).toEqual({ state: "running", reason: "running" });
    expect(of({ running: true, unseen: "error" }).state).toBe("running");
    expect(of({ running: true, unseen: "limit" }).state).toBe("running");
    expect(of({ running: true, unseen: "ok" }).state).toBe("running");
  });

  it("is done-unread after a success nobody saw", () => {
    expect(of({ unseen: "ok" })).toEqual({ state: "done-unread", reason: "unread" });
  });

  it("needs you after a usage limit nobody saw, unless 'continue automatically' will send it again", () => {
    expect(of({ unseen: "limit" })).toEqual({ state: "needs-you", reason: "limit" });
    expect(of({ unseen: "limit", resumeArmed: true })).toEqual(IDLE);
    // the arming says nothing about errors
    expect(of({ unseen: "error", resumeArmed: true }).state).toBe("error");
  });

  it("is an error after a failure nobody saw", () => {
    expect(of({ unseen: "error" })).toEqual({ state: "error", reason: "error" });
  });

  it("never lets an old marker alone flag a session — only what ended unseen counts", () => {
    // the transcript's limit / error rows are not an input: a session that
    // ended at a limit last week, or one the person has looked at, is idle
    expect(of({ unseen: null })).toEqual(IDLE);
  });
});

describe("priority order and counts", () => {
  it("ranks the loud states first", () => {
    expect([...ATTENTION_ORDER]).toEqual(["needs-you", "error", "running", "done-unread", "idle"]);
    expect(attentionRank("needs-you")).toBeLessThan(attentionRank("error"));
    expect(attentionRank("error")).toBeLessThan(attentionRank("running"));
    expect(attentionRank("running")).toBeLessThan(attentionRank("done-unread"));
    expect(attentionRank("done-unread")).toBeLessThan(attentionRank("idle"));
  });

  it("wants a look for what waits or failed — not for running, finished or idle", () => {
    const want = (["needs-you", "error", "running", "done-unread", "idle"] as AttentionState[]).filter(wantsLook);
    expect(want).toEqual(["needs-you", "error"]);
  });

  it("counts sessions per state, the ones to look at, and the loudest of them", () => {
    const c = attentionCounts(["running", "idle", "done-unread", "needs-you", "needs-you", "error", "idle"]);
    expect(c).toEqual({ "needs-you": 2, error: 1, running: 1, "done-unread": 1, idle: 2, look: 3, top: "needs-you" });
    expect(attentionCounts(["running", "idle"])).toMatchObject({ look: 0, top: null, running: 1 });
    expect(attentionCounts([])).toMatchObject({ look: 0, top: null });
    expect(attentionCounts(["done-unread", "error"]).top).toBe("error");
    expect(attentionCounts(["done-unread", "idle"]).top).toBeNull();
  });

  it("counts only the sessions that need the person for the dock badge", () => {
    expect(attentionCounts(["needs-you", "error", "done-unread", "running", "needs-you"])["needs-you"]).toBe(2);
    expect(attentionCounts(new Set<AttentionState>(["idle"]))["needs-you"]).toBe(0);
  });
});

describe("how a turn ended", () => {
  it("reads the usage-limit or error row the runner writes last", () => {
    expect(endOfTurn([msg("user", "text"), msg("tool", "Bash"), msg("system", "usagelimit")])).toBe("limit");
    expect(endOfTurn([msg("user", "text"), msg("agent", "text"), msg("system", "error")])).toBe("error");
  });

  it("looks past a second opinion and the hidden row that carries a turn's summary", () => {
    expect(endOfTurn([msg("system", "usagelimit"), msg("agent", "second")])).toBe("limit");
    expect(endOfTurn([msg("system", "error"), msg("system", "turn")])).toBe("error");
    expect(endOfTurn([msg("system", "error"), msg("system", "turn"), msg("agent", "second")])).toBe("error");
  });

  it("says nothing for a normal end, a stopped turn, a switch or an empty transcript", () => {
    expect(endOfTurn([msg("user", "text"), msg("agent", "text")])).toBeNull();
    expect(endOfTurn([msg("user", "text"), msg("tool", "Bash")])).toBeNull();
    expect(endOfTurn([msg("system", "usagelimit"), msg("system", "switch")])).toBeNull();
    // a later request after the limit: the marker is behind the new turn
    expect(endOfTurn([msg("system", "usagelimit"), msg("user", "text")])).toBeNull();
    expect(endOfTurn([])).toBeNull();
  });

  it("leaves an unseen mark for a success or the marker a failure ended on, and none for a stopped turn", () => {
    expect(unseenAfterDone(true, null)).toBe("ok");
    expect(unseenAfterDone(true, [msg("system", "error")])).toBe("ok");
    expect(unseenAfterDone(false, [msg("user", "text"), msg("system", "usagelimit")])).toBe("limit");
    expect(unseenAfterDone(false, [msg("user", "text"), msg("system", "error")])).toBe("error");
    // the person pressed Stop: ok=false and no marker row
    expect(unseenAfterDone(false, [msg("user", "text"), msg("tool", "Bash")])).toBeNull();
    // the stored session couldn't be read
    expect(unseenAfterDone(false, null)).toBeNull();
  });
});

describe("approval cards waiting", () => {
  const none: ApprovalMap = new Map();

  const ids = (m: ReturnType<typeof approvalsAfter>, sid: string) => [...(m.get(sid)?.keys() ?? [])];

  it("a question is told apart from an approval, which wins when both wait", () => {
    const asked = approvalsAfter(none, "s1", { type: "approval", id: "q", kind: "question" });
    expect(waitingFor(asked.get("s1"))).toBe("question");
    expect(questionsWaiting(asked.get("s1"))).toBe(1);
    const both = approvalsAfter(asked, "s1", { type: "approval", id: "a", kind: "command" });
    expect(waitingFor(both.get("s1"))).toBe("approval");
    expect(questionsWaiting(both.get("s1"))).toBe(1);
    expect(waitingFor(undefined)).toBeNull();
    const snap = approvalsFromResync(none, [{ session_id: "s2", approvals: [{ id: "q", kind: "question" }] }]);
    expect(waitingFor(snap.get("s2"))).toBe("question");
    expect(of({ waiting: "question", running: true })).toEqual({ state: "needs-you", reason: "question" });
  });

  it("a card opens for its session and closes when answered", () => {
    const one = approvalsAfter(none, "s1", { type: "approval", id: "a" });
    expect(ids(one, "s1")).toEqual(["a"]);
    const two = approvalsAfter(one, "s1", { type: "approval", id: "b" });
    expect(ids(two, "s1")).toEqual(["a", "b"]);
    const left = approvalsAfter(two, "s1", { type: "approval_done", id: "a" });
    expect(ids(left, "s1")).toEqual(["b"]);
    // the last one answered: the session leaves the map
    expect(approvalsAfter(left, "s1", { type: "approval_done", id: "b" }).has("s1")).toBe(false);
  });

  it("keeps sessions apart and never edits the map it got", () => {
    const one = approvalsAfter(none, "s1", { type: "approval", id: "a" });
    const both = approvalsAfter(one, "s2", { type: "approval", id: "a" });
    expect(ids(both, "s1")).toEqual(["a"]);
    expect(ids(both, "s2")).toEqual(["a"]);
    expect(none.size).toBe(0);
    expect(one.size).toBe(1);
  });

  it("returns the same map when nothing changes", () => {
    const one = approvalsAfter(none, "s1", { type: "approval", id: "a" });
    expect(approvalsAfter(one, "s1", { type: "approval", id: "a" })).toBe(one);
    expect(approvalsAfter(one, "s1", { type: "approval_done", id: "zzz" })).toBe(one);
    expect(approvalsAfter(one, "s2", { type: "approval_done", id: "a" })).toBe(one);
    expect(approvalsAfter(one, "s1", { type: "tool" })).toBe(one);
    expect(approvalsAfter(none, "s1", { type: "done" })).toBe(none);
  });

  it("a finished turn takes its cards with it", () => {
    const one = approvalsAfter(approvalsAfter(none, "s1", { type: "approval", id: "a" }), "s2", { type: "approval", id: "b" });
    const after = approvalsAfter(one, "s1", { type: "done" });
    expect(after.has("s1")).toBe(false);
    expect(ids(after, "s2")).toEqual(["b"]);
  });

  it("a restarted window is told exactly which cards wait", () => {
    const known = approvalsAfter(none, "gone", { type: "approval", id: "x" });
    const snap = approvalsFromResync(known, [
      { session_id: "s1", approvals: [{ id: "a" }, { id: "b" }] },
      { session_id: "s2", approvals: [] },
    ]);
    // a session not listed has no turn in flight; one listed without cards waits on nothing
    expect([...snap.keys()]).toEqual(["s1"]);
    expect(ids(snap, "s1")).toEqual(["a", "b"]);
    // the same snapshot twice (StrictMode, a second resync): the same map back
    expect(approvalsFromResync(snap, [{ session_id: "s1", approvals: [{ id: "b" }, { id: "a" }] }])).toBe(snap);
    expect(approvalsFromResync(none, [])).toBe(none);
  });
});

describe("the map of every session", () => {
  const ctx = (over: Partial<AttentionContext> = {}): AttentionContext => ({
    running: new Set(),
    approvals: new Map(),
    queues: {},
    holds: new Map(),
    workflows: {},
    unseen: {},
    ...over,
  });
  const sessions = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }, { id: "f" }];

  it("reads each session's own state out of the app's", () => {
    const map = attentionMap(
      sessions,
      ctx({
        running: new Set(["a"]),
        approvals: new Map([["b", new Map([["x", "approval" as const]])]]),
        queues: { c: [{}, {}] },
        holds: new Map([["c", "failed" as const]]),
        workflows: { d: { status: "paused" as const } },
        unseen: { e: "ok" as const },
      })
    );
    expect(map.get("a")?.state).toBe("running");
    expect(map.get("b")).toEqual({ state: "needs-you", reason: "approval" });
    expect(map.get("c")).toEqual({ state: "needs-you", reason: "queue-failed" });
    expect(map.get("d")).toEqual({ state: "needs-you", reason: "workflow" });
    expect(map.get("e")?.state).toBe("done-unread");
    expect(map.get("f")).toEqual(IDLE);
  });

  it("knows a session's armed auto-continue", () => {
    const c = ctx({ unseen: { a: "limit" } });
    expect(attentionOf({ id: "a" }, c).state).toBe("needs-you");
    expect(attentionOf({ id: "a", resume_at: Date.now() + 60_000 }, c).state).toBe("idle");
  });

  it("is what the dock badge, the footer chip and the group pills count", () => {
    const map = attentionMap(sessions, ctx({ running: new Set(["a"]), unseen: { b: "limit", c: "error", d: "ok", e: "ok" } }));
    const states = [...map.values()].map((x) => x.state);
    expect(attentionCounts(states)).toMatchObject({ "needs-you": 1, error: 1, "done-unread": 2, running: 1, idle: 1, look: 2, top: "needs-you" });
  });
});

describe("the next session to open", () => {
  const at = (id: string, updated_at: number) => ({ id, updated_at });
  const byId = (o: Record<string, AttentionState>) =>
    new Map<string, Attention>(Object.entries(o).map(([id, state]) => [id, { state, reason: null }]));

  it("is the strongest state first, the one waiting longest within a state", () => {
    const sessions = [at("unread", 5), at("limit-new", 90), at("err", 10), at("limit-old", 20), at("idle", 1), at("run", 2)];
    const map = byId({ unread: "done-unread", "limit-new": "needs-you", err: "error", "limit-old": "needs-you", idle: "idle", run: "running" });
    expect(nextAttention(sessions, map, null)).toBe("limit-old");
  });

  it("walks through all of them on repeated clicks, starting after the one on screen", () => {
    const sessions = [at("a", 1), at("b", 2), at("c", 3), at("x", 4)];
    const map = byId({ a: "needs-you", b: "needs-you", c: "error", x: "idle" });
    expect(nextAttention(sessions, map, "x")).toBe("a");
    expect(nextAttention(sessions, map, "a")).toBe("b");
    expect(nextAttention(sessions, map, "b")).toBe("c");
    // after the last it wraps to the first
    expect(nextAttention(sessions, map, "c")).toBe("a");
  });

  it("is the only one even when it is the open one, and null when nothing wants a look", () => {
    expect(nextAttention([at("a", 1)], byId({ a: "needs-you" }), "a")).toBe("a");
    expect(nextAttention([at("a", 1), at("b", 2)], byId({ a: "running", b: "idle" }), null)).toBeNull();
    expect(nextAttention([], new Map(), null)).toBeNull();
    // a session the map doesn't know is idle
    expect(nextAttention([at("a", 1)], new Map(), null)).toBeNull();
  });
});

describe("what is kept between runs", () => {
  it("reads only well-formed entries and survives garbage", () => {
    expect(parseUnseen(null)).toEqual({});
    expect(parseUnseen("")).toEqual({});
    expect(parseUnseen("{not json")).toEqual({});
    expect(parseUnseen("[1,2]")).toEqual({});
    expect(parseUnseen('"x"')).toEqual({});
    expect(parseUnseen('{"a":"ok","b":"limit","c":"error","d":"nope","e":3,"f":null}')).toEqual({ a: "ok", b: "limit", c: "error" });
  });

  it("drops the sessions that are gone", () => {
    const raw = '{"a":"ok","b":"limit"}';
    expect(parseUnseen(raw, new Set(["b"]))).toEqual({ b: "limit" });
    const u = { a: "ok", b: "limit" };
    expect(pruneUnseen(u, new Set(["a", "b", "c"]))).toBe(u);
    expect(pruneUnseen(u, new Set(["a"]))).toEqual({ a: "ok" });
    expect(u).toEqual({ a: "ok", b: "limit" });
  });
});

describe("the badge's words", () => {
  it("says every reason in both languages", () => {
    const reasons = ["approval", "workflow", "queue-limit", "queue-failed", "limit", "error", "running", "unread"] as const;
    for (const lang of ["en", "tr"] as const) {
      const say = (k: Parameters<typeof t>[1]) => t(lang, k);
      const words = reasons.map((reason) => attentionLabel(say, { state: "needs-you", reason }));
      for (const w of words) expect(w.length).toBeGreaterThan(5);
      expect(new Set(words).size).toBe(reasons.length);
    }
    expect(attentionLabel((k) => t("en", k), IDLE)).toBe("");
    expect(attentionLabel((k) => t("en", k), { state: "needs-you", reason: "approval" })).toContain("approval");
    expect(attentionLabel((k) => t("tr", k), { state: "needs-you", reason: "approval" })).toContain("onay");
  });

  it("names the shapes in the group pill and the chip in both languages", () => {
    expect(t("en", "attn.group.one")).toContain("1 session");
    expect(t("en", "attn.group.many", { n: 3 })).toContain("3 sessions");
    expect(t("tr", "attn.group.many", { n: 3 })).toContain("3 oturum");
    expect(t("en", "attn.chip.many", { n: 4 })).toBe("4 need a look");
    expect(t("tr", "attn.chip.one")).toBe("1 oturum bekliyor");
  });
});
