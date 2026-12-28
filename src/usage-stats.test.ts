import { describe, expect, it } from "vitest";
import type { ChatMsg, Session, UsageStats } from "./api";
import {
  accountAttribution,
  accountKey,
  accountSlices,
  dayStart,
  keyProvider,
  topSessions,
  usageInWindow,
  type Attribute,
} from "./lib/usage-stats";
import { dailyActivity } from "./lib/usage-heatmap";
import { fmtQuota, quotaSourceNote, resetIn, windowExpired, windowLabel, windowLeft } from "./components/usage-ui";
import { setCurrentLanguage, t as tr } from "./i18n";

const DAY = 86400_000;
/** by provider only (what usage-stats does when no accounts are given) */
const byProvider: Attribute = (_s, who) => who.provider ?? "?";
// a fixed local noon, so day arithmetic doesn't depend on when tests run
const NOW = new Date(2026, 8, 25, 12, 0, 0).getTime();
const sec = (ms: number) => Math.floor(ms / 1000);

const user = (ms: number): ChatMsg => ({ role: "user", kind: "text", text: "hi", ts: sec(ms) });
const reply = (ms: number, tokens: number, model?: string): ChatMsg => ({
  role: "agent",
  kind: "text",
  text: "ok",
  ts: sec(ms),
  turn: { duration_ms: 1, steps: 0, tokens_in: tokens, tokens_out: 0, model },
});
const session = (id: string, messages: ChatMsg[], extra: Partial<Session> = {}): Session =>
  ({
    id,
    title: id,
    workdir: "/w",
    profile_id: "p",
    messages,
    handoffs: [],
    created_at: 0,
    updated_at: sec(NOW),
    ...extra,
  }) as Session;

describe("settings usage aggregation", () => {
  // three weeks old: 2 messages / 20M tokens back then, one message + turn today
  const old = session(
    "old",
    [user(NOW - 21 * DAY), reply(NOW - 21 * DAY, 10_000_000, "m1"), user(NOW - 20 * DAY), reply(NOW - 20 * DAY, 10_000_000, "m1"), user(NOW - 1000), reply(NOW - 500, 500, "m2")],
    { tokens_in: 20_000_500 }
  );
  const fallback = () => "cli-default";

  it("counts only what happened in the period", () => {
    const week = usageInWindow([old], dayStart(NOW, -6), Infinity, fallback);
    expect(week).toHaveLength(1);
    expect(week[0].msgs).toBe(1);
    expect(week[0].tokens).toBe(500);
    expect([...week[0].models]).toEqual([["m2", 500]]);
    expect(week[0].days.size).toBe(1);
    // the previous week saw nothing — not a "+huge %" baseline of 0
    expect(usageInWindow([old], dayStart(NOW, -13), dayStart(NOW, -6), fallback)).toEqual([]);
  });

  it("doesn't count a fork's copy of its parent's transcript again", () => {
    const parent = session(
      "parent",
      [user(NOW - 3 * DAY), reply(NOW - 3 * DAY + 60_000, 1000, "m1"), user(NOW - DAY - 60_000), reply(NOW - DAY, 2000, "m1")],
      { tokens_in: 3000 }
    );
    // forked right as the parent's last reply landed (same second): the
    // transcript is copied with its timestamps and TurnMeta, then the fork
    // runs one turn of its own today — its totals hold only that turn
    const fork = session("fork", [...parent.messages, user(NOW - 1000), reply(NOW - 500, 700, "m2")], {
      forked_from: "parent",
      created_at: sec(NOW - DAY),
      tokens_in: 700,
    });
    const week = usageInWindow([parent, fork], dayStart(NOW, -6), Infinity, fallback);
    const f = week.find((u) => u.session.id === "fork")!;
    expect(f).toMatchObject({ msgs: 1, tokens: 700 });
    expect([...f.models]).toEqual([["m2", 700]]);
    expect(week.reduce((n, u) => n + u.msgs, 0)).toBe(3);
    expect(week.reduce((n, u) => n + u.tokens, 0)).toBe(3700);
    // yesterday only the parent was active — not the fork as well
    const yesterday = usageInWindow([parent, fork], dayStart(NOW, -1), dayStart(NOW), fallback);
    expect(yesterday.map((u) => u.session.id)).toEqual(["parent"]);
    // all time: the fork's own turn, no "undated" backfill either
    expect(usageInWindow([fork], -Infinity, Infinity, fallback)[0].tokens).toBe(700);
    const days = dailyActivity([parent, fork], dayStart(NOW, -6), byProvider);
    expect([...days.values()].reduce((n, x) => n + x.tokens, 0)).toBe(3700);
    expect([dayStart(NOW, -3), dayStart(NOW, -1), dayStart(NOW)].map((d) => days.get(d)?.sessions)).toEqual([1, 1, 1]);
  });

  it("all time keeps lifetime tokens no turn carries", () => {
    // 1000 tokens backfilled from the CLI thread before per-turn tracking
    const s = session("b", [user(NOW - 2 * DAY), reply(NOW - 2 * DAY, 100)], { tokens_in: 1100 });
    const [u] = usageInWindow([s], -Infinity, Infinity, fallback);
    expect(u.tokens).toBe(1100);
    expect(u.models.get("cli-default")).toBe(1100);
  });

  it("dates activity by local calendar day", () => {
    const days = dailyActivity([old], dayStart(NOW, -6), byProvider);
    expect([...days.keys()]).toEqual([dayStart(NOW)]);
    expect(days.get(dayStart(NOW))).toMatchObject({ sessions: 1, tokens: 500 });
    // yesterday 23:30 lands on yesterday, not in "the last 24 h" of today
    const late = session("late", [user(dayStart(NOW) - 30 * 60_000)]);
    expect(dailyActivity([late], dayStart(NOW, -6), byProvider).get(dayStart(NOW, -1))?.sessions).toBe(1);
  });
});

describe("who spent what", () => {
  const profiles = [
    { id: "cx", provider: "codex", label: "Work" },
    { id: "cl", provider: "claude", label: "Personal" },
  ] as never[];
  const attr = accountAttribution(profiles);
  const fallback = () => "cli-default";
  const agent = (ms: number, tokens: number, provider: string, label: string, extra: Partial<ChatMsg> = {}, ms_ = 1000): ChatMsg => ({
    role: "agent",
    kind: "text",
    text: "ok",
    ts: sec(ms),
    provider: provider as never,
    profile_label: label,
    turn: { duration_ms: ms_, steps: 0, tokens_in: tokens, tokens_out: 0, model: provider === "codex" ? "gpt-5.5" : "claude-sonnet-5-5" },
    ...extra,
  });
  const limit = (ms: number, tokens: number): ChatMsg => ({
    role: "system",
    kind: "usagelimit",
    text: "limit",
    ts: sec(ms),
    turn: { duration_ms: 500, steps: 0, tokens_in: tokens, tokens_out: 0, model: "gpt-5.5" },
  });
  const divider = (ms: number, from: [string, string], to: [string, string]): ChatMsg => ({
    role: "system",
    kind: "switch",
    ts: sec(ms),
    text: JSON.stringify({ from: { provider: from[0], label: from[1] }, to: { provider: to[0], label: to[1] } }),
  });

  // Codex ran two turns and hit its limit (that turn has no reply, only the
  // limit row carrying its tokens); the session then moved to Claude
  const switched = session(
    "sw",
    [
      user(NOW - 3 * DAY),
      agent(NOW - 3 * DAY + 1000, 1000, "codex", "Work"),
      user(NOW - 2 * DAY),
      limit(NOW - 2 * DAY + 1000, 200),
      divider(NOW - 2 * DAY + 2000, ["codex", "Work"], ["claude", "Personal"]),
      user(NOW - DAY),
      agent(NOW - DAY + 1000, 5000, "claude", "Personal", {}, 60_000),
    ],
    { profile_id: "cl", tokens_in: 6200 }
  );

  it("splits a session that switched accounts between the accounts that ran its turns", () => {
    const [u] = usageInWindow([switched], -Infinity, Infinity, fallback, attr);
    expect(u.tokens).toBe(6200);
    expect(u.by.get(accountKey("codex", "p:cx"))).toEqual({ tokens: 1200, cost: expect.any(Number), msgs: 2 });
    expect(u.by.get(accountKey("claude", "p:cl"))).toEqual({ tokens: 5000, cost: expect.any(Number), msgs: 1 });
    // agent time is the turns' own durations
    expect(u.ms).toBe(1000 + 500 + 60_000);
    expect(accountSlices([u]).map((x) => [x.key, x.tokens, x.provider])).toEqual([
      [accountKey("claude", "p:cl"), 5000, "claude"],
      [accountKey("codex", "p:cx"), 1200, "codex"],
    ]);
  });

  it.each(["gemini", "cursor"])("keeps a removed provider's turns under that provider, not the session's current account (%s)", (id) => {
    // a session that ran on a removed provider and was later moved to Claude:
    // the Rust side keeps the unknown id in provider_id
    const gone = (ms: number, tokens: number): ChatMsg => ({
      ...agent(ms, tokens, "claude", "Old G"),
      provider: null,
      provider_id: id,
    });
    const s = session(
      "rm",
      [user(NOW - 3000), gone(NOW - 2000, 700), user(NOW - 1000), agent(NOW - 500, 300, "claude", "Personal")],
      { profile_id: "cl" }
    );
    const [u] = usageInWindow([s], -Infinity, Infinity, fallback, attr);
    expect(u.by.get(accountKey(id, "g:Old G"))?.tokens).toBe(700);
    expect(u.by.get(accountKey("claude", "p:cl"))?.tokens).toBe(300);
  });

  it("adds up CLI-reported costs and list-price estimates, and leaves unpriced turns out", () => {
    const withCost = (m: ChatMsg, cost_usd: number): ChatMsg => ({ ...m, turn: { ...m.turn!, cost_usd } });
    const s = session("mix", [
      user(NOW - 5000),
      // the CLI said $0.50 (the list price of these tokens would be 1000 × $3 / 1M)
      withCost(agent(NOW - 4000, 1000, "claude", "Personal", { turn: { duration_ms: 1, steps: 0, tokens_in: 1000, tokens_out: 0, model: "claude-sonnet-4-5" } }), 0.5),
      user(NOW - 3000),
      // nothing reported: 1M tokens of gpt-5 input at the list price = $1.25
      agent(NOW - 2000, 1_000_000, "codex", "Work", { turn: { duration_ms: 1, steps: 0, tokens_in: 1_000_000, tokens_out: 0, model: "gpt-5" } }),
      user(NOW - 1500),
      // nothing reported and no listed price: no cost at all
      agent(NOW - 1000, 700, "codex", "Work", { turn: { duration_ms: 1, steps: 0, tokens_in: 700, tokens_out: 0, model: "mystery-model" } }),
    ], { profile_id: "cx" });
    const [u] = usageInWindow([s], -Infinity, Infinity, fallback, attr);
    expect(u.cost).toBeCloseTo(1.75, 9);
    expect(u.priced).toBe(1_001_000);
    expect(u.tokens).toBe(1_001_700);
    expect(u.by.get(accountKey("claude", "p:cl"))?.cost).toBeCloseTo(0.5, 9);
    expect(u.by.get(accountKey("codex", "p:cx"))?.cost).toBeCloseTo(1.25, 9);
    expect(dailyActivity([s], dayStart(NOW), attr).get(dayStart(NOW))?.cost).toBeCloseTo(1.75, 9);
  });

  it("a second opinion is billed to its own account without taking the session over", () => {
    const s = session("sec", [
      user(NOW - 4000),
      agent(NOW - 3000, 100, "codex", "Work"),
      agent(NOW - 2000, 40, "claude", "Personal", { kind: "second" }),
      user(NOW - 1000),
    ], { profile_id: "cx" });
    const [u] = usageInWindow([s], -Infinity, Infinity, fallback, attr);
    expect(u.by.get(accountKey("claude", "p:cl"))).toEqual({ tokens: 40, cost: expect.any(Number), msgs: 0 });
    // both of the person's messages are Codex's
    expect(u.by.get(accountKey("codex", "p:cx"))).toMatchObject({ tokens: 100, msgs: 2 });
  });

  it("finds the account by provider + label, then the session's own profile, else marks it gone", () => {
    const s = session("a", [], { profile_id: "cx" });
    expect(attr(s, { provider: "claude", label: "Personal" })).toBe(accountKey("claude", "p:cl"));
    // renamed since: the old label matches nothing, the session's profile is that provider's
    expect(attr(s, { provider: "codex", label: "Old name" })).toBe(accountKey("codex", "p:cx"));
    expect(attr(s, { provider: null, label: null })).toBe(accountKey("codex", "p:cx"));
    // another provider's account that no longer exists
    expect(attr(s, { provider: "gemini", label: "Gone" })).toBe(accountKey("gemini", "g:Gone"));
    expect(keyProvider(accountKey("gemini", "g:Gone"))).toBe("gemini");
  });

  it("a provider filter keeps only what those accounts did — in totals and per day", () => {
    const onlyClaude = (key: string) => keyProvider(key) === "claude";
    const claude = usageInWindow([switched], -Infinity, Infinity, fallback, attr, onlyClaude);
    expect(claude).toHaveLength(1);
    expect(claude[0]).toMatchObject({ tokens: 5000, msgs: 1 });
    expect([...claude[0].models]).toEqual([["claude-sonnet-5-5", 5000]]);
    // Gemini did nothing: the session is not part of its picture at all
    expect(usageInWindow([switched], -Infinity, Infinity, fallback, attr, (k) => keyProvider(k) === "gemini")).toEqual([]);
    const week = dailyActivity([switched], dayStart(NOW, -6), attr, onlyClaude);
    expect([...week.values()].reduce((n, b) => n + b.tokens, 0)).toBe(5000);
    expect(week.get(dayStart(NOW, -1))?.sessions).toBe(1);
  });

  it("ranks the biggest sessions", () => {
    const wt = session("wt", [user(NOW - 500), agent(NOW - 400, 300, "codex", "Work")], {
      workdir: "/wt/branch-a",
      worktree: { repo: "/repo", branch: "renviel/x", base: "main" },
      profile_id: "cx",
    });
    const plain = session("plain", [user(NOW - 600), agent(NOW - 300, 100, "codex", "Work")], { workdir: "/repo", profile_id: "cx" });
    const other = session("other", [user(NOW - 200), agent(NOW - 100, 9000, "claude", "Personal")], { workdir: "/other", profile_id: "cl" });
    const all = usageInWindow([wt, plain, other, switched], -Infinity, Infinity, fallback, attr);
    expect(topSessions(all, 2).map((u) => u.session.id)).toEqual(["other", "sw"]);
    // a session with no tokens is no "biggest session"
    expect(topSessions(usageInWindow([session("chat", [user(NOW - 100)])], -Infinity, Infinity, fallback, attr), 5)).toEqual([]);
  });
});

describe("quota windows", () => {
  const future = String(sec(Date.now() + 3 * 3600_000));
  const past = String(sec(Date.now() - 3600_000));

  it("treats a window whose reset passed as reset", () => {
    const w = { window_minutes: 300, used_percent: 100, resets_at: past };
    expect(windowExpired(w)).toBe(true);
    expect(windowLeft(w)).toBe(100);
    expect(resetIn(past)).toBeNull();
    const live = { window_minutes: 300, used_percent: 70, resets_at: future };
    expect(windowExpired(live)).toBe(false);
    expect(windowLeft(live)).toBe(30);
    expect(resetIn(future)).not.toBeNull();
  });

  it("names a window by its length, a plan's own limit where the CLI gives none", () => {
    const label = (window_minutes: number) => windowLabel({ window_minutes, used_percent: 1, resets_at: null }, (k) => tr("en", k));
    expect([0, 1440, 10080, 43200].map(label)).toEqual(["Plan limit", "Daily", "Weekly", "Monthly"]);
    const q = [{ window_minutes: 300, used_percent: 5, resets_at: null }];
    const stats = { quota: q, quota_live: false } as UsageStats;
    expect(quotaSourceNote(stats, "grok", (k) => k)).toBe("usage.stale");
    expect(quotaSourceNote(stats, "claude", (k) => k)).toBe("usage.fromLastTurn");
  });

  it("leaves reset windows out of the account menu and dates far resets", () => {
    const n = Date.now();
    expect(fmtQuota([{ window_minutes: 300, used_percent: 100, resets_at: past }], n)).toBeNull();
    const week = String(sec(dayStart(n, 3) + 10 * 3600_000));
    const windows = [
      { window_minutes: 300, used_percent: 100, resets_at: past },
      { window_minutes: 10080, used_percent: 40, resets_at: week },
    ];
    // the percent sign follows the UI language: "40%" in English, "%40" in
    // Turkish. Both are set explicitly — the default ("system") follows
    // navigator.language, which Node derives from LANG, so a Turkish shell
    // failed the English check.
    const at = (lang: string) => {
      setCurrentLanguage(lang);
      return fmtQuota(windows, n)!;
    };
    try {
      const text = at("en");
      expect(text).toContain("40%");
      expect(text).not.toContain("100");
      const d = new Date(Number(week) * 1000).toLocaleDateString([], { month: "short", day: "numeric" });
      expect(text).toContain(d);
      expect(at("tr")).toContain("%40");
    } finally {
      setCurrentLanguage("system");
    }
  });
});
