import { describe, expect, it } from "vitest";
import type { ChatMsg } from "./api";
import { activeRequest, railFit, railPreview, railWindow, requestIndexes, RAIL_MAX, RAIL_MAX_PX, RAIL_PITCH, tickWidth } from "./lib/message-rail";

const m = (role: ChatMsg["role"], text: string, kind = "text"): ChatMsg => ({ role, kind, text }) as ChatMsg;

describe("requestIndexes", () => {
  it("lists the person's requests and skips empty ones", () => {
    const msgs = [m("user", "one"), m("agent", "a"), m("tool", "t"), m("user", "  "), m("user", "two")];
    expect(requestIndexes(msgs)).toEqual([0, 4]);
  });
});

describe("railWindow", () => {
  it("shows every tick while they fit", () => {
    expect(railWindow(5, 2)).toEqual({ start: 0, end: 5 });
    expect(railWindow(RAIL_MAX, RAIL_MAX - 1)).toEqual({ start: 0, end: RAIL_MAX });
  });
  it("centres the window on the active tick and keeps the ends reachable", () => {
    const total = 100;
    const mid = railWindow(total, 50);
    expect(mid.end - mid.start).toBe(RAIL_MAX);
    expect(mid.start).toBeLessThanOrEqual(50);
    expect(mid.end).toBeGreaterThan(50);
    expect(railWindow(total, 0)).toEqual({ start: 0, end: RAIL_MAX });
    expect(railWindow(total, 99)).toEqual({ start: total - RAIL_MAX, end: total });
    // an out-of-range active tick is clamped, never an empty window
    expect(railWindow(total, -4).start).toBe(0);
    expect(railWindow(total, 400).end).toBe(total);
  });
});

describe("tickWidth", () => {
  it("is longest at the highlighted tick and tapers to a floor", () => {
    expect(tickWidth(0)).toBeGreaterThan(tickWidth(1));
    expect(tickWidth(1)).toBeGreaterThan(tickWidth(3));
    expect(tickWidth(50)).toBe(tickWidth(9));
    expect(tickWidth(50)).toBeGreaterThanOrEqual(6);
  });
});

describe("activeRequest", () => {
  const tops = [
    { idx: 0, top: -900 },
    { idx: 4, top: -200 },
    { idx: 9, top: 400 },
  ];
  it("is the last request whose top is at or above the line", () => {
    expect(activeRequest(tops, 100)).toBe(4);
    expect(activeRequest(tops, 400)).toBe(9);
    expect(activeRequest(tops, -1000)).toBe(-1);
    expect(activeRequest([], 0)).toBe(-1);
  });
});

describe("railPreview", () => {
  it("quotes the request on one line and starts the answer in plain text", () => {
    const msgs = [
      m("user", "How do I\n   undo a commit?"),
      m("tool", "git log"),
      m("agent", "Use `git revert` — see https://git-scm.com/docs\n\n```sh\nrm -rf /\n```\n**Done**."),
      m("user", "thanks"),
    ];
    const p = railPreview(msgs, 0);
    expect(p.title).toBe("How do I undo a commit?");
    expect(p.excerpt).toContain("Use git revert");
    expect(p.excerpt).not.toContain("rm -rf");
    expect(p.excerpt).not.toContain("https://");
    expect(p.excerpt).not.toContain("**");
  });
  it("never reads a second opinion or the next request's answer", () => {
    const msgs = [m("user", "q1"), m("agent", "opinion", "second"), m("user", "q2"), m("agent", "answer 2")];
    expect(railPreview(msgs, 0).excerpt).toBe("");
    expect(railPreview(msgs, 2).excerpt).toBe("answer 2");
  });
  it("cuts long text with an ellipsis", () => {
    const p = railPreview([m("user", "x".repeat(300))], 0);
    expect(p.title.length).toBeLessThanOrEqual(90);
    expect(p.title.endsWith("…")).toBe(true);
  });
});

describe("railFit", () => {
  it("fits 24px ticks into 70% of the pane, at most 24rem", () => {
    // a 12px pitch (owner, 2026-11-30); the hit area is still 24px tall
    expect(RAIL_PITCH).toBe(12);
    expect(RAIL_MAX * RAIL_PITCH).toBeLessThanOrEqual(RAIL_MAX_PX);
    expect(railFit(0)).toBe(RAIL_MAX);
    expect(railFit(2000)).toBe(RAIL_MAX);
    expect(railFit(400)).toBe(16); // 280px of room: 23 would fit, 16 at most
    expect(railFit(50)).toBe(2);
    for (const h of [120, 300, 555, 800]) expect(railFit(h) * RAIL_PITCH).toBeLessThanOrEqual(Math.max(2 * RAIL_PITCH, h * 0.7));
  });
});
