import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AWAY_MS,
  awayStep,
  BRIEF_ORDER,
  briefCounts,
  briefLine,
  buildBrief,
  comesBack,
  dayOf,
  hasNew,
  loadSeen,
  markSeen,
  noticeOn,
  setNoticeOn,
  RESET_FRESH_MS,
  runFailed,
  runOverBudget,
  todayItems,
  type BriefInputs,
} from "./lib/brief";
import { briefPrs, briefReviews, loadPrSeen, notePanel, noteReviewed, noteReviews, PR_SEEN_FRESH_MS } from "./lib/pr-seen";
import { mayOffer, setNever, setSuggestionsOn } from "./lib/agent-memory";
import { OPTIONAL_TOPICS } from "./lib/agents";
import { dict, LangContext, setCurrentLanguage, t } from "./i18n";
import { BriefPill } from "./components/BriefPill";
import type { Attention } from "./lib/attention";
import type { PrPanelData } from "./api";
import startSrc from "./components/StartView.tsx?raw";
import cardSrc from "./components/BriefPill.tsx?raw";
import avatarSrc from "./components/MyAvatar.tsx?raw";
import appSrc from "./App.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import agentSettingsSrc from "./components/AgentSettings.tsx?raw";
import inboxDialogSrc from "./components/PrInbox.tsx?raw";
import inboxSrc from "./components/PrInboxView.tsx?raw";
import scmSrc from "./components/SourceControl.tsx?raw";
import briefHookSrc from "./hooks/useBrief.ts?raw";

// The daily brief (2026-12-09): "what needs me", from what the app already
// knows, by no model and with nothing sent.
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
vi.stubGlobal("window", { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} });
beforeEach(() => store.clear());

const NOW = new Date(2026, 11, 9, 9, 0, 0).getTime();
const att = (m: Record<string, Attention["state"]>): Map<string, Attention> =>
  new Map(Object.entries(m).map(([id, state]) => [id, { state, reason: state === "needs-you" ? "approval" : state === "error" ? "error" : state === "done-unread" ? "unread" : null }]));
const base = (over: Partial<BriefInputs> = {}): BriefInputs => ({
  sessions: [],
  attention: new Map(),
  runs: [],
  prs: [],
  reviews: null,
  profiles: [],
  now: NOW,
  ...over,
});
const ses = (id: string, last_ts = 100, extra: object = {}) => ({ id, title: `T ${id}`, last_ts, ...extra });

describe("buildBrief", () => {
  it("says nothing when nothing needs the person", () => {
    expect(buildBrief(base({ sessions: [ses("a")], attention: att({ a: "idle" }) }))).toEqual([]);
    // a running turn is not news either
    expect(buildBrief(base({ sessions: [ses("a")], attention: att({ a: "running" }) }))).toEqual([]);
  });

  it("orders the lines by urgency, whatever order the sessions come in", () => {
    const items = buildBrief(
      base({
        // newest first: the unread one, then the failed one, then the waiting one
        sessions: [ses("u", 400), ses("e", 300), ses("w", 200), ses("pr", 100)],
        attention: att({ u: "done-unread", e: "error", w: "needs-you" }),
        runs: [
          { id: "r1", name: "Nightly", status: "finished", read: false },
          { id: "r2", name: "Deps", status: "failed", read: false },
        ],
        prs: [{ sessionId: "pr", number: 12, failing: 2 }],
        reviews: { sessionId: "pr", rows: [{ repo: "o/r", number: 7, title: "Fix" }] },
        profiles: [{ id: "p", provider: "claude", label: "Work", account_hint: "me@x.dev", quota: [{ window_minutes: 300, used_percent: 95, resets_at: String(NOW + 20 * 60e3) }] }],
      })
    );
    expect(items.map((i) => i.kind)).toEqual(["waiting", "failed", "runFailed", "ciFailing", "review", "unread", "results", "usageSoon"]);
    expect(BRIEF_ORDER.slice(0, 8)).toEqual(["waiting", "failed", "runFailed", "runBudget", "ciFailing", "review", "unread", "results"]);
  });

  it("counts several, names one, and opens the newest", () => {
    const [one] = buildBrief(base({ sessions: [ses("a")], attention: att({ a: "needs-you" }) }));
    expect(one).toMatchObject({ kind: "waiting", count: 1, label: "brief.waiting.one", vars: { title: "T a" }, target: { to: "session", id: "a" } });
    const [many] = buildBrief(base({ sessions: [ses("b", 200), ses("a", 100)], attention: att({ a: "needs-you", b: "needs-you" }) }));
    expect(many).toMatchObject({ count: 2, label: "brief.waiting.many", vars: { n: 2 }, target: { to: "session", id: "b" } });
  });

  it("leaves a scheduled run's session to its run, and archived unread sessions out", () => {
    const items = buildBrief(
      base({
        sessions: [ses("run"), ses("old", 1, { archived_at: 5 })],
        attention: att({ run: "error", old: "done-unread" }),
        runSessions: new Set(["run"]),
        runs: [{ id: "r", name: "Nightly", status: "failed", read: false, session_id: "run" }],
      })
    );
    expect(items.map((i) => i.kind)).toEqual(["runFailed"]);
    expect(items[0].target).toEqual({ to: "tasks" });
    // read or still running: nothing
    expect(buildBrief(base({ runs: [{ id: "r", name: "x", status: "failed", read: true }, { id: "s", name: "y", status: "running", read: false }] }))).toEqual([]);
  });

  it("counts a run that didn't run (skipped) or timed out with the failures, never as a result", () => {
    // automation-runner.ts: signed out / interactive-only → skipped, unread
    const skipped = buildBrief(base({ runs: [{ id: "k", name: "Nightly", status: "skipped", reason: "account", read: false }] }));
    expect(skipped.map((i) => i.kind)).toEqual(["runFailed"]);
    expect(skipped[0].vars).toEqual({ name: "Nightly" });
    const timeout = buildBrief(base({ runs: [{ id: "t", name: "Deps", status: "stopped", reason: "timeout", read: false }] }));
    expect(timeout.map((i) => i.kind)).toEqual(["runFailed"]);
    // the person stopped it: not news
    expect(buildBrief(base({ runs: [{ id: "s", name: "x", status: "stopped", reason: "stopped", read: false }] }))).toEqual([]);
    expect(["failed", "limit", "missed", "skipped"].every((status) => runFailed({ status }))).toBe(true);
    expect(runFailed({ status: "finished" })).toBe(false);
    for (const lang of ["en", "tr"] as const) expect(t(lang, "brief.runFailed.one", { name: "x" })).toMatch(lang === "en" ? /didn't run/ : /çalışmadı/);
  });

  it("gives a run the runner stopped at its token budget its own line, never a result", () => {
    // automation-runner.ts: past its cap → stopped, reason "tokens", unread
    const runs = [
      { id: "b", name: "Nightly", status: "stopped", reason: "tokens", read: false },
      { id: "f", name: "Deps", status: "failed", read: false },
      { id: "ok", name: "Lint", status: "finished", read: false },
    ];
    const items = buildBrief(base({ runs }));
    expect(items.map((i) => i.kind)).toEqual(["runFailed", "runBudget", "results"]);
    expect(items[1]).toMatchObject({ count: 1, label: "brief.runBudget.one", vars: { name: "Nightly" }, target: { to: "tasks" }, keys: ["run:b"] });
    expect(items[0].count).toBe(1);
    expect(items[2].count).toBe(1);
    // read: nothing; two: counted
    expect(buildBrief(base({ runs: [{ ...runs[0], read: true }] }))).toEqual([]);
    const two = buildBrief(base({ runs: [runs[0], { ...runs[0], id: "c" }] }));
    expect(two).toMatchObject([{ kind: "runBudget", count: 2, label: "brief.runBudget.many", vars: { n: 2 } }]);
    expect(runOverBudget({ status: "stopped", reason: "tokens" })).toBe(true);
    expect(runOverBudget({ status: "stopped", reason: "timeout" })).toBe(false);
    expect(runFailed({ status: "stopped", reason: "tokens" })).toBe(false);
    // the start card, the avatar's Today list and the come-back notification all word it
    for (const lang of ["en", "tr"] as const) {
      const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
      expect(briefLine(items[1], tr, () => "")).toMatch(lang === "en" ? /“Nightly”.*token budget/ : /“Nightly”.*token bütçesinde/);
      expect(briefCounts(two, tr)).toMatch(lang === "en" ? /^2 scheduled runs stopped at their token budget$/ : /^2 zamanlanmış çalıştırma token bütçesinde durduruldu$/);
    }
    expect(todayItems(items, new Set())).toHaveLength(3);
  });

  it("opens a pull request's panel or the inbox, only for sessions that are still there", () => {
    const items = buildBrief(
      base({
        sessions: [ses("s")],
        prs: [
          { sessionId: "s", number: 3, failing: 1 },
          { sessionId: "gone", number: 4, failing: 1 },
          { sessionId: "s", number: 5, failing: 0 },
        ],
        reviews: { sessionId: "s", rows: [{ repo: "o/r", number: 9, title: "x" }, { repo: "o/r", number: 10, title: "y" }] },
      })
    );
    expect(items[0]).toMatchObject({ kind: "ciFailing", count: 1, vars: { pr: 3 }, target: { to: "pr", sessionId: "s" } });
    expect(items[1]).toMatchObject({ kind: "review", count: 2, target: { to: "prInbox", sessionId: "s" } });
    expect(buildBrief(base({ reviews: { sessionId: "gone", rows: [{ repo: "o/r", number: 1, title: "x" }] } }))).toEqual([]);
  });

  it("counts a pull request once, however many sessions read it, by its link", () => {
    const url = "https://github.com/o/r/pull/3";
    const items = buildBrief(
      base({
        sessions: [ses("a"), ses("fork")],
        prs: [
          { sessionId: "a", number: 3, failing: 1, id: url },
          { sessionId: "fork", number: 3, failing: 2, id: url },
        ],
      })
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "ciFailing", count: 1, target: { to: "pr", sessionId: "a" }, keys: [`ci:${url}@2`] });
    // without a link (a watched read before any panel read), per session as before
    expect(buildBrief(base({ sessions: [ses("a"), ses("b")], prs: [{ sessionId: "a", number: 3, failing: 1 }, { sessionId: "b", number: 3, failing: 1 }] }))[0].count).toBe(2);
  });

  it("tells of a limit that reset lately or resets within the hour, for signed-in accounts near it", () => {
    const p = (quota: { window_minutes: number; used_percent: number; resets_at: string }[], hint: string | null = "me@x.dev") => ({ id: "p", provider: "codex" as const, label: "Work", account_hint: hint, quota });
    const at = (ms: number) => String(Math.round(ms / 1000));
    const reset = buildBrief(base({ profiles: [p([{ window_minutes: 300, used_percent: 100, resets_at: at(NOW - 3600e3) }])] }));
    expect(reset).toHaveLength(1);
    expect(reset[0]).toMatchObject({ kind: "usageReset", target: { to: "usage" } });
    expect(reset[0].at).toBe(NOW - 3600e3);
    // long ago, not near the line, signed out, far off: nothing
    expect(buildBrief(base({ profiles: [p([{ window_minutes: 300, used_percent: 100, resets_at: at(NOW - RESET_FRESH_MS - 60e3) }])] }))).toEqual([]);
    expect(buildBrief(base({ profiles: [p([{ window_minutes: 300, used_percent: 40, resets_at: at(NOW - 60e3) }])] }))).toEqual([]);
    expect(buildBrief(base({ profiles: [p([{ window_minutes: 300, used_percent: 100, resets_at: at(NOW - 60e3) }], null)] }))).toEqual([]);
    expect(buildBrief(base({ profiles: [p([{ window_minutes: 300, used_percent: 90, resets_at: at(NOW + 3 * 3600e3) }])] }))).toEqual([]);
    const soon = buildBrief(base({ profiles: [p([{ window_minutes: 300, used_percent: 90, resets_at: at(NOW + 30 * 60e3) }])] }));
    expect(soon[0]).toMatchObject({ kind: "usageSoon", count: 1 });
  });

  it("words its lines in both languages, with the reset time", () => {
    for (const lang of ["en", "tr"] as const) {
      setCurrentLanguage(lang);
      const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
      const [w, u] = buildBrief(
        base({
          sessions: [ses("a")],
          attention: att({ a: "needs-you" }),
          profiles: [{ id: "p", provider: "codex", label: "Work", account_hint: "me@x.dev", quota: [{ window_minutes: 300, used_percent: 90, resets_at: String(NOW + 30 * 60e3) }] }],
        })
      );
      expect(briefLine(w, tr, () => "09:30")).toContain("T a");
      expect(briefLine(u, tr, () => "09:30")).toContain("09:30");
      expect(briefCounts([w, u], tr)).toContain("1");
    }
    for (const kind of BRIEF_ORDER)
      for (const lang of ["en", "tr"] as const)
        for (const k of [`brief.${kind}.one`, `brief.${kind}.many`, `brief.short.${kind}.one`, `brief.short.${kind}.many`])
          expect((dict[lang] as Record<string, string>)[k], `${lang} ${k}`).toBeTruthy();
  });

  it("words the notification's counts for one and for several", () => {
    const en = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("en", k, v);
    const one = (kind: (typeof BRIEF_ORDER)[number], count: number) => ({ kind, count, label: `brief.${kind}.one` as const, vars: {}, target: { to: "usage" as const }, keys: [] });
    const single = briefCounts(BRIEF_ORDER.map((k) => one(k, 1)), en);
    // no "1 pull requests", "1 reviews", "1 limits", "1 scheduled runs"
    expect(single).not.toMatch(/\b1 \w*\s?(pull requests|reviews|limits|runs|results)\b/);
    expect(single).toContain("1 pull request with failing checks");
    expect(single).toContain("1 scheduled result");
    expect(briefCounts([one("ciFailing", 3), one("review", 2)], en)).toBe("3 pull requests with failing checks · 2 reviews waiting");
    // Turkish: every short line starts with its number, so none starts lowercase first in the body
    for (const kind of BRIEF_ORDER) for (const n of ["one", "many"]) expect((dict.tr as Record<string, string>)[`brief.short.${kind}.${n}`]).toMatch(/^(1|\{n\}) /);
  });
});

describe("Got it", () => {
  it("hides the card until something new arrives", () => {
    const one = buildBrief(base({ sessions: [ses("a", 100)], attention: att({ a: "needs-you" }) }));
    expect(hasNew(one, loadSeen())).toBe(true);
    markSeen(one);
    expect(hasNew(one, loadSeen())).toBe(false);
    // the same session waiting again after a newer row is new
    const again = buildBrief(base({ sessions: [ses("a", 300)], attention: att({ a: "needs-you" }) }));
    expect(hasNew(again, loadSeen())).toBe(true);
    // another thing beside the seen one is new too
    const more = buildBrief(base({ sessions: [ses("a", 100)], attention: att({ a: "needs-you" }), runs: [{ id: "r", name: "x", status: "finished", read: false }] }));
    expect(hasNew(more, loadSeen())).toBe(true);
  });

  it("brings the card back for more failing checks, not for fewer", () => {
    const at = (failing: number) => buildBrief(base({ sessions: [ses("s")], prs: [{ sessionId: "s", number: 3, failing, id: "u" }] }));
    markSeen(at(3));
    expect(hasNew(at(3), loadSeen())).toBe(false);
    expect(hasNew(at(1), loadSeen())).toBe(false);
    expect(hasNew(at(4), loadSeen())).toBe(true);
    // another pull request is new whatever its count
    expect(hasNew(buildBrief(base({ sessions: [ses("s")], prs: [{ sessionId: "s", number: 9, failing: 1, id: "v" }] })), loadSeen())).toBe(true);
  });

  it("Got it reads the brief, Not now turns it down: only Not now feeds the back-off", () => {
    const button = (id: string) => cardSrc.slice(cardSrc.lastIndexOf("<button", cardSrc.indexOf(`data-testid="${id}"`)), cardSrc.indexOf("</button>", cardSrc.indexOf(`data-testid="${id}"`)));
    expect(button("brief-got-it")).toContain("onClick={onGotIt}");
    expect(button("brief-got-it")).not.toMatch(/remember\(|data-outcome/);
    expect(button("brief-not-now")).toContain('remember("brief", "dismissed")');
  });

  it("says how many and the most urgent one; a single line says itself", () => {
    const pill = (n: Record<string, string>) =>
      renderToStaticMarkup(
        createElement(LangContext.Provider, { value: "en" }, createElement(BriefPill, { items: buildBrief(base({ sessions: Object.keys(n).map((id) => ses(id)), attention: att(n as never) })), onOpen: () => {}, onGotIt: () => {} }))
      );
    expect(pill({ a: "needs-you", b: "done-unread" })).toContain("2 notifications");
    const one = pill({ a: "needs-you" });
    expect(one).not.toContain("notifications");
    expect(one).toContain("waiting for you");
    expect(one).toContain("bg-warn-dot");
    expect(pill({ a: "done-unread" })).not.toContain("bg-warn-dot");
  });

  it("is an optional suggestion: the global switch, its own switch and Forget apply", () => {
    expect(OPTIONAL_TOPICS).toContain("brief");
    expect(mayOffer("brief")).toBe(true);
    setNever("brief", true);
    expect(mayOffer("brief")).toBe(false);
    setNever("brief", false);
    setSuggestionsOn(false);
    expect(mayOffer("brief")).toBe(false);
    setSuggestionsOn(true);
    for (const lang of ["en", "tr"] as const) {
      expect((dict[lang] as Record<string, string>)["sugg.topic.brief"]).toBeTruthy();
      expect((dict[lang] as Record<string, string>)["sugg.what.brief"]).toBeTruthy();
    }
  });
});

describe("pull requests the app already read", () => {
  const panel = (state: string, fails: number): PrPanelData =>
    ({
      status: "ok",
      message: null,
      pr: { number: 8, state },
      checks: [...Array(fails)].map((_, i) => ({ bucket: "fail", name: `c${i}`, workflow: "ci" })),
    }) as unknown as PrPanelData;

  it("keeps the panel's failing checks and the inbox's review list, while they are fresh", () => {
    notePanel("s", panel("OPEN", 2), NOW);
    noteReviews("s", [{ number: 1, title: "x", repo: "o/r", author: "a", updated_at: "", url: "", draft: false }, { number: 2, title: "d", repo: "o/r", author: "a", updated_at: "", url: "", draft: true }], NOW);
    const seen = loadPrSeen();
    expect(briefPrs(seen, [], NOW)).toEqual([{ sessionId: "s", number: 8, failing: 2 }]);
    expect(briefReviews(seen, NOW)?.rows.map((r) => r.number)).toEqual([1]);
    expect(briefPrs(seen, [], NOW + PR_SEEN_FRESH_MS + 1)).toEqual([]);
    expect(briefReviews(seen, NOW + PR_SEEN_FRESH_MS + 1)).toBeNull();
    // a watched pull request's latest read wins
    expect(briefPrs(seen, [{ sid: "s", pr: 8, failing: 0 }], NOW)).toEqual([{ sessionId: "s", number: 8, failing: 0 }]);
    // merged: dropped
    notePanel("s", panel("MERGED", 0), NOW);
    expect(loadPrSeen().checks).toEqual({});
  });

  it("drops a review sent from the inbox, and old panel reads at the next save", () => {
    noteReviews("s", [1, 2].map((number) => ({ number, title: "x", repo: "o/r", author: "a", updated_at: "", url: "", draft: false })), NOW);
    noteReviewed("o/r", 1);
    expect(loadPrSeen().reviews?.rows.map((r) => r.number)).toEqual([2]);
    // another repository's #2 is another pull request
    noteReviewed("o/other", 2);
    expect(loadPrSeen().reviews?.rows.map((r) => r.number)).toEqual([2]);
    expect(inboxSrc).toContain('if (kind !== "comment") noteReviewed(repo, number);');

    notePanel("old", panel("OPEN", 1), NOW);
    notePanel("new", panel("OPEN", 1), NOW + PR_SEEN_FRESH_MS + 1);
    expect(Object.keys(loadPrSeen().checks)).toEqual(["new"]);
  });

  it("keeps the pull request's link so the brief can count it once", () => {
    const p = { status: "ok", message: null, pr: { number: 8, state: "OPEN", url: "https://github.com/o/r/pull/8" }, checks: [{ bucket: "fail", name: "c", workflow: "ci" }] } as unknown as PrPanelData;
    notePanel("a", p, NOW);
    notePanel("fork", p, NOW);
    const prs = briefPrs(loadPrSeen(), [{ sid: "a", pr: 8, failing: 2 }], NOW);
    expect(prs.every((x) => x.id === "https://github.com/o/r/pull/8")).toBe(true);
    const items = buildBrief(base({ sessions: [ses("a"), ses("fork")], prs }));
    expect(items[0]).toMatchObject({ kind: "ciFailing", count: 1, keys: ["ci:https://github.com/o/r/pull/8@2"] });
  });

  it("is noted where the app reads, and nothing new is read for it", () => {
    expect(inboxDialogSrc).toContain('if (which === "review") noteReviews(sessionId, r);');
    expect(scmSrc).toContain("if (!folder) notePanel(sid, p);");
    for (const src of [briefHookSrc, cardSrc]) expect(src).not.toMatch(/api\.|invoke\(|fetch\(/);
  });
});

describe("the notification when the person comes back", () => {
  it("is off by default", () => {
    expect(noticeOn()).toBe(false);
    setNoticeOn(true);
    expect(noticeOn()).toBe(true);
    setNoticeOn(false);
    expect(noticeOn()).toBe(false);
  });

  it("comes after two hours away or on the first launch of a new day", () => {
    const today = dayOf(NOW);
    const yesterday = dayOf(NOW - 24 * 3600e3);
    expect(comesBack(null, NOW, true)).toBe(true);
    expect(comesBack({ leftAt: null, day: yesterday }, NOW, true)).toBe(true);
    expect(comesBack({ leftAt: null, day: today }, NOW, true)).toBe(false);
    expect(comesBack({ leftAt: NOW - AWAY_MS, day: today }, NOW, false)).toBe(true);
    expect(comesBack({ leftAt: NOW - AWAY_MS + 60e3, day: today }, NOW, false)).toBe(false);
    expect(comesBack({ leftAt: null, day: today }, NOW, false)).toBe(false);
  });

  it("leaves, comes back and counts time in a session window as being here (awayStep)", () => {
    const today = dayOf(NOW);
    const H = 3600e3;
    // launch in front on a new day: says it, and is in front
    let r = awayStep({ leftAt: null, day: dayOf(NOW - 24 * H) }, { kind: "launch", front: true }, NOW);
    expect(r).toEqual({ next: { leftAt: null, day: today }, say: true });
    // launch behind another app: away from now
    expect(awayStep(null, { kind: "launch", front: false }, NOW).next).toEqual({ leftAt: NOW, day: today });
    // leave, then back after 3 h: says it
    r = awayStep(r.next, { kind: "leave" }, NOW);
    expect(r.next.leftAt).toBe(NOW);
    expect(awayStep(r.next, { kind: "back" }, NOW + 3 * H)).toEqual({ next: { leftAt: null, day: today }, say: true });
    // a second leave keeps the first time
    expect(awayStep(r.next, { kind: "leave" }, NOW + H).next.leftAt).toBe(NOW);
    // in a session window for 2.5 h, then back: still here, nothing said
    let s = awayStep({ leftAt: null, day: today }, { kind: "leave" }, NOW);
    for (let m = 1; m <= 150; m++) s = awayStep(s.next, { kind: "inApp" }, NOW + m * 60e3);
    expect(s.next.leftAt).toBe(NOW + 150 * 60e3);
    expect(awayStep(s.next, { kind: "back" }, NOW + 151 * 60e3).say).toBe(false);
    // the session window, then another app for 2 h: coming back counts from the last minute in the app
    expect(awayStep(s.next, { kind: "back" }, NOW + 150 * 60e3 + AWAY_MS).say).toBe(true);
    // in front, a session window ping changes nothing
    expect(awayStep({ leftAt: null, day: today }, { kind: "inApp" }, NOW + H).next).toEqual({ leftAt: null, day: today });
  });

  it("asks the window's own front (not the page's focus) and whether a session window is in front", () => {
    expect(briefHookSrc).toContain('from "@/lib/window-front"');
    expect(briefHookSrc).toContain("watchFront(");
    expect(briefHookSrc).not.toContain('addEventListener("blur"');
    expect(appSrc).toContain("}, () => api.sessionWindowFocused());");
  });
});

describe("where it shows", () => {
  it("is a line under the start view's greeting, spoken by the person's avatar, behind the suggestion switches", () => {
    expect(cardSrc).toContain('remember("brief", "shown")');
    expect(cardSrc).toContain('remember("brief", "dismissed");');
    expect(cardSrc).toContain('remember("brief", "accepted");');
    expect(startSrc).toContain('mayOffer("brief")');
    expect(startSrc).toContain("brief.fresh");
    expect(appSrc).toContain("onBriefGotIt={() => markSeen(brief.items)}");
  });

  it("has a Today section in the avatar's flyout and a switch in Settings → Notifications", () => {
    expect(avatarSrc).toContain('t("brief.today")');
    expect(avatarSrc).toContain("todayItems(brief ?? [], new Set(rows.map((r) => r.id)))");
    expect(settingsSrc).toContain("<BriefNoticeRow T={T} />");
    expect(agentSettingsSrc).toContain("setNoticeOn");
  });

  it("adds under Today only what the flyout's list doesn't show", () => {
    const items = buildBrief(
      base({
        sessions: [ses("w"), ses("u")],
        attention: att({ w: "needs-you", u: "done-unread" }),
        runs: [{ id: "r", name: "x", status: "finished", read: false }],
      })
    );
    // every session has its row: only the run's line
    expect(todayItems(items, new Set(["w", "u"])).map((i) => i.kind)).toEqual(["results"]);
    // the list was cut before "u": its line comes back
    expect(todayItems(items, new Set(["w"])).map((i) => i.kind)).toEqual(["unread", "results"]);
  });

  it("opens what a line counts and sends nothing", () => {
    const open = appSrc.slice(appSrc.indexOf("const openBrief"), appSrc.indexOf("useBriefNotice("));
    expect(open).toContain("openSessionRef.current(target.id)");
    expect(open).toContain("openScheduled()");
    // at its results, that once
    expect(open).toContain("setScheduledResults(Date.now())");
    expect(appSrc).toContain("showResults={scheduledResults}");
    expect(appSrc).toContain("if (!scheduledOpen) setScheduledResults(0);");
    expect(open).toContain("openUsage()");
    expect(open).toContain('showPanel(l, "changes")');
    expect(open).toContain("setPrInboxOpen(true)");
    expect(open).not.toMatch(/send\(|sendTo\(/);
  });
});
