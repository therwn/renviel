import { describe, expect, it } from "vitest";
import type { ChatMsg, Profile, Quota, Session } from "./api";
import {
  armTime,
  dueResumes,
  endsInUsageLimit,
  fmtResumeTime,
  lastUserRequest,
  parseDuration,
  parseResetAt,
  quotaResetAt,
  RESUME_GRACE_MS,
  RESUME_MAX_AHEAD_MS,
  RESUME_OVERDUE_MS,
  resetCandidate,
} from "./lib/resume";

// "Continue automatically after the limit's reset": what the limit messages
// of the CLIs say about when it lifts, which armed sessions are due, and what
// is never automatic.

// 2026-10-01 12:00 UTC = 15:00 in Istanbul (UTC+3, no daylight time) = 08:00 in New York (EDT)
const NOW = Date.parse("2026-10-01T12:00:00Z");
const H = 3_600_000;
const iso = (s: string) => Date.parse(s);

describe("durations", () => {
  it("are read in the forms the CLIs print", () => {
    expect(parseDuration("2 hours 14 minutes")).toBe((2 * 60 + 14) * 60_000);
    expect(parseDuration("2 hours and 14 minutes")).toBe((2 * 60 + 14) * 60_000);
    expect(parseDuration("1h25m30s")).toBe(((60 + 25) * 60 + 30) * 1000);
    expect(parseDuration("90 seconds")).toBe(90_000);
    expect(parseDuration("34.5s.")).toBe(34_500);
    expect(parseDuration("2 days, 3 hours, 5 mins")).toBe(((2 * 24 + 3) * 60 + 5) * 60_000);
    expect(parseDuration("250ms")).toBe(250);
    expect(parseDuration("3h")).toBe(3 * H);
    // not a duration: another word, a unit that runs into letters, nothing
    expect(parseDuration("5 files")).toBeNull();
    expect(parseDuration("5 months")).toBeNull();
    expect(parseDuration("soon")).toBeNull();
    expect(parseDuration("")).toBeNull();
  });
});

describe("when a limit message says the limit lifts", () => {
  it("counts a stated wait from when the message was printed", () => {
    const at = (text: string) => parseResetAt(text, NOW);
    expect(at("You've hit your usage limit. Try again in 2 hours 14 minutes.")).toBe(NOW + (2 * 60 + 14) * 60_000);
    expect(at("Rate limit reached. Retry after 90 seconds")).toBe(NOW + 90_000);
    expect(at("Please retry in 34.5s")).toBe(NOW + 34_500);
    expect(at("Your quota will reset after 1h25m30s.")).toBe(NOW + 5130_000);
    expect(at("5-hour limit reached ∙ resets in 3h")).toBe(NOW + 3 * H);
    expect(at("Try again in 2 days 3 hours 5 minutes.")).toBe(NOW + ((2 * 24 + 3) * 60 + 5) * 60_000);
    // with no introducing word
    expect(at("Too many requests, in 3h")).toBe(NOW + 3 * H);
  });

  it("reads a clock time in the zone the message names (Claude: resets 5pm (Africa/Nairobi))", () => {
    const at = (text: string, now = NOW) => parseResetAt(text, now);
    // it is 15:00 in Istanbul: 5pm is two hours away
    expect(at("You've hit your limit · resets 5pm (Africa/Nairobi)")).toBe(iso("2026-10-01T14:00:00Z"));
    expect(at("Claude usage limit reached. Your limit will reset at 5:30 PM (Africa/Nairobi).")).toBe(iso("2026-10-01T14:30:00Z"));
    // already past today (21:00 there): the next 5pm is tomorrow's
    expect(at("resets 5pm (Africa/Nairobi)", iso("2026-10-01T18:00:00Z"))).toBe(iso("2026-10-02T14:00:00Z"));
    // 24-hour, am/pm edge cases and the other zones
    expect(at("resets 15:00 (UTC)")).toBe(iso("2026-10-01T15:00:00Z"));
    expect(at("resets 12am (UTC)")).toBe(iso("2026-10-02T00:00:00Z"));
    expect(at("resets 12pm (UTC)", iso("2026-10-01T11:00:00Z"))).toBe(iso("2026-10-01T12:00:00Z"));
    expect(at("resets 5pm (America/New_York)")).toBe(iso("2026-10-01T21:00:00Z"));
    // across a daylight-time change: 9am on the morning the clocks go back is EST
    expect(at("resets 9am (America/New_York)", iso("2026-11-01T04:00:00Z"))).toBe(iso("2026-11-01T14:00:00Z"));
    // the time itself is this exact moment: nothing ahead
    expect(at("resets 3:00 PM (Africa/Nairobi)")).toBeNull();
  });

  it("reads a date with the time (Claude's other-day form, Codex's Oct 6th, 2026 3:10 PM)", () => {
    const at = (text: string) => parseResetAt(text, NOW);
    expect(at("Weekly limit reached ∙ resets Oct 8, 10am (Africa/Nairobi)")).toBe(iso("2026-10-08T07:00:00Z"));
    expect(at("resets Oct 8 at 10:30am (Africa/Nairobi)")).toBe(iso("2026-10-08T07:30:00Z"));
    expect(at("resets 8 Oct 10am (UTC)")).toBe(iso("2026-10-08T10:00:00Z"));
    expect(at("resets October 7th, 2026 9:15 PM (UTC)")).toBe(iso("2026-10-07T21:15:00Z"));
    // a date that went by this year is next year's — far beyond a limit window
    expect(at("resets Sep 20, 3pm (UTC)")).toBeNull();
  });

  it("falls back to this machine's clock without a zone (Codex: Try again at 3:10 PM.)", () => {
    const at = parseResetAt("You've hit your usage limit. Try again at 3:10 PM.", NOW)!;
    const d = new Date(at);
    expect([d.getHours(), d.getMinutes()]).toEqual([15, 10]);
    expect(at).toBeGreaterThan(NOW);
    expect(at - NOW).toBeLessThanOrEqual(24 * H);
    const dated = new Date(parseResetAt("Try again at Oct 6th, 2026 3:10 PM.", NOW)!);
    expect([dated.getFullYear(), dated.getMonth(), dated.getDate(), dated.getHours(), dated.getMinutes()]).toEqual([2026, 9, 6, 15, 10]);
    // a zone the runtime doesn't know is ignored, not guessed
    const unknown = new Date(parseResetAt("resets 5pm (Nowhere/Land)", NOW)!);
    expect([unknown.getHours(), unknown.getMinutes()]).toEqual([17, 0]);
  });

  it("reads ISO timestamps, with or without a zone", () => {
    const at = (text: string) => parseResetAt(text, NOW);
    expect(at("Limit reached, retry at 2026-10-01T15:00:00Z")).toBe(iso("2026-10-01T15:00:00Z"));
    expect(at("resets 2026-10-01 18:00 +0300")).toBe(iso("2026-10-01T15:00:00Z"));
    expect(at("resets 2026-10-01T18:00:00+03:00")).toBe(iso("2026-10-01T15:00:00Z"));
    const local = new Date(at("retry at 2026-10-02T09:30:00")!);
    expect([local.getDate(), local.getHours(), local.getMinutes()]).toEqual([2, 9, 30]);
    // one that is over, or only a log's time stamp from earlier
    expect(at("resets 2026-09-30T00:00:00Z")).toBeNull();
    expect(at("2026-10-01T10:00:00Z error: rate limit")).toBeNull();
  });

  it("says nothing when the message has no time, it is not a time, or it is too far off", () => {
    for (const text of [
      "You've hit your usage limit.",
      "Try again later.",
      "rate limit exceeded",
      "resets 5", // a bare number is no time
      "resets 25:00",
      "resets in 5 months",
      "",
    ]) {
      expect(parseResetAt(text, NOW), text).toBeNull();
    }
    // beyond what a limit window is (the backend refuses it too)
    expect(parseResetAt("resets in 30 days", NOW)).toBeNull();
    expect(parseResetAt("resets in 8 days", NOW)).toBe(NOW + 8 * 86_400_000);
    expect(RESUME_MAX_AHEAD_MS).toBe(8 * 86_400_000);
  });

  // The error text of a CLI is stored whole: a long run of blanks after a date
  // used to cost time cubic in its length (three adjacent \s* in front of a
  // digit that never came).
  it("stays fast on long runs of blanks after a date, a duration or a trigger word", () => {
    const blanks = " ".repeat(5000);
    const slow: string[] = [
      `resets Oct 5${blanks}x`,
      `resets Oct 5${blanks}`,
      `Try again at 5 Oct${blanks}!`,
      `resets Oct 5, 2026${blanks}x`,
      `try again in 2 hours${blanks}x`,
      `try again in 2 hours ,${blanks}x`,
      `resets ${blanks}`,
      `${"resets ".repeat(600)}Oct 5${blanks}`,
      `resets Oct 5${"\n \t".repeat(2000)}x`,
    ];
    const t0 = performance.now();
    for (const text of slow) parseResetAt(text, NOW);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it("reads the time of a long message from its end, and a folded run of blanks the same", () => {
    const long = `${"x ".repeat(5000)}You've hit your limit · resets 5pm (Africa/Nairobi)`;
    expect(parseResetAt(long, NOW)).toBe(iso("2026-10-01T14:00:00Z"));
    expect(parseResetAt("resets   Oct   8,    10am", NOW)).toBe(parseResetAt("resets Oct 8, 10am", NOW));
  });
});

describe("the quota snapshot", () => {
  const q = (used: number, minsFromNow: number, window = 300): Quota => ({
    window_minutes: window,
    used_percent: used,
    resets_at: String(Math.floor(NOW / 1000) + minsFromNow * 60),
  });

  it("gives the earliest future reset of a window that is used up", () => {
    expect(quotaResetAt([q(100, 90), q(100, 40), q(61, 5, 10080)], NOW)).toBe(NOW + 40 * 60_000);
    // nothing used up, a reset that already happened, a missing time
    expect(quotaResetAt([q(99, 90), q(61, 5)], NOW)).toBeNull();
    expect(quotaResetAt([q(100, -10)], NOW)).toBeNull();
    expect(quotaResetAt([{ window_minutes: 300, used_percent: 100, resets_at: null }], NOW)).toBeNull();
    expect(quotaResetAt(null, NOW)).toBeNull();
    // a window further away than a limit lasts isn't trusted
    expect(quotaResetAt([q(100, 9 * 24 * 60, 43200)], NOW)).toBeNull();
    // epoch milliseconds are read too
    expect(quotaResetAt([{ window_minutes: 300, used_percent: 100, resets_at: String(NOW + 1000 * 60) }], NOW)).toBe(NOW + 60_000);
  });

  it("is the second source: the message wins when it has a time still ahead", () => {
    const quota = [q(100, 40)];
    expect(resetCandidate("resets 5pm (Africa/Nairobi)", quota, NOW, NOW)).toBe(iso("2026-10-01T14:00:00Z"));
    // no time in the text: the snapshot
    expect(resetCandidate("You've hit your usage limit.", quota, NOW, NOW)).toBe(NOW + 40 * 60_000);
    // a time that has gone by since the message: the snapshot (or nothing)
    expect(resetCandidate("try again in 2 minutes", quota, NOW - H, NOW)).toBe(NOW + 40 * 60_000);
    expect(resetCandidate("try again in 2 minutes", null, NOW - H, NOW)).toBeNull();
    expect(resetCandidate("", [], NOW, NOW)).toBeNull();
  });

  it("is armed a moment after the reset", () => {
    expect(armTime(NOW)).toBe(NOW + RESUME_GRACE_MS);
    expect(RESUME_GRACE_MS).toBe(30_000);
  });
});

const profile = (id: string, provider: Profile["provider"], hint: string | null = "x"): Profile => ({
  id,
  provider,
  label: id,
  account_hint: hint,
  created_at: 0,
});
const msg = (role: ChatMsg["role"], kind: string, text = "", extra: Partial<ChatMsg> = {}): ChatMsg => ({ role, kind, text, ts: 0, ...extra });
const limited = (): ChatMsg[] => [
  msg("user", "text", "Refactor the auth middleware"),
  msg("tool", "Edit", "x"),
  msg("system", "usagelimit", "You've hit your limit · resets 5pm"),
];
const session = (id: string, over: Partial<Session> = {}): Session =>
  ({
    id,
    title: id,
    workdir: "/tmp",
    profile_id: "claude",
    messages: limited(),
    handoffs: [],
    created_at: 0,
    updated_at: 0,
    resume_at: NOW - 60_000,
    ...over,
  }) as Session;
const ctx = (over: Partial<Parameters<typeof dueResumes>[2]> = {}) => ({
  running: () => false,
  busy: () => false,
  profiles: [profile("claude", "claude"), profile("qwen", "opencode", "kimi-code-plan-global"), profile("oc", "opencode", "zai-coding-plan"), profile("oc2", "opencode", "openai, opencode-go")],
  ...over,
});

describe("the sessions that are due", () => {
  it("fire once their time has come, while idle and still at the limit", () => {
    const r = dueResumes([session("a"), session("later", { resume_at: NOW + 5 * 60_000 }), session("none", { resume_at: null })], NOW, ctx());
    expect(r.fire.map((s) => s.id)).toEqual(["a"]);
    expect(r.drop).toEqual([]);
  });

  it("wait while a turn or a workflow owns the session", () => {
    expect(dueResumes([session("a")], NOW, ctx({ running: (id) => id === "a" }))).toEqual({ fire: [], drop: [] });
    expect(dueResumes([session("a")], NOW, ctx({ busy: () => true }))).toEqual({ fire: [], drop: [] });
  });

  it("drop an arming that is more than 12 hours late instead of firing it", () => {
    expect(RESUME_OVERDUE_MS).toBe(12 * H);
    const just = session("just", { resume_at: NOW - 12 * H });
    const late = session("late", { resume_at: NOW - 12 * H - 1 });
    const r = dueResumes([just, late], NOW, ctx());
    expect(r.fire.map((s) => s.id)).toEqual(["just"]);
    expect(r.drop.map((s) => s.id)).toEqual(["late"]);
  });

  it("drop an arming whose session moved on, or whose account is gone", () => {
    const moved = session("moved", { messages: [...limited(), msg("user", "text", "never mind")] });
    const gone = session("gone", { profile_id: "removed" });
    const nothingToSend = session("empty", { messages: [msg("system", "usagelimit", "limit")] });
    const r = dueResumes([moved, gone, nothingToSend], NOW, ctx());
    expect(r.fire).toEqual([]);
    expect(r.drop.map((s) => s.id)).toEqual(["moved", "gone", "empty"]);
  });

  it("never fire for an automation or issue-queue run, and drop its arming", () => {
    const r = dueResumes([session("run"), session("mine")], NOW, ctx({ unattended: (id) => id === "run" }));
    expect(r.fire.map((s) => s.id)).toEqual(["mine"]);
    expect(r.drop.map((s) => s.id)).toEqual(["run"]);
  });

  it("never fire for an account a person must drive — and drop it even before its time", () => {
    // OpenCode coding plans; an OpenCode account with only opencode-go and a pay-per-token one are fine
    const r = dueResumes(
      [session("qwen", { profile_id: "qwen" }), session("plan", { profile_id: "oc", resume_at: NOW + H }), session("go", { profile_id: "oc2" })],
      NOW,
      ctx()
    );
    expect(r.drop.map((s) => s.id)).toEqual(["qwen", "plan"]);
    expect(r.fire.map((s) => s.id)).toEqual(["go"]);
  });

  it("sees the usage-limit marker past a second opinion's card", () => {
    const msgs = [...limited(), msg("agent", "second", "review")];
    expect(endsInUsageLimit(msgs)?.text).toMatch(/hit your limit/);
    expect(endsInUsageLimit([...limited(), msg("agent", "text", "ok")])).toBeNull();
    expect(endsInUsageLimit([])).toBeNull();
    expect(dueResumes([session("a", { messages: msgs })], NOW, ctx()).fire).toHaveLength(1);
  });

  it("repeat the last user request with its attachments, where it sits", () => {
    const msgs = [
      msg("user", "text", "first"),
      msg("agent", "text", "ok"),
      msg("user", "text", "second", { attachments: ["/tmp/a.png"] }),
      msg("tool", "Bash", "ls"),
      msg("system", "usagelimit", "limit"),
    ];
    expect(lastUserRequest(msgs)).toEqual({ index: 2, text: "second", attachments: ["/tmp/a.png"] });
    expect(lastUserRequest([msg("system", "usagelimit", "limit")])).toBeNull();
    expect(lastUserRequest([msg("user", "text", "x")])).toEqual({ index: 0, text: "x", attachments: [] });
  });
});

describe("how the armed time reads", () => {
  it("is the clock time on the same day and carries the date on another", () => {
    const at = new Date(2026, 9, 1, 17, 5).getTime();
    const now = new Date(2026, 9, 1, 12, 0).getTime();
    expect(fmtResumeTime(at, "en-GB", now)).toBe("17:05");
    const other = new Date(2026, 9, 8, 10, 0).getTime();
    expect(fmtResumeTime(other, "en-GB", now)).toMatch(/8 Oct.*10:00/);
    expect(fmtResumeTime(other, "tr", now)).toMatch(/8 Eki.*10:00/);
  });
});
