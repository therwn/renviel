import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckRun, PrDetail, PrPanelData, ReviewFeedback, Session } from "./api";
import { setCurrentLanguage } from "./i18n";
import {
  carryComments,
  eventText,
  isWatched,
  newFailures,
  newFeedback,
  putSnap,
  resetWatchCache,
  setWatched,
  snapOf,
  threadKey,
  watchedIds,
  watchEvents,
  watchSnap,
  watchTick,
  type WatchDeps,
  type WatchSnap,
} from "./lib/pr-watch";

// "Watch" on the pull-request panel: the diff between two reads, the store,
// and one pass of the poller against a fake app (it never sends: it fills the
// draft and tells).

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

const pr = (extra: Partial<PrDetail> = {}): PrDetail => ({
  number: 7,
  title: "Add PKCE",
  url: "https://github.com/o/r/pull/7",
  state: "OPEN",
  draft: false,
  review_decision: null,
  mergeable: "MERGEABLE",
  merge_state: "CLEAN",
  base: "main",
  head: "renviel/pkce",
  head_oid: "abc",
  cross_repo: false,
  auto_merge: false,
  ...extra,
});
const check = (name: string, bucket: string): CheckRun => ({
  name,
  workflow: "CI",
  state: bucket.toUpperCase(),
  bucket,
  link: `https://github.com/o/r/actions/runs/1/job/${name}`,
  description: "",
  started_at: null,
  completed_at: null,
});
const panel = (checks: CheckRun[], extra: Partial<PrDetail> = {}): PrPanelData => ({ status: "ok", message: null, pr: pr(extra), checks, forge: "github" });
const fb = (urls: string[]): ReviewFeedback => ({
  number: 7,
  threads: urls.map((url) => ({ path: "src/a.ts", line: 3, start_line: null, author: "rev", body: `fix ${url}`, replies: [], url })),
  reviews: [],
});

describe("what changed between two reads", () => {
  const base: WatchSnap = { pr: 7, failing: ["CI\tlint"], decision: "REVIEW_REQUIRED", comments: ["c1"] };

  it("the first read of a pull request says nothing", () => {
    const now = snapOf(panel([check("test", "fail")], { review_decision: "CHANGES_REQUESTED" }), fb(["c1", "c2"]))!;
    expect(watchEvents(null, now)).toEqual([]);
    // another pull request starts afresh
    expect(watchEvents({ ...base, pr: 6 }, now)).toEqual([]);
  });

  it("a check failing now that wasn't failing before", () => {
    const next = { ...base, failing: ["CI\tlint", "CI\ttest"] };
    expect(watchEvents(base, next)).toEqual([{ kind: "checks", names: ["CI\ttest"] }]);
    // still failing: no news; failing again after a re-run: news
    expect(watchEvents(next, next)).toEqual([]);
    const rerun = { ...base, failing: [] };
    expect(watchEvents(rerun, base)).toEqual([{ kind: "checks", names: ["CI\tlint"] }]);
  });

  it("changes requested where they weren't, and new comments", () => {
    const next = { ...base, decision: "CHANGES_REQUESTED", comments: ["c1", "c2", "c3"] };
    expect(watchEvents(base, next)).toEqual([{ kind: "changes" }, { kind: "comments", n: 2 }]);
    expect(watchEvents(next, next)).toEqual([]);
  });

  it("comments that couldn't be read are no news either way", () => {
    expect(watchEvents({ ...base, comments: null }, base)).toEqual([]);
    const unread = { ...base, comments: null };
    expect(watchEvents(base, unread)).toEqual([]);
    expect(carryComments(base, unread).comments).toEqual(["c1"]);
  });

  it("only an open pull request is watched", () => {
    expect(snapOf(panel([]), null)?.comments).toBeNull();
    expect(snapOf(panel([], { state: "MERGED" }), null)).toBeNull();
    expect(snapOf({ status: "no-pr", message: null, pr: null, checks: [] }, null)).toBeNull();
    expect(snapOf(panel([check("a", "fail"), check("a", "fail"), check("b", "pass")]), null)?.failing).toEqual(["CI\ta"]);
  });

  it("says what happened in the person's language", () => {
    setCurrentLanguage("en");
    expect(eventText(pr(), [{ kind: "checks", names: ["CI\ttest"] }, { kind: "comments", n: 2 }])).toBe(
      "#7: the check test failed. #7: 2 new review comments."
    );
    setCurrentLanguage("tr");
    expect(eventText(pr(), [{ kind: "changes" }])).toBe("#7: değişiklik istendi.");
  });
});

describe("the store", () => {
  beforeEach(() => {
    mem.clear();
    resetWatchCache();
  });
  it("keeps what is watched with its last read across a reload", () => {
    setWatched("s1", true, { pr: 7, failing: [], decision: null, comments: null });
    resetWatchCache();
    expect(isWatched("s1")).toBe(true);
    expect(watchSnap("s1")?.pr).toBe(7);
    putSnap("s2", null); // not watched: nothing kept
    expect(watchedIds()).toEqual(["s1"]);
    setWatched("s1", false);
    expect(isWatched("s1")).toBe(false);
  });
});

describe("one pass", () => {
  beforeEach(() => {
    mem.clear();
    resetWatchCache();
    setCurrentLanguage("en");
  });
  const session = { id: "s1", title: "PKCE", workdir: "/w/app" } as Session;

  function app(read: { panel: PrPanelData; fb: ReviewFeedback }) {
    const drafts: string[] = [];
    const told: string[] = [];
    const deps: WatchDeps = {
      sessions: () => [session],
      running: () => false,
      panel: vi.fn(async () => read.panel),
      feedback: vi.fn(async () => read.fb),
      failing: vi.fn(async () => [{ name: "test", workflow: "CI", link: "https://x/job", description: "", log: "boom", note: null }]),
      root: async () => "/w/app",
      draft: (_sid, text) => drafts.push(text),
      tell: (_s, p, events) => told.push(eventText(p, events)),
    };
    return { deps, drafts, told };
  }

  it("a second event drafts only what is new, and a reply in an old thread is news", async () => {
    const read = { panel: panel([check("a", "pending"), check("b", "pending")]), fb: fb(["c1"]) };
    const { deps, drafts, told } = app(read);
    deps.failing = vi.fn(async () =>
      read.panel.checks
        .filter((c) => c.bucket === "fail")
        .map((c) => ({ name: c.name, workflow: "CI", link: c.link, description: "", log: `log of ${c.name}`, note: null }))
    );
    setWatched("s1", true, snapOf(read.panel, null));
    await watchTick(deps); // baseline of the comments
    read.panel = panel([check("a", "fail"), check("b", "pending")]);
    await watchTick(deps);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toContain("log of a");
    // b fails later: a's log isn't drafted again
    read.panel = panel([check("a", "fail"), check("b", "fail")]);
    await watchTick(deps);
    expect(drafts).toHaveLength(2);
    expect(drafts[1]).toContain("log of b");
    expect(drafts[1]).not.toContain("log of a");
    // a new thread: only it goes in
    read.fb = fb(["c1", "c2"]);
    await watchTick(deps);
    expect(drafts[2]).toContain("fix c2");
    expect(drafts[2]).not.toContain("fix c1");
    // a reply in c1 (its first comment's link stays): news, c1 with its reply
    read.fb = { ...fb(["c1", "c2"]) };
    read.fb.threads[0] = { ...read.fb.threads[0], replies: [{ author: "rev", body: "still not fixed" }], comments: 2 };
    await watchTick(deps);
    expect(told.at(-1)).toBe("#7: a new review comment.");
    expect(drafts[3]).toContain("still not fixed");
    expect(drafts[3]).not.toContain("fix c2");
    expect(drafts).toHaveLength(4);
  });

  it("a check whose log rides on another check of its run gets that log", () => {
    const f = (name: string, log: string | null, note: string | null) => ({
      name,
      workflow: "CI",
      link: `https://github.com/o/r/actions/runs/9/job/${name}`,
      description: "",
      log,
      note,
    });
    const out = newFailures([f("a", "the run's log", null), f("b", null, "same-run")], ["CI\tb"]);
    expect(out).toEqual([{ ...f("b", "the run's log", null) }]);
  });

  it("changes requested with no new text bring the reviews that ask for them", () => {
    const prev: WatchSnap = { pr: 7, failing: [], decision: null, comments: ["r1"] };
    const feedback: ReviewFeedback = {
      number: 7,
      threads: [],
      reviews: [
        { author: "a", state: "CHANGES_REQUESTED", body: "tests please", url: "r1" },
        { author: "b", state: "COMMENTED", body: "nit", url: "r2" },
      ],
    };
    expect(newFeedback(prev, feedback, [{ kind: "changes" }]).reviews.map((r) => r.url)).toEqual(["r1"]);
    expect(newFeedback(prev, feedback, [{ kind: "comments", n: 1 }]).reviews.map((r) => r.url)).toEqual(["r2"]);
    expect(threadKey({ ...fb(["u"]).threads[0] })).toBe("u#1");
    expect(threadKey({ ...fb(["u"]).threads[0], comments: 9 })).toBe("u#9");
  });

  it("fills the draft with what failed and what reviewers asked, never more than once", async () => {
    const read = { panel: panel([check("test", "pending")]), fb: fb(["c1"]) };
    const { deps, drafts, told } = app(read);
    setWatched("s1", true, snapOf(read.panel, null));
    await watchTick(deps);
    // the comments' baseline: nothing to say yet
    expect(drafts).toEqual([]);
    read.panel = panel([check("test", "fail")], { review_decision: "CHANGES_REQUESTED" });
    read.fb = fb(["c1", "c2"]);
    await watchTick(deps);
    expect(told).toEqual(["#7: the check test failed. #7: changes were requested. #7: a new review comment."]);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toContain("boom");
    expect(drafts[1]).toContain("@src/a.ts");
    // nothing new: nothing again
    await watchTick(deps);
    expect(drafts).toHaveLength(2);
  });

  it("skips a session whose turn runs, and forgets a deleted one", async () => {
    const read = { panel: panel([check("test", "fail")]), fb: fb([]) };
    const { deps } = app(read);
    setWatched("s1", true, { pr: 7, failing: [], decision: null, comments: [] });
    await watchTick({ ...deps, running: () => true });
    expect(deps.panel).not.toHaveBeenCalled();
    setWatched("gone", true);
    await watchTick({ ...deps, sessions: () => [session] });
    expect(watchedIds()).toEqual(["s1"]);
  });

  it("a merged pull request leaves nothing to compare with", async () => {
    const read = { panel: panel([], { state: "MERGED" }), fb: fb([]) };
    const { deps, drafts } = app(read);
    setWatched("s1", true, { pr: 7, failing: [], decision: null, comments: [] });
    await watchTick(deps);
    expect(watchSnap("s1")).toBeNull();
    expect(isWatched("s1")).toBe(true);
    expect(drafts).toEqual([]);
  });
});
