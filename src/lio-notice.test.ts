import { describe, expect, it } from "vitest";
import { QUIET, lioNow, lioStep, noticeOf, type LioEvent, type LioState } from "./lib/lio-notice";
import { briefBeside, type BriefItem } from "./lib/brief";
import balloon from "./components/LioBalloon.tsx?raw";
import browser from "./components/BrowserView.tsx?raw";
import { dict } from "./i18n";

const ask = (id: string, card = `${id}1`): LioEvent => ({ type: "asked", notice: { sessionId: id, cardId: card, kind: "approval", detail: `do ${card}` } });
/** `waiting`: "a1 b1" = session a waits on card a1, b on b1 */
const look = (waiting: string, o: Partial<{ onScreen: string[]; greeted: boolean }> = {}): LioEvent => {
  const map = new Map<string, Map<string, "approval">>();
  for (const c of waiting.split(" ").filter(Boolean)) map.set(c[0], new Map([...(map.get(c[0]) ?? []), [c, "approval" as const]]));
  return { type: "look", waiting: map, onScreen: [], greeted: false, ...o };
};
const run = (...e: LioEvent[]): LioState => e.reduce(lioStep, QUIET);
const now = (s: LioState) => {
  const n = lioNow(s);
  return n && `${n.notice.sessionId}${n.folded ? " folded" : ""}`;
};

describe("the avatar's balloon", () => {
  it("shows once the session is seen waiting, and goes when it no longer is", () => {
    // the request comes a moment before the session's state
    expect(now(run(ask("a"), look("")))).toBeNull();
    expect(run(ask("a"), look(""))).toHaveLength(1);
    expect(now(run(ask("a"), look("a1")))).toBe("a");
    expect(run(ask("a"), look("a1"), look(""))).toEqual(QUIET);
    expect(run(ask("a"), { type: "unseen" })).toEqual(QUIET);
  });
  it("goes when its session comes on screen or its list is opened", () => {
    expect(run(ask("a"), look("a1", { onScreen: ["a"] }))).toEqual(QUIET);
    expect(run(ask("a"), look("a1"), { type: "drop" })).toEqual(QUIET);
  });
  it("folds on Later and stays folded while it waits; a newer request opens it again", () => {
    const folded = run(ask("a"), look("a1"), { type: "fold" });
    expect(lioStep(folded, look("a1"))).toBe(folded);
    expect(now(folded)).toBe("a folded");
    expect(now(run(ask("a"), look("a1"), { type: "fold" }, ask("b"), look("a1 b1")))).toBe("b");
    // told again after a reload: still put away
    expect(lioStep(folded, ask("a"))).toBe(folded);
  });
  it("keeps the first request when the second is answered", () => {
    const two = run(ask("a"), look("a1"), ask("b"), look("a1 b1"));
    expect(now(two)).toBe("b");
    expect(now(lioStep(two, look("a1")))).toBe("a folded");
    expect(now(lioStep(two, { type: "drop", sessionId: "b" }))).toBe("a folded");
  });
  it("changes its words, not itself, for the same session's next card", () => {
    const next = run(ask("a"), look("a1"), ask("a", "a2"));
    expect(next).toMatchObject([{ seen: true, folded: false, notice: { cardId: "a2" } }]);
    // the newer one answered elsewhere: it says the older one again
    expect(lioStep(next, look("a1"))).toMatchObject([{ seen: true, notice: { cardId: "a1", detail: "do a1" } }]);
    // a card it never announced: its kind, nothing quoted
    expect(lioStep(next, look("a3"))).toMatchObject([{ notice: { cardId: "a3", detail: null } }]);
  });
  it("doesn't open over the start view's greeting, nor after leaving it", () => {
    const s = run(ask("a"), look("a1", { greeted: true }));
    expect(now(s)).toBe("a folded");
    expect(now(lioStep(s, look("a1")))).toBe("a folded");
  });
  it("counts the others beside it, without its own session", () => {
    const it2 = { kind: "waiting", count: 2, label: "brief.waiting.many", vars: { n: 2 }, target: { to: "session", id: "a" }, keys: [], ids: ["a", "b"] } as BriefItem;
    expect(briefBeside([it2], "a", (id) => `T${id}`)).toMatchObject([{ count: 1, label: "brief.waiting.one", vars: { title: "Tb" }, target: { id: "b" } }]);
    expect(briefBeside([{ ...it2, ids: ["a"] }], "a", String)).toEqual([]);
  });
  it("says what is asked on one line, hidden characters written out", () => {
    const e = { type: "approval" as const, id: "1", kind: "command", title: "npm test\n  && echo \u202Eok" };
    expect(noticeOf("a", e)).toEqual({ sessionId: "a", cardId: "1", kind: "approval", detail: "npm test && echo <U+202E>ok" });
    expect(noticeOf("a", { ...e, title: "x".repeat(400) }).detail!.length).toBeLessThan(170);
    expect(noticeOf("a", { ...e, kind: "question", title: "q", body: "not json" })).toEqual({ sessionId: "a", cardId: "1", kind: "question", detail: null });
  });
  it("only opens and folds: it never answers", () => {
    expect(balloon).not.toMatch(/answerApproval|answerQuestion|api\./);
    expect(balloon).toContain('role="status"');
    expect(browser).toContain('document.querySelector<HTMLElement>("[data-lio-balloon]")');
    for (const lang of ["en", "tr"] as const) for (const k of ["lio.waits", "lio.asks", "lio.later", "lio.more.one", "lio.more.many"]) expect((dict[lang] as Record<string, string>)[k]).toBeTruthy();
  });
});
