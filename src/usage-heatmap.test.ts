import { describe, expect, it } from "vitest";
import type { ChatMsg, Session } from "./api";
import { accountAttribution, dayStart, keyProvider } from "./lib/usage-stats";
import { dailyActivity, heatmapWeeks, levelOf, levelThresholds, streaks } from "./lib/usage-heatmap";

const DAY = 86400_000;
// a fixed local noon on a Friday (2026-09-25)
const NOW = new Date(2026, 8, 25, 12, 0, 0).getTime();
const sec = (ms: number) => Math.floor(ms / 1000);

const user = (ms: number): ChatMsg => ({ role: "user", kind: "text", text: "hi", ts: sec(ms) });
const reply = (ms: number, tokens: number, provider?: string): ChatMsg =>
  ({
    role: "agent",
    kind: "text",
    text: "ok",
    ts: sec(ms),
    provider,
    profile_label: provider,
    turn: { duration_ms: 1, steps: 0, tokens_in: tokens, tokens_out: 0 },
  }) as ChatMsg;
const session = (id: string, messages: ChatMsg[], extra: Partial<Session> = {}): Session =>
  ({ id, title: id, workdir: "/w", profile_id: "p", messages, handoffs: [], created_at: 0, updated_at: sec(NOW), ...extra }) as Session;

const attr = accountAttribution([
  { id: "p", provider: "codex", label: "codex" },
  { id: "q", provider: "claude", label: "claude" },
]);

describe("usage heatmap", () => {
  it("buckets events into local days, sessions counted once a day", () => {
    const a = session("a", [user(NOW - 1000), reply(NOW - 900, 100), user(NOW - 800), reply(NOW - 700, 50), user(NOW - 2 * DAY)]);
    const b = session("b", [user(NOW - 500), reply(NOW - 400, 7)]);
    const days = dailyActivity([a, b], -Infinity, attr);
    const today = days.get(dayStart(NOW))!;
    expect(today).toEqual({ msgs: 3, tokens: 157, cost: 0, sessions: 2 });
    expect(days.get(dayStart(NOW, -2))!.msgs).toBe(1);
    expect(days.size).toBe(2);
  });

  it("skips what is before `from` and what the filter drops", () => {
    const s = session("s", [user(NOW - 30 * DAY), reply(NOW - 1000, 10, "codex"), reply(NOW - 900, 20, "claude")]);
    expect(dailyActivity([s], dayStart(NOW, -6), attr).size).toBe(1);
    const onlyClaude = dailyActivity([s], -Infinity, attr, (k) => keyProvider(k) === "claude");
    expect([...onlyClaude.values()]).toEqual([{ msgs: 0, tokens: 20, cost: 0, sessions: 1 }]);
  });

  it("lays weeks out with today in the last column and no future days", () => {
    const sun = heatmapWeeks(NOW, 53, 0);
    expect(sun).toHaveLength(53);
    expect(sun.every((w) => w.length === 7)).toBe(true);
    // Friday: index 5 from Sunday, 4 from Monday
    expect(sun[52][5]).toBe(dayStart(NOW));
    expect(sun[52][6]).toBeNull();
    expect(new Date(sun[0][0]!).getDay()).toBe(0);
    const mon = heatmapWeeks(NOW, 53, 1);
    expect(mon[52][4]).toBe(dayStart(NOW));
    expect(mon[52].slice(5)).toEqual([null, null]);
    expect(new Date(mon[0][0]!).getDay()).toBe(1);
    // consecutive days, DST included
    const flat = mon.flat().filter((d): d is number => d != null);
    for (let i = 1; i < flat.length; i++) expect(flat[i]).toBe(dayStart(flat[i - 1], 1));
  });

  it("shades by quartiles of the active days", () => {
    const thr = levelThresholds([0, 1, 2, 3, 4, 1000]);
    expect(levelOf(0, thr)).toBe(0);
    expect(levelOf(1, thr)).toBe(1);
    expect(levelOf(1000, thr)).toBe(4);
    // one giant day doesn't push the rest into the lightest shade
    expect(levelOf(4, thr)).toBeGreaterThanOrEqual(3);
    expect(levelOf(5, levelThresholds([]))).toBe(1);
  });

  it("counts streaks, today not breaking the current one", () => {
    const d = (n: number) => dayStart(NOW, -n);
    expect(streaks(new Set([d(1), d(2), d(3), d(10), d(11)]), NOW)).toEqual({ current: 3, longest: 3 });
    expect(streaks(new Set([d(0), d(1), d(5), d(6), d(7), d(8)]), NOW)).toEqual({ current: 2, longest: 4 });
    expect(streaks(new Set([d(2)]), NOW)).toEqual({ current: 0, longest: 1 });
    expect(streaks(new Set(), NOW)).toEqual({ current: 0, longest: 0 });
  });
});
