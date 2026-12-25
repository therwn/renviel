import { describe, expect, it } from "vitest";
import type { ChatMsg, FileStat, FolderTurn, Session, TurnMeta } from "./api";
import { IDLE, type Attention } from "./lib/attention";
import { STATUS_GROUPS, STATUS_RECENT_DAYS, groupByStatus, statusGroupOf, type StatusGroup } from "./lib/session-status";
import { latestChanges, latestTurnMeta, sessionTurns } from "./lib/session-history";

// Which status group each session lands in (lib/session-status.ts) and what the
// latest turn left changed (lib/session-history.ts). The rule was the session
// board's (removed 2026-11-26); the sidebar's "by status" grouping reuses it.

const NOW = new Date(2026, 9, 22, 12, 0, 0).getTime();
const DAY = 86_400_000;
const sec = (ms: number) => Math.floor(ms / 1000);
const file = (path: string, status = "M", added = 1, removed = 0): FileStat => ({ path, status, added, removed });
const meta = (over: Partial<TurnMeta> = {}): TurnMeta => ({ duration_ms: 1, steps: 1, workdir: "/w/app", pre: "a", post: "b", ...over });
const msg = (role: ChatMsg["role"], kind = "text", over: Partial<ChatMsg> = {}): ChatMsg => ({ role, kind, text: "x", ts: sec(NOW - 3_600_000), ...over });
const user = (ago = 3_600_000) => msg("user", "text", { ts: sec(NOW - ago) });
const reply = (turn?: TurnMeta, ago = 3_500_000) => msg("agent", "text", { ts: sec(NOW - ago), provider: "codex", turn });
const session = (id: string, messages: ChatMsg[], over: Partial<Session> = {}): Session =>
  ({ id, title: id, workdir: "/w/app", profile_id: "p1", messages, handoffs: [], created_at: 0, updated_at: sec(NOW - DAY), ...over }) as Session;
const att = (state: Attention["state"], reason: Attention["reason"] = null): Attention => ({ state, reason });

describe("the latest turn", () => {
  it("is the last summary after the last request, a second opinion skipped (the turn sessionTurns ends on)", () => {
    const transcripts: ChatMsg[][] = [
      [],
      // rows before the first request belong to no turn
      [reply(meta({ files: [file("a.ts")] }))],
      [user(), reply(meta({ steps: 2 }))],
      [user(), reply(meta({ steps: 2 })), user(), reply(meta({ steps: 3 }))],
      // the latest request has no summary yet (running, or stopped before one)
      [user(), reply(meta({ steps: 2 })), user()],
      // a second opinion after the turn carries tokens only
      [user(), reply(meta({ steps: 4 })), msg("agent", "second", { turn: meta({ steps: 9 }) })],
      // a switch divider and a hidden summary holder after the reply
      [user(), msg("agent", "text"), msg("system", "turn", { turn: meta({ steps: 5 }) }), msg("system", "switch")],
      // a message steered into the running turn is a user row among its steps
      [user(), msg("tool", "Bash"), msg("user", "text"), msg("agent", "text", { turn: meta({ steps: 6 }) })],
    ];
    for (const m of transcripts) {
      const s = session("s", m);
      expect(latestTurnMeta(m)).toEqual(sessionTurns(s).at(-1)?.turn ?? null);
    }
    expect(latestTurnMeta(transcripts[5])?.steps).toBe(4);
  });

  it("counts the files it left changed, in every folder, undone parts left out", () => {
    const extra = (workdir: string, files: FileStat[], over: Partial<FolderTurn> = {}): FolderTurn => ({ workdir, pre: "p", post: "q", files, ...over });
    const changes = (m: TurnMeta, over: Partial<Session> = {}) => latestChanges(session("s", [user(), reply(m)], over));
    expect(changes(meta({ files: [file("a.ts", "M", 4, 1), file("b.ts", "A", 10, 0)] }))).toEqual({ files: 2, added: 14, removed: 1, exact: true });
    // extra folders count too; a skipped one has no files to count
    expect(
      changes(meta({ files: [file("a.ts")], extra: [extra("/w/api", [file("r.ts", "M", 2, 2)]), extra("/w/lib", [], { skipped: "too-large" })] }))
    ).toEqual({ files: 2, added: 3, removed: 2, exact: true });
    // a big turn lists its first rows only: the count is the whole turn's, the lines aren't
    expect(changes(meta({ files: [file("a.ts")], files_total: 450 }))).toEqual({ files: 450, added: 1, removed: 0, exact: false });
    // undone: the whole turn, or one extra folder of it
    expect(changes(meta({ files: [file("a.ts")], reverted: true }))).toBeNull();
    expect(changes(meta({ files: [file("a.ts")], extra: [extra("/w/api", [file("r.ts")], { reverted: true })] }))?.files).toBe(1);
    // the session moved to another folder since: that turn's own files are the old folder's
    expect(changes(meta({ files: [file("a.ts")], workdir: "/w/old" }))).toBeNull();
    expect(changes(meta({ files: [file("a.ts")], workdir: "/w/old", extra: [extra("/w/api", [file("r.ts")])] }))?.files).toBe(1);
    // nothing changed, or nothing known
    expect(changes(meta({ files: [] }))).toBeNull();
    expect(latestChanges(session("s", [user()]))).toBeNull();
    // an older turn's files don't make the latest one a change
    expect(latestChanges(session("s", [user(), reply(meta({ files: [file("a.ts")] })), user(), reply(meta())]))).toBeNull();
  });
});

describe("a session's status group", () => {
  const some = { files: 1, added: 1, removed: 0, exact: true };

  it("follows the attention layer first: needs you, running, failed, whatever the age", () => {
    for (const reason of ["approval", "workflow", "queue-limit", "queue-failed", "limit"] as const) {
      expect(statusGroupOf(att("needs-you", reason), some, false)).toBe("needs-you");
    }
    expect(statusGroupOf(att("running", "running"), some, false)).toBe("running");
    expect(statusGroupOf(att("error", "error"), some, false)).toBe("failed");
  });

  it("puts a quiet recent session by its latest turn's files, and drops an old one", () => {
    for (const a of [IDLE, att("done-unread", "unread")]) {
      expect(statusGroupOf(a, some, true)).toBe("changes");
      expect(statusGroupOf(a, null, true)).toBe("done");
      expect(statusGroupOf(a, some, false)).toBeNull();
      expect(statusGroupOf(a, null, false)).toBeNull();
    }
  });
});

describe("grouping by status", () => {
  const changed = meta({ files: [file("a.ts"), file("b.ts")] });
  const sessions = [
    session("approve", [user(), reply()]),
    session("limit-old", [user(40 * DAY), reply(undefined, 40 * DAY - 1000)]),
    session("run", [user(60_000)]),
    session("fail", [user(), reply(changed)]),
    session("edits", [user(2 * DAY), reply(changed, 2 * DAY - 1000)]),
    session("chat", [user(3 * DAY), reply(meta(), 3 * DAY - 1000)]),
    session("unread", [user(5 * DAY), reply(undefined, 5 * DAY - 1000)]),
    session("stale-edits", [user(30 * DAY), reply(changed, 30 * DAY - 1000)]),
    session("empty", [], { updated_at: sec(NOW - 1000) }),
    // a scheduled task's runs: one wants a look, one is quiet, one runs
    session("run-failed", [user(DAY), reply(undefined, DAY - 1000)]),
    session("run-quiet", [user(DAY), reply(changed, DAY - 1000)]),
    session("run-busy", [user(30_000)]),
  ];
  const byId = new Map<string, Attention>([
    ["approve", att("needs-you", "approval")],
    ["limit-old", att("needs-you", "limit")],
    ["run", att("running", "running")],
    ["fail", att("error", "error")],
    ["unread", att("done-unread", "unread")],
    ["run-failed", att("error", "error")],
    ["run-busy", att("running", "running")],
  ]);
  const runs = new Set(["run-failed", "run-quiet", "run-busy"]);
  const b = groupByStatus(sessions, byId, (s) => runs.has(s.id), NOW);
  const ids = (c: StatusGroup) => b[c].map((x) => x.session.id);

  it("puts every session by what it needs, each in one group only", () => {
    expect(ids("needs-you")).toEqual(["approve", "limit-old"]);
    expect(ids("running")).toEqual(["run"]);
    expect(ids("failed")).toEqual(["fail", "run-failed"]);
    expect(ids("changes")).toEqual(["edits"]);
    expect(ids("done")).toEqual(["chat", "unread"]);
    const all = STATUS_GROUPS.flatMap(ids);
    expect(new Set(all).size).toBe(all.length);
  });

  it("leaves out old quiet sessions, untouched ones and scheduled runs that want no look", () => {
    const all = STATUS_GROUPS.flatMap(ids);
    for (const gone of ["stale-edits", "empty", "run-quiet", "run-busy"]) expect(all).not.toContain(gone);
    // the window's edge: active exactly 14 days ago still counts, a minute more doesn't
    const edge = (ago: number) =>
      groupByStatus([session("e", [user(ago + 1000), reply(undefined, ago)])], new Map(), () => false, NOW).done.length;
    expect(edge(STATUS_RECENT_DAYS * DAY)).toBe(1);
    expect(edge(STATUS_RECENT_DAYS * DAY + 60_000)).toBe(0);
  });

  it("keeps what each entry carries: the activity time and the latest turn's files", () => {
    const edits = b.changes[0];
    expect(edits.at).toBe(sec(NOW - 2 * DAY + 1000) * 1000);
    expect(edits.changes?.files).toBe(2);
    expect(b.failed[0].changes?.files).toBe(2);
    expect(b.done[0].changes).toBeNull();
    // a session the attention map doesn't know is idle
    expect(b.done[0].attention).toEqual(IDLE);
  });

  it("lists each group newest first, ties by id", () => {
    const same = [session("b", [user(DAY)]), session("a", [user(DAY)]), session("c", [user(DAY / 2)])];
    expect(groupByStatus(same, new Map(), () => false, NOW).done.map((x) => x.session.id)).toEqual(["c", "a", "b"]);
  });
});

describe("the session board is gone (2026-11-26, owner's call)", () => {
  const files = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  it("has no page, row, palette entry or words left", () => {
    for (const gone of ["./components/Board.tsx", "./lib/board.ts", "./locales/board.ts"]) expect(files[gone]).toBeUndefined();
    for (const [f, src] of Object.entries(files)) {
      expect(src, f).not.toMatch(/BoardPage|BoardSidebarRow|boardOpen|openBoard|onOpenBoard|boardNeedsYou|"board\.[a-z]/);
    }
  });
});
