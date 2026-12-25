import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_IDLE_MS, admit, heldAgents, heldSessions, holdWhileMoving, twoLines, type HeldList } from "./lib/list-hold";
import { foldOld, groupBy } from "./lib/sidebar-list";
import { spaceEntries } from "./lib/session-row";
import { t } from "./i18n";
import sidebar from "./components/Sidebar.tsx?raw";
import type { SubagentItem } from "./api";

const DAY = 86_400_000;
const now = new Date(2026, 11, 22, 15, 0).getTime();
const s = (id: string, days: number) => ({ id, at: now - days * DAY });
const at = (x: { at: number }) => x.at;
const ids = (l: readonly { id: string }[]) => l.map((x) => x.id);
const none = () => false;

describe("old sessions fold into one line", () => {
  it("keeps the week's sessions and folds the ones nobody touched for seven days", () => {
    const r = foldOld([s("a", 0), s("b", 6), s("c", 7), s("d", 40)], at, now, none);
    expect(ids(r.shown)).toEqual(["a", "b"]);
    expect(ids(r.old)).toEqual(["c", "d"]);
  });

  it("never folds what is open, waits, runs, failed or wasn't read", () => {
    const r = foldOld([s("a", 0), s("waits", 60), s("c", 30), s("d", 40)], at, now, (x) => x.id === "waits");
    expect(ids(r.shown)).toEqual(["a", "waits"]);
    expect(ids(r.old)).toEqual(["c", "d"]);
  });

  it("leaves the newest of a project nobody touched for a month", () => {
    const r = foldOld([s("old", 90), s("newest", 30), s("mid", 50)], at, now, none);
    expect(ids(r.shown)).toEqual(["newest"]);
    expect(ids(r.old)).toEqual(["old", "mid"]);
  });

  it("doesn't put a line in place of one session", () => {
    const list = [s("a", 0), s("b", 30)];
    expect(foldOld(list, at, now, none)).toEqual({ shown: list, old: [] });
    expect(foldOld([], at, now, none)).toEqual({ shown: [], old: [] });
  });

  it("names the line in both languages", () => {
    expect([t("en", "sidebar.old", { n: 8 }), t("en", "sidebar.old.hide")]).toEqual(["8 older sessions", "Hide older sessions"]);
    expect([t("tr", "sidebar.old", { n: 8 }), t("tr", "sidebar.old.hide")]).toEqual(["8 eski oturum", "Eskileri gizle"]);
  });
});

describe("the list keeps still under the pointer", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const hold = (menuOpen = () => false) => {
    const start = vi.fn(), end = vi.fn();
    return { start, end, h: holdWhileMoving({ start, end, menuOpen }) };
  };

  it("holds from the first move until the pointer leaves", () => {
    const { start, end, h } = hold();
    h.leave();
    expect(end).not.toHaveBeenCalled();
    h.move();
    h.move();
    expect(start).toHaveBeenCalledTimes(1);
    h.leave();
    h.leave();
    expect(end).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOLD_IDLE_MS * 2);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("settles under a pointer left lying on it, and holds again when it moves", () => {
    const { start, end, h } = hold();
    h.move();
    vi.advanceTimersByTime(HOLD_IDLE_MS - 1);
    h.move();
    vi.advanceTimersByTime(HOLD_IDLE_MS - 1);
    h.scroll();
    vi.advanceTimersByTime(HOLD_IDLE_MS - 1);
    expect(end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(end).toHaveBeenCalledTimes(1);
    h.move();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("starts no hold from a scroll that goes on after the pointer left", () => {
    const { start, end, h } = hold();
    h.move();
    h.leave();
    h.scroll();
    vi.advanceTimersByTime(HOLD_IDLE_MS);
    expect(start).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("stays while a menu opened from a row is open, however long", () => {
    let open = true;
    const { end, h } = hold(() => open);
    h.move();
    h.leave();
    vi.advanceTimersByTime(HOLD_IDLE_MS * 3);
    expect(end).not.toHaveBeenCalled();
    open = false;
    h.leave();
    expect(end).toHaveBeenCalledTimes(1);
    // the list itself going ends it, menu or not
    open = true;
    h.move();
    h.stop();
    expect(end).toHaveBeenCalledTimes(2);
  });

  it("keeps a session that came by itself away until then, not one just opened", () => {
    const place = { at: now, updated: 0, state: "idle", open: false, run: false, reply: "", agents: [] } as const;
    const held: HeldList = { now, places: new Map([["a", place], ["b", place]]) };
    const nobody = () => false;
    // the live list moved b up: the two tie, and keep the order they had
    const live = [{ id: "new" }, { id: "b" }, { id: "a" }];
    expect(ids(heldSessions(null, live, nobody))).toEqual(["new", "b", "a"]);
    expect(ids(heldSessions(held, live, nobody))).toEqual(["a", "b"]);
    expect(ids(heldSessions(held, live, (id) => id === "new"))).toEqual(["new", "a", "b"]);
    // opened once, it stays when another is opened
    const more = admit(held, "new", place);
    expect(ids(heldSessions(more, live, (id) => id === "a"))).toEqual(["new", "a", "b"]);
    expect(admit(more, "new", place)).toBe(more);
    // one deleted meanwhile is gone at once
    expect(ids(heldSessions(held, [{ id: "b" }], nobody))).toEqual(["b"]);
  });

  it("orders by the times it is given, not by the sessions' own", () => {
    const x = (id: string, last_ts: number) => ({ id, last_ts, updated_at: last_ts, worktree: null });
    const list = [x("a", 30), x("b", 20), x("c", 99)];
    const then: Record<string, number> = { a: 3, b: 2, c: 1 };
    expect(spaceEntries(list, none, (y) => then[y.id]).map((e) => (e.kind === "session" ? e.session.id : e.kind))).toEqual(["a", "b", "c"]);
    expect(spaceEntries(list).map((e) => (e.kind === "session" ? e.session.id : e.kind))).toEqual(["c", "a", "b"]);
    expect(ids(groupBy(list, () => "g", ["g"], (y) => then[y.id])[0].sessions)).toEqual(["a", "b", "c"]);
  });

  it("keeps a row's second line and its subagents, as they are now", () => {
    expect((["needs-you", "error", "running", "done-unread", "idle"] as const).map(twoLines)).toEqual([true, true, true, false, false]);
    const a = (id: string, status: SubagentItem["status"], step: string | null = null): SubagentItem => ({ id, name: id, description: id, step, status });
    // one moved on, one's turn ended, a new one waits for the list to settle
    expect(heldAgents([a("1", "running"), a("2", "running"), a("3", "failed")], [a("1", "running", "npm test"), a("4", "running")])).toEqual([
      a("1", "running", "npm test"),
      a("2", "done"),
      a("3", "failed"),
    ]);
  });

  it("is what every order in the sidebar's list reads", () => {
    const list = sidebar.slice(sidebar.indexOf("// ---- the list ---"));
    // the live time is drawn on a row and in the peek card, and sorts nothing
    expect(list).not.toMatch(/sort\([^\n]*lastActivity/);
    expect(list).not.toMatch(/(statusGroup|dateGroup)\((att|lastActivity)/);
    expect(list.match(/\{\.\.\.still\}/g)).toHaveLength(2);
    // ↑ ↓ reach the lines that fold rows, too
    expect(list).toContain('querySelectorAll<HTMLElement>("[data-session-row], [data-terminal-chat], [data-fold]")');
  });
});
