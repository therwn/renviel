import { describe, expect, it } from "vitest";
import type { ChatMsg, StreamEvent } from "./api";
import { appendLive, liveAnswer, mergeLive, pendingApprovals, withApprovals } from "./lib/live";
import { owedHandoff, transcriptStamp } from "./lib/handoff";
import { baseName, modKey } from "./lib/platform";
import { holdLabelKey, withHold, type QueuePause } from "./lib/queue";
import { t } from "./i18n";

// App-state helpers that decide what a session shows and sends — pure, so
// they're checked here without a DOM or the Tauri backend.

const msg = (role: ChatMsg["role"], kind: string, text: string, extra: Partial<ChatMsg> = {}): ChatMsg => ({
  role,
  kind,
  text,
  ts: 0,
  ...extra,
});

describe("live stream merging", () => {
  it("grows a streamed text entry from deltas", () => {
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "text_delta", text: "Hel" });
    l = mergeLive(l, { type: "text_delta", text: "lo" });
    expect(l).toEqual([{ type: "text", text: "Hello", delta: true }]);
  });

  it("keeps only the latest plan", () => {
    let l: StreamEvent[] = [{ type: "plan", items: [] }, { type: "text", text: "a" }];
    l = mergeLive(l, { type: "plan", items: [{ text: "x", status: "pending" }] });
    expect(l.filter((e) => e.type === "plan")).toHaveLength(1);
    expect(l[l.length - 1]).toMatchObject({ type: "plan" });
  });

  it("updates an in-progress tool row in place", () => {
    let l: StreamEvent[] = [{ type: "tool", name: "bash", detail: "ls" }];
    l = mergeLive(l, { type: "tool", name: "bash", detail: "ls", body: "a\nb" });
    expect(l).toEqual([{ type: "tool", name: "bash", detail: "ls", body: "a\nb" }]);
    l = mergeLive(l, { type: "tool", name: "bash", detail: "pwd" });
    expect(l).toHaveLength(2);
  });

  it("replaces cumulative reasoning, appends unrelated events", () => {
    let l: StreamEvent[] = [{ type: "reasoning", text: "Think" }];
    l = mergeLive(l, { type: "reasoning", text: "Thinking hard" });
    expect(l).toEqual([{ type: "reasoning", text: "Thinking hard" }]);
    l = mergeLive(l, { type: "error", message: "x" });
    expect(l).toHaveLength(2);
  });

  it("appendLive starts a new text entry after a tool row", () => {
    const l = appendLive([{ type: "tool", name: "t", detail: "" }], { type: "text_delta", text: "a" });
    expect(l[1]).toEqual({ type: "text", text: "a", delta: true });
  });
});

describe("owed handoff", () => {
  const divider = msg("system", "switch", "{}", { detail: "[Handoff] note", profile_label: "Work" });
  const record = [{ ts: 1, from_profile: "a", to_profile: "Work", doc_path: "/x.md" }];

  it("is owed while the switch divider is the last message", () => {
    const owed = owedHandoff({ profile_id: "p2", handoffs: record, messages: [msg("user", "text", "hi"), divider] });
    expect(owed).toMatchObject({ profileId: "p2", label: "Work", prompt: "[Handoff] note", applied: true });
  });

  it("is settled once a message went out after the switch", () => {
    expect(
      owedHandoff({ profile_id: "p2", handoffs: record, messages: [divider, msg("user", "text", "go on")] })
    ).toBeNull();
  });

  it("doesn't count a divider a fork copied (the fork's seed carries it)", () => {
    expect(owedHandoff({ profile_id: "p2", handoffs: [], messages: [divider] })).toBeNull();
  });

  it("needs the note itself", () => {
    const bare = msg("system", "switch", "{}");
    expect(owedHandoff({ profile_id: "p2", handoffs: record, messages: [bare] })).toBeNull();
  });

  it("offers switching straight back to the account it came from", () => {
    const d = msg("system", "switch", JSON.stringify({ from: {}, to: {}, undo: { profile_id: "p1" } }), {
      detail: "[Handoff] note",
    });
    expect(owedHandoff({ profile_id: "p2", handoffs: record, messages: [d] })?.undoTo).toBe("p1");
    expect(owedHandoff({ profile_id: "p2", handoffs: record, messages: [divider] })?.undoTo).toBeUndefined();
  });

  it("stays owed past a second opinion (it sends nothing for the session)", () => {
    const second = msg("agent", "second", "I'd check the lockfile.");
    const owed = owedHandoff({ profile_id: "p2", handoffs: record, messages: [msg("user", "text", "hi"), divider, second] });
    expect(owed).toMatchObject({ prompt: "[Handoff] note", applied: true });
    expect(owedHandoff({ profile_id: "p2", handoffs: record, messages: [second] })).toBeNull();
  });
});

describe("transcript stamp", () => {
  const reply = (reverted = false) =>
    msg("agent", "text", "done", { ts: 5, turn: { duration_ms: 1, steps: 0, files: [], reverted } as ChatMsg["turn"] });
  const base = [msg("user", "text", "fix it", { ts: 1 }), reply()];

  it("is stable while nothing the note shows changes", () => {
    expect(transcriptStamp({ messages: base })).toBe(transcriptStamp({ messages: [...base] }));
  });

  it("changes on an edit/retry cut, a new message and an undo", () => {
    const at = transcriptStamp({ messages: base });
    expect(transcriptStamp({ messages: base.slice(0, 1) })).not.toBe(at);
    expect(transcriptStamp({ messages: [...base, msg("agent", "second", "hm", { ts: 9 })] })).not.toBe(at);
    expect(transcriptStamp({ messages: [base[0], reply(true)] })).not.toBe(at);
  });
});

describe("platform display helpers", () => {
  it("takes the last path segment on both separators", () => {
    expect(baseName("/Users/me/proj")).toBe("proj");
    expect(baseName("/Users/me/proj/")).toBe("proj");
    expect(baseName("C:\\Users\\me\\OneDrive\\Desktop\\app")).toBe("app");
    expect(baseName("C:\\Users\\me\\app\\")).toBe("app");
    expect(baseName("C:/mixed\\path/app")).toBe("app");
    expect(baseName("/")).toBe("/");
  });

  it("labels Cmd/Ctrl shortcuts per OS", () => {
    expect(modKey("K", true)).toBe("⌘K");
    expect(modKey("K", false)).toBe("Ctrl+K");
  });

  it("builds shortcut tooltips and percentages from the locale", () => {
    expect(t("en", "app.chrome.search", { key: modKey("K", false) })).toBe("Search (Ctrl+K)");
    expect(t("tr", "app.chrome.toggleSidebar", { key: modKey("B", true) })).toContain("(⌘B)");
    expect(t("en", "panel.editor.lines.many", { n: 3, key: "Ctrl+S" })).toBe("3 lines · Ctrl+S to save");
    expect(t("en", "chat.quota.percent", { n: 42 })).toBe("42%");
    expect(t("tr", "chat.quota.percent", { n: 42 })).toBe("%42");
  });
});

describe("send queue hold", () => {
  const none: ReadonlyMap<string, QueuePause> = new Map();

  it("holds a session for the reason it stopped and releases it", () => {
    const limit = withHold(none, "s1", "limit");
    expect(limit.get("s1")).toBe("limit");
    // a failed send replaces the reason without touching other sessions
    const two = withHold(limit, "s2", "limit");
    const failed = withHold(two, "s1", "failed");
    expect(failed.get("s1")).toBe("failed");
    expect(failed.get("s2")).toBe("limit");
    const freed = withHold(failed, "s1", null);
    expect(freed.has("s1")).toBe(false);
    expect(freed.get("s2")).toBe("limit");
  });

  it("returns the same map when nothing changes, and never edits the one it got", () => {
    const held = withHold(none, "s1", "failed");
    expect(withHold(held, "s1", "failed")).toBe(held);
    expect(withHold(none, "s1", null)).toBe(none);
    expect(none.size).toBe(0);
    expect(held.size).toBe(1);
  });

  it("says why the queue waits, in both languages", () => {
    expect(holdLabelKey(null)).toBe("chat.queue.title");
    expect(t("en", holdLabelKey("limit"))).toContain("usage limit");
    expect(t("en", holdLabelKey("failed"))).toContain("failed");
    expect(t("en", holdLabelKey("failed"))).not.toContain("usage limit");
    expect(t("tr", holdLabelKey("limit"))).toContain("limit");
    expect(t("tr", holdLabelKey("failed"))).toContain("başarısız");
    expect(t("tr", holdLabelKey("failed"))).not.toContain("limit");
  });
});

describe("approval cards after a restart", () => {
  const card = (id: string) => ({ type: "approval" as const, id, kind: "command", title: "ls", body: null, cwd: null, reason: null });

  it("adds the cards a window doesn't show yet, in the order it was handed them", () => {
    const live: StreamEvent[] = [{ type: "tool", name: "Read", detail: "a.ts" }];
    const next = withApprovals(live, [card("9"), card("10")]);
    expect(next.map((e) => e.type)).toEqual(["tool", "approval", "approval"]);
    expect(pendingApprovals(next).map((a) => a.id)).toEqual(["9", "10"]);
  });

  it("never shows a card twice, and keeps the list when nothing is new", () => {
    const live = withApprovals([], [card("9")]);
    expect(withApprovals(live, [card("9")])).toBe(live);
    expect(withApprovals(live, [])).toBe(live);
    expect(pendingApprovals(withApprovals(live, [card("9"), card("10")])).map((a) => a.id)).toEqual(["9", "10"]);
  });

  it("lets an answered card leave like any other", () => {
    const live = mergeLive(withApprovals([], [card("9"), card("10")]), { type: "approval_done", id: "9" });
    expect(pendingApprovals(live).map((a) => a.id)).toEqual(["10"]);
  });
});

describe("liveAnswer", () => {
  it("reads a running turn's whole-message pieces as one answer, like the finished turn", () => {
    let l: StreamEvent[] = [];
    l = mergeLive(l, { type: "text", text: "Looking it up." });
    l = mergeLive(l, { type: "tool", name: "Glob", detail: "**/*" } as StreamEvent);
    l = mergeLive(l, { type: "text", text: "  Narrowing it down.  " });
    l = mergeLive(l, { type: "text", text: "Here it is." });
    expect(liveAnswer(l)).toEqual({ text: "Looking it up.\n\nNarrowing it down.\n\nHere it is.", at: 0 });
  });

  it("is null while nothing has been written, and ignores blank pieces", () => {
    expect(liveAnswer([])).toBeNull();
    expect(liveAnswer([{ type: "text", text: "  " }])).toBeNull();
  });

  it("keeps streamed deltas whole, and the answer's place at its first piece", () => {
    let l: StreamEvent[] = [{ type: "turn_usage", input: 1, output: 1, estimated: true } as StreamEvent];
    l = mergeLive(l, { type: "text_delta", text: "Hel" });
    l = mergeLive(l, { type: "text_delta", text: "lo" });
    expect(liveAnswer(l)).toEqual({ text: "Hello", at: 1 });
  });
});
