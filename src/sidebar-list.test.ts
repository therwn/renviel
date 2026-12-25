import { afterEach, describe, expect, it, vi } from "vitest";
import { GROUPING_KEY, dateGroup, groupBy, loadGrouping, saveGrouping, secondLine, statusGroup, STATUS_ORDER } from "./lib/sidebar-list";
import type { Attention } from "./lib/attention";

// the list beside the rail
describe("the session list", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("groups by status with the board's rule", () => {
    expect(statusGroup("needs-you")).toBe("needs");
    expect(statusGroup("error")).toBe("failed");
    expect(statusGroup("running")).toBe("running");
    expect(statusGroup("done-unread")).toBe("recent");
    expect(statusGroup("idle")).toBe("recent");
    const s = (id: string, at: number) => ({ id, updated_at: at, last_ts: at });
    const state: Record<string, Attention["state"]> = { a: "idle", b: "needs-you", c: "idle", d: "running" };
    const g = groupBy([s("a", 10), s("b", 5), s("c", 30), s("d", 1)], (x) => statusGroup(state[x.id]), STATUS_ORDER);
    expect(g.map((x) => [x.key, x.sessions.map((y) => y.id)])).toEqual([
      ["needs", ["b"]],
      ["running", ["d"]],
      ["recent", ["c", "a"]],
    ]);
  });

  it("groups by calendar day", () => {
    const now = new Date(2026, 10, 26, 9, 0).getTime();
    expect(dateGroup(new Date(2026, 10, 26, 0, 5).getTime(), now)).toBe("today");
    expect(dateGroup(new Date(2026, 10, 25, 23, 59).getTime(), now)).toBe("yesterday");
    expect(dateGroup(new Date(2026, 10, 21, 12, 0).getTime(), now)).toBe("week");
    expect(dateGroup(new Date(2026, 10, 19, 12, 0).getTime(), now)).toBe("older");
  });

  it("says first what waits on the person, then failures, the step, else branch and account", () => {
    const label = (a: Attention) => `label:${a.reason}`;
    expect(secondLine({ state: "needs-you", reason: "approval" }, label, "npm test", "feat/x", "Personal")).toEqual({ tone: "warn", text: "label:approval", branch: null });
    expect(secondLine({ state: "error", reason: "error" }, label, null, null, "Work")).toEqual({ tone: "bad", text: "label:error", branch: null });
    expect(secondLine({ state: "running", reason: "running" }, label, "Running npm test", "x", "Work")).toEqual({ tone: "muted", text: "Running npm test", branch: null });
    expect(secondLine({ state: "running", reason: "running" }, label, null, null, "Work").text).toBe("label:running");
    expect(secondLine({ state: "idle", reason: null }, label, null, "renviel/fix-login", "Work")).toEqual({ tone: "muted", text: "Work", branch: "fix-login" });
  });

  it("keeps the grouping per viewer, by project when there is none", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    expect(loadGrouping()).toBe("project");
    saveGrouping("date");
    expect(store.get(GROUPING_KEY)).toBe("date");
    expect(loadGrouping()).toBe("date");
    store.set(GROUPING_KEY, "nonsense");
    expect(loadGrouping()).toBe("project");
  });
});
