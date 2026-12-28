import { describe, expect, it } from "vitest";
import type { Profile } from "./api";
import { t as translate } from "./i18n";
import {
  anchorOf,
  asksForApproval,
  automationAccounts,
  automationBranch,
  automationProblem,
  automationTitle,
  describeSchedule,
  dueAutomations,
  fmtAgo,
  fmtWhen,
  lastDue,
  LATE_LIMIT_MS,
  MAX_CONCURRENT,
  nextRunAt,
  nextRunFor,
  normalizeAutomation,
  parseTime,
  reasonKey,
  resultLine,
  runOutcome,
  scheduleProblem,
  slugOf,
  specFor,
  summaryOf,
  trimRuns,
  unreadCount,
  zonedEpoch,
  type Automation,
  type AutomationRun,
  type Schedule,
} from "./lib/automations";
import { parseSettingsImport, SettingsImportError } from "./lib/settings-import";

// The rules of scheduled runs: when a schedule is next due (across clock
// changes), which runs start / are skipped / were missed, what an account may
// run, and how a finished turn reads as a result.

const iso = (s: string) => Date.parse(s);
const H = 3_600_000;
const M = 60_000;
const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("en", key, vars);
const tr = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("tr", key, vars);

describe("times and schedules", () => {
  it("read a 24-hour time", () => {
    expect(parseTime("09:00")).toEqual({ h: 9, m: 0 });
    expect(parseTime("9:05")).toEqual({ h: 9, m: 5 });
    expect(parseTime("23:59")).toEqual({ h: 23, m: 59 });
    for (const bad of ["24:00", "12:60", "9", "9am", "", "ab:cd", "09:0"]) expect(parseTime(bad), bad).toBeNull();
    expect(parseTime(undefined)).toBeNull();
  });

  it("refuse an interval under 30 minutes or over a week, a bad time, no days", () => {
    expect(scheduleProblem({ kind: "every", minutes: 30 })).toBeNull();
    expect(scheduleProblem({ kind: "every", minutes: 10_080 })).toBeNull();
    expect(scheduleProblem({ kind: "every", minutes: 29 })).toBe("interval");
    expect(scheduleProblem({ kind: "every", minutes: 10_081 })).toBe("interval");
    expect(scheduleProblem({ kind: "every", minutes: 45.5 })).toBe("interval");
    expect(scheduleProblem({ kind: "daily", time: "9am" })).toBe("time");
    expect(scheduleProblem({ kind: "weekly", days: [], time: "09:00" })).toBe("days");
    expect(scheduleProblem({ kind: "weekly", days: [7], time: "09:00" })).toBe("days");
    expect(scheduleProblem({ kind: "weekly", days: [1, 3], time: "09:00" })).toBeNull();
    expect(scheduleProblem(null)).toBe("time");
    expect(nextRunAt({ kind: "every", minutes: 5 }, 0)).toBeNull();
  });
});

describe("the next run", () => {
  it("counts an interval from the moment given", () => {
    expect(nextRunAt({ kind: "every", minutes: 90 }, iso("2026-10-03T08:00:00Z"))).toBe(iso("2026-10-03T09:30:00Z"));
    expect(nextRunAt({ kind: "every", minutes: 30 }, iso("2026-10-03T08:00:00Z"))).toBe(iso("2026-10-03T08:30:00Z"));
  });

  it("is a wall-clock time in the zone: daily, weekdays, weekly", () => {
    const daily: Schedule = { kind: "daily", time: "09:00" };
    // Istanbul has no daylight time: 09:00 is 06:00 UTC
    expect(nextRunAt(daily, iso("2026-10-03T00:00:00Z"), "Africa/Nairobi")).toBe(iso("2026-10-03T06:00:00Z"));
    // exactly at the slot, the next one is tomorrow's (strictly after)
    expect(nextRunAt(daily, iso("2026-10-03T06:00:00Z"), "Africa/Nairobi")).toBe(iso("2026-10-04T06:00:00Z"));
    expect(nextRunAt(daily, iso("2026-10-03T05:59:59Z"), "Africa/Nairobi")).toBe(iso("2026-10-03T06:00:00Z"));
    // Friday 2026-10-02 after the time → weekdays skip the weekend (Monday 10-05)
    const wk: Schedule = { kind: "weekdays", time: "08:30" };
    expect(nextRunAt(wk, iso("2026-10-02T12:00:00Z"), "UTC")).toBe(iso("2026-10-05T08:30:00Z"));
    expect(nextRunAt(wk, iso("2026-10-05T08:30:00Z"), "UTC")).toBe(iso("2026-10-06T08:30:00Z"));
    // Mon + Wed: from Thursday the next is Monday; from Monday after the time, Wednesday
    const mw: Schedule = { kind: "weekly", days: [3, 1], time: "07:15" };
    expect(nextRunAt(mw, iso("2026-10-01T10:00:00Z"), "UTC")).toBe(iso("2026-10-05T07:15:00Z"));
    expect(nextRunAt(mw, iso("2026-10-05T08:00:00Z"), "UTC")).toBe(iso("2026-10-07T07:15:00Z"));
    // one weekly day, past its time today: the same day next week
    expect(nextRunAt({ kind: "weekly", days: [6], time: "09:00" }, iso("2026-10-03T10:00:00Z"), "UTC")).toBe(iso("2026-10-10T09:00:00Z"));
  });

  it("reads the date in the zone, not in UTC", () => {
    // 22:00 UTC on Oct 3 is already Oct 4, 01:00 in Istanbul: the next 09:00 there is Oct 4
    expect(nextRunAt({ kind: "daily", time: "09:00" }, iso("2026-10-03T22:00:00Z"), "Africa/Nairobi")).toBe(iso("2026-10-04T06:00:00Z"));
    // and 20:00 on Oct 3 in Los Angeles (PDT, UTC-7) is Oct 4 03:00 UTC: next 09:00 there is Oct 4 16:00 UTC
    expect(nextRunAt({ kind: "daily", time: "09:00" }, iso("2026-10-04T03:00:00Z"), "America/Los_Angeles")).toBe(iso("2026-10-04T16:00:00Z"));
  });

  it("uses this machine's zone without one", () => {
    const local = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime();
    expect(nextRunAt({ kind: "daily", time: "09:00" }, local(2026, 10, 3, 8, 0))).toBe(local(2026, 10, 3, 9, 0));
    expect(nextRunAt({ kind: "daily", time: "09:00" }, local(2026, 10, 3, 9, 30))).toBe(local(2026, 10, 4, 9, 0));
  });

  it("stays at 09:00 across a clock change (23- and 25-hour days)", () => {
    const daily: Schedule = { kind: "daily", time: "09:00" };
    const ny = "America/New_York";
    // spring forward, 2026-03-08: 09:00 is EST (UTC-5) on the 7th and EDT (UTC-4) on the 8th
    const mar7 = nextRunAt(daily, iso("2026-03-07T00:00:00Z"), ny)!;
    const mar8 = nextRunAt(daily, mar7, ny)!;
    expect(mar7).toBe(iso("2026-03-07T14:00:00Z"));
    expect(mar8).toBe(iso("2026-03-08T13:00:00Z"));
    expect(mar8 - mar7).toBe(23 * H);
    // fall back, 2026-11-01: 09:00 is EDT on the 31st and EST on the 1st
    const oct31 = nextRunAt(daily, iso("2026-10-31T00:00:00Z"), ny)!;
    const nov1 = nextRunAt(daily, oct31, ny)!;
    expect(oct31).toBe(iso("2026-10-31T13:00:00Z"));
    expect(nov1).toBe(iso("2026-11-01T14:00:00Z"));
    expect(nov1 - oct31).toBe(25 * H);
    // London goes forward on 2026-03-29, Auckland back on 2026-04-05
    expect(nextRunAt(daily, iso("2026-03-28T10:00:00Z"), "Europe/London")).toBe(iso("2026-03-29T08:00:00Z"));
    const akl = "Pacific/Auckland";
    const apr4 = nextRunAt(daily, iso("2026-04-03T12:00:00Z"), akl)!; // 09:00 NZDT (UTC+13)
    const apr5 = nextRunAt(daily, apr4, akl)!; // 09:00 NZST (UTC+12)
    expect(apr4).toBe(iso("2026-04-03T20:00:00Z"));
    expect(apr5).toBe(iso("2026-04-04T21:00:00Z"));
    expect(apr5 - apr4).toBe(25 * H);
  });

  it("runs a time the clocks skip right after the gap and one they repeat once", () => {
    const ny = "America/New_York";
    // 02:30 doesn't exist on 2026-03-08 (02:00 → 03:00): it runs at 03:30 EDT, the gap's length later
    expect(nextRunAt({ kind: "daily", time: "02:30" }, iso("2026-03-08T04:00:00Z"), ny)).toBe(iso("2026-03-08T07:30:00Z"));
    expect(zonedEpoch(2026, 3, 8, 2, 30, ny)).toBe(iso("2026-03-08T07:30:00Z"));
    // 01:30 happens twice on 2026-11-01: the first one (EDT, 05:30 UTC), once
    const first = nextRunAt({ kind: "daily", time: "01:30" }, iso("2026-11-01T00:00:00Z"), ny)!;
    expect(first).toBe(iso("2026-11-01T05:30:00Z"));
    expect(nextRunAt({ kind: "daily", time: "01:30" }, first, ny)).toBe(iso("2026-11-02T06:30:00Z"));
    // the clocks of Lord Howe Island move by half an hour
    const lh = "Australia/Lord_Howe";
    const a = nextRunAt({ kind: "daily", time: "09:00" }, iso("2026-04-03T12:00:00Z"), lh)!; // still +11:00
    const b = nextRunAt({ kind: "daily", time: "09:00" }, a, lh)!; // after the change: +10:30
    expect(a).toBe(iso("2026-04-03T22:00:00Z"));
    expect(b).toBe(iso("2026-04-04T22:30:00Z"));
  });

  it("an unknown zone name falls back to this machine's", () => {
    const local = new Date(2026, 9, 3, 9, 0).getTime();
    expect(nextRunAt({ kind: "daily", time: "09:00" }, new Date(2026, 9, 3, 8, 0).getTime(), "Nowhere/Land")).toBe(local);
  });
});

describe("which slot is due", () => {
  const daily: Schedule = { kind: "daily", time: "09:00" };
  it("is the latest one since the anchor; several that passed are one", () => {
    const anchor = iso("2026-10-01T10:00:00Z");
    expect(lastDue(daily, anchor, iso("2026-10-03T08:59:00Z"), "UTC")).toBe(iso("2026-10-02T09:00:00Z"));
    expect(lastDue(daily, anchor, iso("2026-10-03T09:00:00Z"), "UTC")).toBe(iso("2026-10-03T09:00:00Z"));
    expect(lastDue(daily, anchor, iso("2026-10-02T08:00:00Z"), "UTC")).toBeNull();
    // an interval has just the one
    expect(lastDue({ kind: "every", minutes: 60 }, iso("2026-10-03T00:00:00Z"), iso("2026-10-03T05:00:00Z"))).toBe(iso("2026-10-03T01:00:00Z"));
    expect(lastDue({ kind: "every", minutes: 60 }, iso("2026-10-03T00:00:00Z"), iso("2026-10-03T00:59:00Z"))).toBeNull();
  });

  it("finds the latest slot after a long absence without walking every day", () => {
    const anchor = iso("2025-01-01T00:00:00Z");
    expect(lastDue(daily, anchor, iso("2026-10-03T12:00:00Z"), "UTC")).toBe(iso("2026-10-03T09:00:00Z"));
    expect(lastDue({ kind: "weekly", days: [1], time: "09:00" }, anchor, iso("2026-10-03T12:00:00Z"), "UTC")).toBe(iso("2026-09-28T09:00:00Z"));
  });
});

const profile = (id: string, provider: Profile["provider"], hint: string | null = "me@x.dev"): Profile =>
  ({ id, provider, label: id, account_hint: hint, created_at: 0 }) as Profile;
const profiles = [
  profile("codex", "codex"),
  profile("claude", "claude"),
  profile("antigravity", "antigravity"),
  profile("qwen", "opencode", "kimi-code-plan-global"),
  profile("oc-plan", "opencode", "zai-coding-plan"),
  profile("oc-go", "opencode", "openai, opencode-go"),
  profile("out", "codex", null),
];

const auto = (over: Partial<Automation> = {}): Automation => ({
  id: "a1",
  name: "Morning check",
  prompt: "Check the dependencies.",
  profile_id: "codex",
  workdir: "/tmp/demo",
  schedule: { kind: "daily", time: "09:00" },
  mode: "readonly",
  enabled: true,
  armed_at: iso("2026-10-01T00:00:00Z"),
  ...over,
});
const run = (over: Partial<AutomationRun> = {}): AutomationRun => ({
  id: "r1",
  source: "automation",
  source_id: "a1",
  name: "Morning check",
  trigger: "schedule",
  status: "finished",
  mode: "readonly",
  created_at: iso("2026-10-02T09:00:05Z"),
  due_at: iso("2026-10-02T09:00:00Z"),
  read: false,
  ...over,
});
const ctx = (over: Partial<Parameters<typeof dueAutomations>[0]> = {}) => ({
  automations: [auto()],
  runs: [] as AutomationRun[],
  profiles,
  tz: "UTC",
  ...over,
});
const NOW = iso("2026-10-03T09:00:20Z");

describe("when an automation is due", () => {
  it("runs once the slot has come, and not before", () => {
    expect(dueAutomations(ctx(), NOW)).toEqual([{ kind: "run", automation: auto(), due_at: iso("2026-10-03T09:00:00Z") }]);
    const today = auto({ armed_at: iso("2026-10-03T00:00:00Z") });
    expect(dueAutomations(ctx({ automations: [today] }), iso("2026-10-03T08:59:59Z"))).toEqual([]);
    expect(dueAutomations(ctx({ automations: [today] }), iso("2026-10-03T09:00:00Z"))).toHaveLength(1);
  });

  it("counts from when it fired last, not from the slot before it", () => {
    // fired for today's slot already (a run record, or last_run_at): nothing is due
    const fired = run({ created_at: iso("2026-10-03T09:00:08Z"), due_at: iso("2026-10-03T09:00:00Z") });
    expect(dueAutomations(ctx({ runs: [fired] }), NOW)).toEqual([]);
    expect(dueAutomations(ctx({ automations: [auto({ last_run_at: iso("2026-10-03T09:00:08Z") })] }), NOW)).toEqual([]);
    // a settings file that came back from an older copy (old last_run_at): the inbox still knows
    expect(dueAutomations(ctx({ automations: [auto({ last_run_at: iso("2026-10-02T09:00:05Z") })], runs: [fired] }), NOW)).toEqual([]);
    // a person's "Run now" doesn't move the schedule
    const manual = run({ trigger: "manual", created_at: iso("2026-10-03T08:00:00Z") });
    expect(dueAutomations(ctx({ runs: [manual] }), NOW)).toHaveLength(1);
    expect(anchorOf(auto(), [manual])).toBe(iso("2026-10-01T00:00:00Z"));
  });

  it("never touches a disabled automation, and arms one that was never armed", () => {
    expect(dueAutomations(ctx({ automations: [auto({ enabled: false })] }), NOW)).toEqual([]);
    const fresh = auto({ armed_at: null, last_run_at: null });
    expect(dueAutomations(ctx({ automations: [fresh] }), NOW)).toEqual([{ kind: "arm", automation: fresh }]);
  });

  it("runs a late one once if it is less than 12 hours late, else it is missed", () => {
    expect(LATE_LIMIT_MS).toBe(12 * H);
    const slot = iso("2026-10-03T09:00:00Z");
    expect(dueAutomations(ctx(), slot + 12 * H)).toEqual([{ kind: "run", automation: auto(), due_at: slot }]);
    expect(dueAutomations(ctx(), slot + 12 * H + 1)).toEqual([{ kind: "missed", automation: auto(), due_at: slot }]);
    // three days closed: one decision, for the latest slot (the others are older still)
    const closed = dueAutomations(ctx(), iso("2026-10-06T10:00:00Z"));
    expect(closed).toEqual([{ kind: "run", automation: auto(), due_at: iso("2026-10-06T09:00:00Z") }]);
    // …and when even that one is too late, one "missed"
    expect(dueAutomations(ctx(), iso("2026-10-06T23:00:00Z"))).toEqual([{ kind: "missed", automation: auto(), due_at: iso("2026-10-06T09:00:00Z") }]);
    // an interval counts its first due time: a day closed on an hourly one is missed
    const hourly = auto({ schedule: { kind: "every", minutes: 60 }, armed_at: iso("2026-10-02T09:00:00Z") });
    expect(dueAutomations(ctx({ automations: [hourly] }), iso("2026-10-03T09:00:00Z"))[0].kind).toBe("missed");
  });

  it("skips a run whose previous run is still going (a person's Run now counts)", () => {
    const going = run({ status: "running", ended_at: null });
    expect(dueAutomations(ctx({ runs: [going] }), NOW)).toEqual([{ kind: "skip", automation: auto(), due_at: iso("2026-10-03T09:00:00Z"), reason: "overlap" }]);
    const manual = run({ status: "running", trigger: "manual" });
    expect(dueAutomations(ctx({ runs: [manual] }), NOW)[0]).toMatchObject({ kind: "skip", reason: "overlap" });
    // another automation's run doesn't block this one
    const other = run({ status: "running", source_id: "a2" });
    expect(dueAutomations(ctx({ runs: [other] }), NOW)[0].kind).toBe("run");
  });

  it("skips with the reason when the account is gone, signed out or can't do the mode", () => {
    const reason = (a: Partial<Automation>, extra: Partial<Parameters<typeof dueAutomations>[0]> = {}) => {
      const d = dueAutomations(ctx({ automations: [auto(a)], ...extra }), NOW)[0];
      return d.kind === "skip" ? d.reason : d.kind;
    };
    expect(reason({ profile_id: "removed" })).toBe("account");
    expect(reason({ profile_id: "out" })).toBe("account");
    expect(reason({ profile_id: "qwen" })).toBe("interactive");
    expect(reason({ profile_id: "oc-plan" })).toBe("interactive");
    expect(reason({ profile_id: "oc-go" })).toBe("run");
    expect(reason({ profile_id: "antigravity", mode: "readonly" })).toBe("readonly");
    expect(reason({ profile_id: "antigravity", mode: "branch" })).toBe("run");
    // a branch run has nobody to answer an account that asks before each action
    const asks = (p: Profile) => asksForApproval(p.provider, p.id === "claude" ? "default" : "acceptEdits");
    expect(reason({ profile_id: "claude", mode: "branch" }, { asks })).toBe("asks");
    expect(reason({ profile_id: "claude", mode: "readonly" }, { asks })).toBe("run");
    expect(reason({ profile_id: "codex", mode: "branch" }, { asks })).toBe("run");
  });

  it("holds the concurrency cap: nothing starts past it, the oldest slot goes first, the rest stay due", () => {
    expect(MAX_CONCURRENT).toBe(2);
    const many = [
      auto({ id: "late", schedule: { kind: "daily", time: "09:00" } }),
      auto({ id: "early", schedule: { kind: "daily", time: "03:00" } }),
      auto({ id: "mid", schedule: { kind: "daily", time: "06:00" } }),
    ];
    const ids = (d: ReturnType<typeof dueAutomations>) => d.filter((x) => x.kind === "run").map((x) => x.automation.id);
    expect(ids(dueAutomations(ctx({ automations: many }), NOW))).toEqual(["early", "mid"]);
    const one = [run({ id: "x", status: "running", source_id: "other" })];
    expect(ids(dueAutomations(ctx({ automations: many, runs: one }), NOW))).toEqual(["early"]);
    const two = [one[0], run({ id: "y", status: "running", source: "issue", source_id: "owner/repo#1" })];
    expect(dueAutomations(ctx({ automations: many, runs: two }), NOW)).toEqual([]);
    expect(ids(dueAutomations(ctx({ automations: many, cap: 3 }), NOW))).toEqual(["early", "mid", "late"]);
  });

  it("tells when it runs next", () => {
    // armed Oct 1 00:00 and not fired since: its first slot, long past, is due and waits to be picked up
    expect(nextRunFor(auto(), [], iso("2026-10-03T10:00:00Z"), "UTC")).toBe(iso("2026-10-01T09:00:00Z"));
    const settled = auto({ last_run_at: iso("2026-10-03T09:00:08Z") });
    expect(nextRunFor(settled, [], iso("2026-10-03T10:00:00Z"), "UTC")).toBe(iso("2026-10-04T09:00:00Z"));
    expect(nextRunFor(auto({ enabled: false }), [], NOW, "UTC")).toBeNull();
    // never armed: from now
    expect(nextRunFor(auto({ armed_at: null }), [], iso("2026-10-03T10:00:00Z"), "UTC")).toBe(iso("2026-10-04T09:00:00Z"));
  });
});

describe("what can be saved", () => {
  const ok = auto();
  it("refuses what has nothing to run", () => {
    expect(automationProblem(ok, profiles)).toBeNull();
    expect(automationProblem({ ...ok, name: " " }, profiles)).toBe("auto.err.name");
    expect(automationProblem({ ...ok, prompt: "" }, profiles)).toBe("auto.err.prompt");
    expect(automationProblem({ ...ok, workdir: "" }, profiles)).toBe("auto.err.folder");
    expect(automationProblem({ ...ok, profile_id: "gone" }, profiles)).toBe("auto.err.account");
    expect(automationProblem({ ...ok, profile_id: "out" }, profiles)).toBe("auto.err.account");
    expect(automationProblem({ ...ok, schedule: { kind: "every", minutes: 10 } }, profiles)).toBe("auto.err.interval");
    expect(automationProblem({ ...ok, schedule: { kind: "daily", time: "x" } }, profiles)).toBe("auto.err.time");
    expect(automationProblem({ ...ok, schedule: { kind: "weekly", days: [], time: "09:00" } }, profiles)).toBe("auto.err.days");
  });

  it("refuses accounts a person must drive, whatever the mode", () => {
    for (const id of ["qwen", "oc-plan"]) {
      expect(automationProblem({ ...ok, profile_id: id }, profiles), id).toBe("auto.err.interactive");
      expect(automationProblem({ ...ok, profile_id: id, mode: "branch" }, profiles), id).toBe("auto.err.interactive");
    }
    expect(automationProblem({ ...ok, profile_id: "oc-go" }, profiles)).toBeNull();
    expect(automationAccounts(profiles).map((p) => p.id)).toEqual(["codex", "claude", "antigravity", "oc-go"]);
  });

  it("read-only needs a provider that has such a mode; a branch needs an account that doesn't ask", () => {
    expect(automationProblem({ ...ok, profile_id: "antigravity" }, profiles)).toBe("auto.err.noReadOnly");
    expect(automationProblem({ ...ok, profile_id: "antigravity", mode: "branch" }, profiles)).toBeNull();
    const asks = () => true;
    expect(automationProblem({ ...ok, mode: "branch" }, profiles, asks)).toBe("auto.err.asks");
    expect(automationProblem({ ...ok, mode: "readonly" }, profiles, asks)).toBeNull();
    expect(asksForApproval("claude", "default")).toBe(true);
    expect(asksForApproval("codex", "supervised")).toBe(true);
    expect(asksForApproval("claude", "acceptEdits")).toBe(false);
    expect(asksForApproval("opencode", "default")).toBe(false);
  });

  it("reads a settings entry or leaves it out", () => {
    expect(normalizeAutomation({ ...auto(), extra: 1 })).toEqual({ ...auto(), last_run_at: null });
    expect(normalizeAutomation({ ...auto(), mode: "yolo" })).toBeNull();
    expect(normalizeAutomation({ ...auto(), schedule: { kind: "every", minutes: 5 } })).toBeNull();
    expect(normalizeAutomation({ ...auto(), enabled: undefined })?.enabled).toBe(true);
    expect(normalizeAutomation(null)).toBeNull();
    expect(normalizeAutomation({ id: "x" })).toBeNull();
  });
});

describe("importing a settings file", () => {
  const entry = (over: Record<string, unknown> = {}) => ({ ...auto(), ...over });
  const parsed = (list: unknown[]) => parseSettingsImport({ theme: "dark", automations: list }).automations;

  it("keeps a well-formed automation, switched off and without the anchors of another machine", () => {
    const [a] = parsed([entry({ last_run_at: 5, armed_at: 6, extra: 1 })])!;
    // a file can bring prompts that would run by themselves: they wait for a person to switch them on;
    // the other machine's last_run_at / armed_at stay behind (it counts from the moment it is switched on)
    expect(a).toEqual({
      id: "a1",
      name: "Morning check",
      prompt: "Check the dependencies.",
      profile_id: "codex",
      workdir: "/tmp/demo",
      schedule: { kind: "daily", time: "09:00" },
      mode: "readonly",
      enabled: false,
    });
    expect(parsed([entry({ enabled: undefined, schedule: { kind: "weekly", days: [1, 3], time: "7:30" } })])![0]).toMatchObject({
      enabled: false,
      schedule: { kind: "weekly", days: [1, 3], time: "7:30" },
    });
  });

  it("names the field of a broken one", () => {
    const field = (over: Record<string, unknown>) => {
      try {
        parsed([entry(over)]);
        return null;
      } catch (e) {
        return e instanceof SettingsImportError ? e.field : String(e);
      }
    };
    expect(field({ mode: "yolo" })).toBe("automations[0].mode");
    expect(field({ schedule: { kind: "yearly" } })).toBe("automations[0].schedule.kind");
    expect(field({ schedule: { kind: "every", minutes: "30" } })).toBe("automations[0].schedule.minutes");
    expect(field({ schedule: { kind: "daily", time: "nine" } })).toBe("automations[0].schedule.time");
    expect(field({ schedule: { kind: "weekly", days: "mon", time: "09:00" } })).toBe("automations[0].schedule.days");
    expect(field({ prompt: 3 })).toBe("automations[0].prompt");
    expect(field({ profile_id: undefined })).toBe("automations[0].profile_id");
  });
});

describe("what a run left", () => {
  const m = (role: string, kind: string, text: string, extra: Record<string, unknown> = {}) => ({ role, kind, text, ...extra }) as never;
  const turn = (files: number, total?: number) => ({
    duration_ms: 1000,
    steps: 2,
    files: Array.from({ length: files }, (_, i) => ({ path: `f${i}`, status: "M", added: 1, removed: 0 })),
    files_total: total,
  });

  it("is finished with the reply and the files it changed", () => {
    const o = runOutcome([m("user", "text", "go"), m("tool", "Bash", "ls"), m("agent", "text", "Two packages are old.", { turn: turn(3) })]);
    expect(o).toEqual({ status: "finished", reply: "Two packages are old.", error: "", files: 3 });
    // beyond the rows the footer keeps, the total counts
    expect(runOutcome([m("user", "text", "go"), m("agent", "text", "ok", { turn: turn(300, 412) })]).files).toBe(412);
    expect(runOutcome([m("user", "text", "go"), m("agent", "text", "ok")]).files).toBe(0);
  });

  it("is a usage limit or a failure when the turn ended with one", () => {
    expect(runOutcome([m("user", "text", "go"), m("system", "usagelimit", "You've hit your usage limit.")])).toMatchObject({
      status: "limit",
      error: "You've hit your usage limit.",
    });
    expect(runOutcome([m("user", "text", "go"), m("system", "error", "boom")])).toMatchObject({ status: "failed", error: "boom" });
    // a limit wins over a reply that came before it
    expect(runOutcome([m("user", "text", "go"), m("agent", "text", "half"), m("system", "usagelimit", "limit")]).status).toBe("limit");
  });

  it("is stopped when nothing came back, and says when the time limit did it", () => {
    expect(runOutcome([m("user", "text", "go")])).toMatchObject({ status: "stopped", error: "" });
    expect(runOutcome([m("user", "text", "go"), m("tool", "Bash", "ls")], true)).toMatchObject({ status: "stopped", error: "timeout" });
    expect(runOutcome([])).toMatchObject({ status: "stopped" });
  });

  it("looks only between the run's request and the next message of a person", () => {
    const o = runOutcome([
      m("user", "text", "the run"),
      m("agent", "text", "first answer"),
      m("user", "text", "a follow-up the person typed"),
      m("system", "error", "a later failure"),
    ]);
    expect(o).toMatchObject({ status: "finished", reply: "first answer" });
    // a second opinion's card isn't the reply
    expect(runOutcome([m("user", "text", "go"), m("agent", "second", "review")]).status).toBe("stopped");
  });

  it("reads as a short plain note", () => {
    expect(summaryOf("## Dependencies\n\n**Two** packages have `major` updates:\n- left-pad 2.0\n- chalk 6\nMore below.\nAnd more.")).toBe(
      "Dependencies\nTwo packages have major updates:\n- left-pad 2.0\n- chalk 6"
    );
    expect(summaryOf("```ts\nconst a = 1;\n```\nDone.")).toBe("const a = 1;\nDone.");
    expect(summaryOf("x".repeat(500), 20)).toBe(`${"x".repeat(20)}…`);
    expect(summaryOf("")).toBe("");
  });

  it("is a line the inbox and a notification can show", () => {
    const r = (over: Partial<AutomationRun>) => run(over);
    expect(resultLine(r({ status: "finished", files: 0 }), en)).toBe("Finished");
    expect(resultLine(r({ status: "finished", files: 1 }), en)).toBe("Finished · 1 file changed");
    expect(resultLine(r({ status: "finished", files: 4 }), en)).toBe("Finished · 4 files changed");
    expect(resultLine(r({ status: "skipped", reason: "overlap" }), en)).toBe("Skipped · The previous run was still going.");
    expect(resultLine(r({ status: "missed", reason: "late" }), en)).toBe("Missed · Renviel was closed or asleep when it was due.");
    expect(resultLine(r({ status: "failed", reason: "spawn failed\nmore" }), en)).toBe("Failed · spawn failed");
    expect(resultLine(r({ status: "limit", reason: null }), tr)).toBe("Kullanım limiti");
    expect(reasonKey("overlap")).toBe("auto.reason.overlap");
    expect(reasonKey("some free text")).toBeNull();
    expect(reasonKey(null)).toBeNull();
  });

  it("counts the unread, keeps the newest, never drops a run that is going", () => {
    const rows = [
      run({ id: "a", created_at: 3, read: false }),
      run({ id: "b", created_at: 2, read: true }),
      run({ id: "c", created_at: 1, status: "running", read: false }),
      run({ id: "d", created_at: 0, read: false }),
    ];
    expect(unreadCount(rows)).toBe(2);
    expect(trimRuns(rows, 2).map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(trimRuns(rows, 200).map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("names and wording", () => {
  it("makes a branch-safe stem, Turkish letters included", () => {
    expect(slugOf("Morning dependency check")).toBe("morning-dependency");
    expect(slugOf("Sabah ÇİĞDEM şüphesi")).toBe("sabah-cigdem-suphes");
    expect(slugOf("***")).toBe("run");
    expect(slugOf("a".repeat(40)).length).toBe(19);
    const at = new Date(2026, 9, 3, 9, 5).getTime();
    expect(automationBranch("Morning check", at)).toBe("auto-morning-check-1003-0905");
    expect(automationBranch("Morning check", at).length).toBeLessThanOrEqual(40);
    expect(automationBranch("A very long automation name indeed", at).length).toBeLessThanOrEqual(40);
  });

  it("titles the session with the name and the time", () => {
    const at = new Date(2026, 9, 3, 9, 5).getTime();
    expect(automationTitle("Morning check", at, "en")).toBe("Automation · Morning check · Oct 3, 09:05");
    expect(automationTitle("Sabah kontrolü", at, "tr", "Otomasyon")).toBe("Otomasyon · Sabah kontrolü · 3 Eki, 09:05");
    expect(automationTitle("x".repeat(60), at, "en")).toContain("…");
  });

  it("turns an automation into the run it asks for", () => {
    const at = new Date(2026, 9, 3, 9, 5).getTime();
    expect(specFor(auto({ mode: "branch" }), "schedule", at, at - 5000)).toEqual({
      source: "automation",
      source_id: "a1",
      name: "Morning check",
      prompt: "Check the dependencies.",
      profile_id: "codex",
      workdir: "/tmp/demo",
      mode: "branch",
      branch: "auto-morning-check-1003-0905",
      trigger: "schedule",
      due_at: at - 5000,
    });
    expect(specFor(auto(), "manual", at, at).branch).toBeUndefined();
  });

  it("says when, in the person's words", () => {
    const now = new Date(2026, 9, 3, 10, 0).getTime(); // Saturday
    const at = (d: number, h: number, m = 0) => new Date(2026, 9, d, h, m).getTime();
    expect(fmtWhen(at(3, 14, 30), "en", now)).toBe("Today 14:30");
    expect(fmtWhen(at(4, 9), "en", now)).toBe("Tomorrow 09:00");
    expect(fmtWhen(at(2, 9), "en", now)).toBe("Yesterday 09:00");
    expect(fmtWhen(at(6, 9), "en", now)).toBe("Tue 09:00");
    expect(fmtWhen(at(20, 9), "en", now)).toBe("Oct 20, 09:00");
    expect(fmtWhen(at(4, 9), "tr", now)).toBe("Yarın 09:00");
    expect(fmtWhen(at(3, 9), "tr", now)).toBe("Bugün 09:00");
    expect(fmtWhen(at(6, 9), "tr", now)).toBe("Sal 09:00");
  });

  it("says how long ago", () => {
    const now = Date.parse("2026-10-03T12:00:00Z");
    expect(fmtAgo(now - 10_000, now, "en")).toBe("now");
    expect(fmtAgo(now - 3 * M, now, "en")).toMatch(/3 min/);
    expect(fmtAgo(now - 5 * H, now, "en")).toMatch(/5 hr/);
    expect(fmtAgo(now - 2 * 24 * H, now, "en")).toMatch(/2 days/);
    expect(fmtAgo(now - 3 * M, now, "tr")).toMatch(/3 dk/);
  });

  it("describes a schedule in both languages", () => {
    const d = (s: Schedule, f = en, lang = "en") => describeSchedule(s, f, lang);
    expect(d({ kind: "every", minutes: 30 })).toBe("Every 30 minutes");
    expect(d({ kind: "every", minutes: 60 })).toBe("Every hour");
    expect(d({ kind: "every", minutes: 360 })).toBe("Every 6 hours");
    expect(d({ kind: "every", minutes: 90 })).toBe("Every 90 minutes");
    expect(d({ kind: "daily", time: "9:00" })).toBe("Every day at 09:00");
    expect(d({ kind: "weekdays", time: "08:30" })).toBe("Weekdays at 08:30");
    expect(d({ kind: "weekly", days: [3, 1, 0], time: "07:00" })).toBe("Every Mon, Wed, Sun at 07:00");
    expect(d({ kind: "every", minutes: 120 }, tr, "tr")).toBe("2 saatte bir");
    expect(d({ kind: "daily", time: "09:00" }, tr, "tr")).toBe("Her gün, saat 09:00");
    expect(d({ kind: "weekly", days: [1, 5], time: "09:00" }, tr, "tr")).toBe("Haftalık Pzt, Cum, saat 09:00");
  });
});

describe("token budgets (2026-12-09)", () => {
  it("skip a slot once the day's budget for unattended work is used up, after the account rules", () => {
    expect(dueAutomations(ctx({ paused: true }), NOW)).toEqual([
      { kind: "skip", automation: auto(), due_at: iso("2026-10-03T09:00:00Z"), reason: "daycap" },
    ]);
    // a signed-out account says so first: the budget isn't why it can't run
    expect(dueAutomations(ctx({ paused: true, automations: [auto({ profile_id: "out" })] }), NOW)[0]).toMatchObject({ reason: "account" });
    // a missed slot is still missed
    expect(dueAutomations(ctx({ paused: true }), iso("2026-10-03T21:00:01Z"))[0].kind).toBe("missed");
  });

  it("skip a task's slot once its own runs today reach its day budget; none set, nothing is counted", () => {
    const used = (n: number) => () => n;
    expect(dueAutomations(ctx({ dayUsed: used(10 ** 9) }), NOW)[0].kind).toBe("run");
    const capped = auto({ day_token_cap: 500_000 });
    expect(dueAutomations(ctx({ automations: [capped], dayUsed: used(499_999) }), NOW)[0].kind).toBe("run");
    expect(dueAutomations(ctx({ automations: [capped], dayUsed: used(500_000) }), NOW)).toEqual([
      { kind: "skip", automation: capped, due_at: iso("2026-10-03T09:00:00Z"), reason: "daybudget" },
    ]);
    // per task: another one's use is not this one's
    const two = [capped, auto({ id: "a2", day_token_cap: 500_000 })];
    const d = dueAutomations(ctx({ automations: two, dayUsed: (id) => (id === "a1" ? 600_000 : 0) }), NOW);
    expect(d.map((x) => [x.automation.id, x.kind])).toEqual([
      ["a1", "skip"],
      ["a2", "run"],
    ]);
  });

  it("give a run its token budget and keep a saved one; an older entry has none", () => {
    expect(specFor(auto({ token_cap: 200_000 }), "schedule", NOW, NOW).token_cap).toBe(200_000);
    expect("token_cap" in specFor(auto(), "schedule", NOW, NOW)).toBe(false);
    expect(normalizeAutomation({ ...auto(), token_cap: 200_000, day_token_cap: 0 })).toEqual({ ...auto(), last_run_at: null, token_cap: 200_000 });
    expect(normalizeAutomation({ ...auto(), token_cap: 5 })?.token_cap).toBe(1000);
  });

  it("say why in both languages", () => {
    for (const r of ["tokens", "daybudget", "daycap"]) {
      expect(reasonKey(r)).toBe(`auto.reason.${r}`);
      expect(en(reasonKey(r)!)).not.toBe(tr(reasonKey(r)!));
    }
    expect(resultLine(run({ status: "stopped", reason: "tokens" }), en)).toBe("Stopped · Stopped at its token budget.");
  });

  it("keep a budget through a settings import, and an entry without one reads as before", () => {
    const file = { theme: "dark", automations: [{ ...auto(), token_cap: 300_000, day_token_cap: null }, auto({ id: "a2" })] };
    const got = parseSettingsImport(file).automations!;
    expect(got[0]).toMatchObject({ token_cap: 300_000, day_token_cap: null, enabled: false });
    expect(JSON.parse(JSON.stringify(got[1]))).not.toHaveProperty("token_cap");
    expect(() => parseSettingsImport({ theme: "dark", automations: [{ ...auto(), token_cap: "lots" }] })).toThrow(SettingsImportError);
  });
});
