import { describe, expect, it } from "vitest";
import type { Session } from "./api";
import { groupByStatus } from "./lib/session-status";
import { archiveCandidates, closedPr } from "./lib/archive";

const session = (id: string, extra: Partial<Session> = {}): Session =>
  ({ id, title: id, workdir: "/r", profile_id: "p", messages: [], handoffs: [], created_at: 0, updated_at: 0, ...extra }) as Session;
const branch = { repo: "/r", branch: "renviel/x", base: "main", origin: "/r" };

describe("archive", () => {
  it("asks GitHub only about branch sessions that aren't archived, running or being compared", () => {
    const list = [
      session("plain"),
      session("branch", { worktree: branch }),
      session("archived", { worktree: branch, archived_at: 5 }),
      session("running", { worktree: branch }),
      session("compared", { worktree: branch, compare: "g1" }),
    ];
    expect(archiveCandidates(list, new Set(["running"])).map((s) => s.id)).toEqual(["branch"]);
  });

  it("reads a merged or closed pull request, nothing else", () => {
    const pr = (state: string) => ({ status: "ok" as const, pr: { state } as never });
    expect(closedPr(pr("MERGED"))).toBe("merged");
    expect(closedPr(pr("CLOSED"))).toBe("closed");
    expect(closedPr(pr("OPEN"))).toBeNull();
    expect(closedPr({ status: "no-pr", pr: null })).toBeNull();
    expect(closedPr({ status: "error", pr: { state: "MERGED" } as never })).toBeNull();
    expect(closedPr(null)).toBeNull();
  });

  it("keeps an archived session out of the status groups (the sidebar's by-status view)", () => {
    const now = Date.now();
    const msg = { role: "user", kind: "text", text: "hi", ts: Math.floor(now / 1000) } as never;
    const groups = groupByStatus(
      [session("kept", { messages: [msg] }), session("away", { messages: [msg], archived_at: 1 })],
      new Map(),
      () => false,
      now
    );
    const ids = Object.values(groups).flat().map((c) => c.session.id);
    expect(ids).toContain("kept");
    expect(ids).not.toContain("away");
  });
});
