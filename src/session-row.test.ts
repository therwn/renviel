import { describe, expect, it } from "vitest";
import type { ChatMsg, Session } from "./api";
import { lastActivity, sessionProviders, shortAgo, spaceEntries } from "./lib/session-row";

const NOW = new Date(2026, 9, 18, 12, 0, 0).getTime();
const sec = (ms: number) => Math.floor(ms / 1000);
const msg = (ts: number, provider?: string, role: ChatMsg["role"] = "agent"): ChatMsg =>
  ({ role, kind: "text", text: "x", ts: sec(ts), provider }) as ChatMsg;
const s = (id: string, messages: ChatMsg[], branch?: string): Session =>
  ({ id, title: id, workdir: "/w", profile_id: "p", messages, handoffs: [], created_at: 0, updated_at: 1, worktree: branch ? { repo: "/w", branch, base: "main" } : null }) as Session;

describe("sidebar session rows", () => {
  it("dates a session by its newest message, else updated_at", () => {
    expect(lastActivity(s("a", [msg(NOW - 5000), msg(NOW - 1000)]))).toBe(sec(NOW - 1000) * 1000);
    expect(lastActivity(s("b", []))).toBe(1000);
  });

  it("says how long ago, shortly, in both languages", () => {
    expect(shortAgo(NOW - 20_000, NOW, "en")).toBe("now");
    expect(shortAgo(NOW - 5 * 60_000, NOW, "tr")).toBe("5dk");
    expect(shortAgo(NOW - 3 * 3_600_000, NOW, "en")).toBe("3h");
    expect(shortAgo(NOW - 2 * 86_400_000, NOW, "tr")).toBe("2g");
    expect(shortAgo(NOW - 30 * 86_400_000, NOW, "en")).toMatch(/Sep/);
  });

  it("lists the providers in the order they answered, the own one when none did", () => {
    expect(sessionProviders(s("a", [msg(1, "codex"), msg(2, "claude"), msg(3, "codex"), msg(4, "kiro", "user")]), "codex")).toEqual(["codex", "claude"]);
    expect(sessionProviders(s("b", [msg(1, undefined, "user")]), "pi")).toEqual(["pi"]);
  });

  it("gathers worktree sessions under their branch, newest first", () => {
    const list = [s("a", [msg(NOW - 9000)]), s("b", [msg(NOW - 1000)], "renviel/x"), s("c", [msg(NOW - 5000)], "renviel/x"), s("d", [msg(NOW - 3000)])];
    const e = spaceEntries(list);
    expect(e.map((x) => (x.kind === "branch" ? `${x.branch}:${x.sessions.map((y) => y.id).join("")}` : x.kind === "session" ? x.session.id : "runs"))).toEqual(["renviel/x:bc", "d", "a"]);
  });

  it("gathers a scheduled task's quiet runs into one entry, their own branches included", () => {
    const list = [s("a", [msg(NOW - 9000)]), s("r1", [msg(NOW - 100)]), s("r2", [msg(NOW - 7000)], "renviel/auto-x"), s("d", [msg(NOW - 3000)])];
    const e = spaceEntries(list, (x) => x.id.startsWith("r"));
    expect(e.map((x) => (x.kind === "runs" ? `runs:${x.sessions.map((y) => y.id).join(",")}` : x.kind === "session" ? x.session.id : x.branch))).toEqual(["runs:r1,r2", "d", "a"]);
  });
});
