import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Profile, Quota } from "./api";
import { dict, setCurrentLanguage } from "./i18n";
import {
  QUOTA_WARN_AT,
  evaluateWarnings,
  liveWindows,
  newCrossings,
  quotaWarning,
  quotaWarnings,
  tightestWindow,
  warnKey,
  warnSentence,
  warningKeys,
} from "./lib/quota-warn";
import { fmtResumeTime } from "./lib/resume";

const NOW = Date.UTC(2026, 9, 3, 12, 0, 0); // epoch ms
const sec = (ms: number) => String(Math.floor(ms / 1000));
const H = 3_600_000;
const win = (used: number, minutes = 300, resetsInMs: number | null = 2 * H): Quota => ({
  window_minutes: minutes,
  used_percent: used,
  resets_at: resetsInMs === null ? null : sec(NOW + resetsInMs),
});
const acct = (id: string, quota: Quota[] | null, over: Partial<Profile> = {}): Profile => ({
  id,
  provider: "claude",
  label: id,
  account_hint: `${id}@example.dev`,
  quota,
  created_at: 0,
  ...over,
});

beforeEach(() => setCurrentLanguage("en"));
afterEach(() => setCurrentLanguage("system"));

describe("quotaWarning", () => {
  it("is 80% of a window used", () => {
    expect(QUOTA_WARN_AT).toBe(0.8);
  });

  it("says nothing without data", () => {
    expect(quotaWarning({ quota: null }, NOW)).toBeNull();
    expect(quotaWarning({ quota: undefined }, NOW)).toBeNull();
    expect(quotaWarning({ quota: [] }, NOW)).toBeNull();
    expect(quotaWarning({}, NOW)).toBeNull();
  });

  it("stays quiet below the line and speaks at exactly 80%", () => {
    expect(quotaWarning({ quota: [win(79.9)] }, NOW)).toBeNull();
    const at = win(80);
    expect(quotaWarning({ quota: [at] }, NOW)).toBe(at);
    const over = win(80.0001);
    expect(quotaWarning({ quota: [over] }, NOW)).toBe(over);
    // a share past the end of the window still counts, once
    expect(quotaWarning({ quota: [win(103)] }, NOW)?.used_percent).toBe(103);
  });

  it("returns the tightest of several windows", () => {
    const five = win(85, 300, 2 * H);
    const week = win(92, 10080, 48 * H);
    expect(quotaWarning({ quota: [five, week] }, NOW)).toBe(week);
    expect(quotaWarning({ quota: [week, five] }, NOW)).toBe(week);
    // the tightest one is below the line: nothing is
    expect(quotaWarning({ quota: [win(50), win(79)] }, NOW)).toBeNull();
    // one over the line is enough, and it is the one returned
    expect(quotaWarning({ quota: [win(30, 10080), five] }, NOW)).toBe(five);
  });

  it("counts a window past its reset as reset", () => {
    const over = win(95, 300, -1_000); // reset a second ago
    expect(quotaWarning({ quota: [over] }, NOW)).toBeNull();
    // ...even though it would be the tightest
    const live = win(81, 10080, 5 * H);
    expect(quotaWarning({ quota: [over, live] }, NOW)).toBe(live);
    // a snapshot older than its reset: warns until the reset time, not after
    const snapshot = win(90, 300, 10 * 60_000);
    expect(quotaWarning({ quota: [snapshot] }, NOW)).toBe(snapshot);
    expect(quotaWarning({ quota: [snapshot] }, NOW + 10 * 60_000)).toBeNull();
    expect(quotaWarning({ quota: [snapshot] }, NOW + 11 * 60_000)).toBeNull();
  });

  it("reads a reset time in seconds or milliseconds, and keeps one it can't read", () => {
    const ms: Quota = { window_minutes: 300, used_percent: 90, resets_at: String(NOW + H) };
    expect(quotaWarning({ quota: [ms] }, NOW)).toBe(ms);
    expect(quotaWarning({ quota: [ms] }, NOW + 2 * H)).toBeNull();
    // no reset time: nothing says it is over
    const open = win(90, 300, null);
    expect(quotaWarning({ quota: [open] }, NOW)).toBe(open);
    const junk: Quota = { window_minutes: 300, used_percent: 90, resets_at: "soon" };
    expect(quotaWarning({ quota: [junk] }, NOW)).toBe(junk);
  });

  it("ignores a window without a usable number", () => {
    expect(quotaWarning({ quota: [{ window_minutes: 300, used_percent: Number.NaN, resets_at: null }] }, NOW)).toBeNull();
    expect(liveWindows([{ window_minutes: 300, used_percent: Number.NaN, resets_at: null }], NOW)).toEqual([]);
  });

  it("among windows used up equally, the one that resets later decides", () => {
    const soon = win(100, 300, 1 * H);
    const later = win(100, 10080, 40 * H);
    expect(quotaWarning({ quota: [soon, later] }, NOW)).toBe(later);
    expect(quotaWarnings([soon, later], NOW)).toEqual([later, soon]);
  });

  it("does not change the snapshot it reads", () => {
    const q = [win(50), win(90, 10080)];
    const copy = structuredClone(q);
    quotaWarnings(q, NOW);
    liveWindows(q, NOW);
    expect(q).toEqual(copy);
  });
});

describe("tightestWindow", () => {
  it("is the live window with the least room, never an expired one", () => {
    const five = win(38, 300, 2 * H);
    const week = win(61, 10080, 48 * H);
    expect(tightestWindow([five, week], NOW)).toBe(week);
    expect(tightestWindow([win(99, 300, -5), five], NOW)).toBe(five);
    expect(tightestWindow([win(99, 300, -5)], NOW)).toBeNull();
    expect(tightestWindow(null, NOW)).toBeNull();
    expect(tightestWindow([], NOW)).toBeNull();
  });
});

describe("one notification per window and reset", () => {
  const work = (used: number, resetsInMs = 2 * H) => acct("work", [win(used, 300, resetsInMs), win(20, 10080, 48 * H)]);

  it("remembers what the window opens to without announcing it", () => {
    const first = evaluateWarnings(null, [work(90)], NOW);
    expect(first.crossings).toEqual([]);
    expect([...first.seen]).toEqual([warnKey("work", win(90))]);
    // and a look right after finds nothing new either
    expect(evaluateWarnings(first.seen, [work(92)], NOW).crossings).toEqual([]);
  });

  it("announces a crossing once", () => {
    let look = evaluateWarnings(null, [work(62)], NOW);
    expect(look.seen.size).toBe(0);
    look = evaluateWarnings(look.seen, [work(71)], NOW);
    expect(look.crossings).toEqual([]);
    look = evaluateWarnings(look.seen, [work(80)], NOW);
    expect(look.crossings.map((c) => [c.profile.id, c.window.used_percent])).toEqual([["work", 80]]);
    // the same window going on to 89 and 98 says nothing more
    look = evaluateWarnings(look.seen, [work(89)], NOW);
    expect(look.crossings).toEqual([]);
    look = evaluateWarnings(look.seen, [work(98)], NOW);
    expect(look.crossings).toEqual([]);
  });

  it("announces the next window after a reset as a new crossing", () => {
    let look = evaluateWarnings(null, [work(10)], NOW);
    look = evaluateWarnings(look.seen, [work(85)], NOW);
    expect(look.crossings).toHaveLength(1);
    // five hours later the window has started over (it resets 5h after that)
    // and crosses again: a new reset time, a new notification
    const later = NOW + 5 * H;
    look = evaluateWarnings(look.seen, [work(30, 10 * H)], later);
    expect(look.crossings).toEqual([]);
    look = evaluateWarnings(look.seen, [work(84, 10 * H)], later);
    expect(look.crossings).toHaveLength(1);
    // the old snapshot read after its reset warns about nothing
    expect(evaluateWarnings(look.seen, [work(95, 2 * H)], later).crossings).toEqual([]);
  });

  it("takes a reset restated by a few seconds for the same window", () => {
    const a = acct("a", [{ window_minutes: 300, used_percent: 90, resets_at: sec(NOW + 2 * H) }]);
    const b = acct("a", [{ window_minutes: 300, used_percent: 91, resets_at: sec(NOW + 2 * H + 20_000) }]);
    expect(warnKey("a", a.quota![0])).toBe(warnKey("a", b.quota![0]));
    // another window length is another notification
    expect(warnKey("a", win(90, 10080))).not.toBe(warnKey("a", win(90, 300)));
    // and so is another account
    expect(warnKey("b", win(90))).not.toBe(warnKey("a", win(90)));
  });

  it("only looks at signed-in accounts", () => {
    const out = acct("out", [win(95)], { account_hint: null });
    expect(warningKeys([out], NOW)).toEqual([]);
    expect(newCrossings([out], new Set(), NOW)).toEqual([]);
  });

  it("names the tightest new window of an account, and remembers all of them", () => {
    const both = acct("both", [win(85, 300), win(93, 10080, 48 * H)]);
    const look = evaluateWarnings(new Set(), [both], NOW);
    expect(look.crossings.map((c) => c.window.window_minutes)).toEqual([10080]);
    expect(look.seen.size).toBe(2);
    // the 5h window was remembered with the week: it isn't announced later
    expect(evaluateWarnings(look.seen, [both], NOW).crossings).toEqual([]);
  });

  it("keeps one entry per account", () => {
    const one = acct("one", [win(90)]);
    const two = acct("two", [win(88)]);
    const look = evaluateWarnings(new Set(), [one, two, acct("none", null)], NOW);
    expect(look.crossings.map((c) => c.profile.id)).toEqual(["one", "two"]);
  });
});

describe("what the chip and the notification say", () => {
  const profile = { provider: "claude" as const, label: "Work" };

  it("is the account, what is left and when it resets — and nothing about what to do", () => {
    const w = win(88, 300, 95 * 60_000);
    const time = fmtResumeTime(NOW + 95 * 60_000, "en", NOW);
    expect(warnSentence(profile, w, NOW, "en")).toBe(`Claude · Work: 12% left, resets ${time}`);
    expect(warnSentence(profile, win(88, 300, null), NOW, "en")).toBe("Claude · Work: 12% left");
  });

  it("speaks Turkish when the app does", () => {
    setCurrentLanguage("tr");
    expect(warnSentence(profile, win(88, 300, null), NOW, "tr")).toBe("Claude · Work: %12 kaldı");
    expect(warnSentence(profile, win(88, 300, 95 * 60_000), NOW, "tr")).toMatch(/^Claude · Work: %12 kaldı, .+ sıfırlanır$/);
  });

  it("never nudges anyone toward another account", () => {
    // the strings of this feature, both languages: facts of the snapshot only
    // (getting past one account's limit with another of the same provider is
    // what the providers' terms forbid)
    const both: [string, string][] = [...Object.entries(dict.en), ...Object.entries(dict.tr)];
    const mine = both.filter(([k]) => k.startsWith("quota.") || k.startsWith("acct."));
    expect(mine.length).toBeGreaterThan(10);
    for (const [k, v] of mine) {
      expect(v, k).not.toMatch(/switch|another account|other account|rotate|spare|alternate|başka bir hesaba|geç(in|iş)\b/i);
      expect(v, k).not.toContain("—");
    }
  });
});
