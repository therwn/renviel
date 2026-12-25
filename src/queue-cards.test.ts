import { describe, expect, it } from "vitest";
import {
  beginEdit,
  bringToFront,
  canSteerItem,
  cancelEdit,
  editQueued,
  holdLabelKey,
  inQueue,
  isEditing,
  moveQueued,
  putBack,
  queueReady,
  removeQueued,
  withHold,
  type QueuePause,
  type QueuedMsg,
} from "./lib/queue";
import { canSteer } from "./lib/steer";
import { t } from "./i18n";

const q = (id: string, text = id, attachments: string[] = []): QueuedMsg => ({ id, text, attachments });
const ids = (items: QueuedMsg[]) => items.map((i) => i.id);

describe("editing a queued message", () => {
  it("saves the new text trimmed and closes the editor", () => {
    const items = beginEdit([q("a", "first"), q("b", "second")], "a");
    expect(items[0].editing).toBe(true);
    const { items: next, status } = editQueued(items, "a", "  first, better \n");
    expect(status).toBe("saved");
    expect(next[0]).toEqual({ id: "a", text: "first, better", attachments: [] });
    expect("editing" in next[0]).toBe(false);
    // the neighbour is the very same object, the original list is untouched
    expect(next[1]).toBe(items[1]);
    expect(items[0].text).toBe("first");
  });

  it("closes the editor without a change when the text is the same", () => {
    const open = beginEdit([q("a", "same")], "a");
    const { items, status } = editQueued(open, "a", " same ");
    expect(status).toBe("unchanged");
    expect(items[0].editing).toBeUndefined();
    expect(items[0].text).toBe("same");
    // nothing to close: the same array
    const closed = [q("a", "same")];
    expect(editQueued(closed, "a", "same").items).toBe(closed);
  });

  it("refuses to empty a message that has nothing else to send", () => {
    const open = beginEdit([q("a", "text")], "a");
    const r = editQueued(open, "a", "   ");
    expect(r.status).toBe("empty");
    // the editor stays open on the old text
    expect(r.items).toBe(open);
    expect(r.items[0]).toMatchObject({ text: "text", editing: true });
  });

  it("lets an attachment-only message have no text", () => {
    const open = beginEdit([q("a", "see file", ["/tmp/a.png"])], "a");
    const r = editQueued(open, "a", "");
    expect(r.status).toBe("saved");
    expect(r.items[0]).toEqual({ id: "a", text: "", attachments: ["/tmp/a.png"] });
  });

  it("says so when the message left the queue while its editor was open", () => {
    const open = beginEdit([q("a"), q("b")], "a");
    // the dispatcher took it (it was sent) or it was removed meanwhile
    const after = removeQueued(open, "a");
    const r = editQueued(after, "a", "too late");
    expect(r.status).toBe("gone");
    expect(r.items).toBe(after);
    expect(ids(r.items)).toEqual(["b"]);
    // cancelling a card that is gone is nothing too
    expect(cancelEdit(after, "a")).toBe(after);
  });

  it("has one editor open at a time", () => {
    const a = beginEdit([q("a"), q("b"), q("c")], "a");
    const b = beginEdit(a, "b");
    expect(b.map((i) => !!i.editing)).toEqual([false, true, false]);
    expect(isEditing(b)).toBe(true);
    // opening the one that is open, or one that isn't there: the same array
    expect(beginEdit(b, "b")).toBe(b);
    expect(beginEdit(b, "zzz")).toBe(b);
    expect(isEditing(cancelEdit(b, "b"))).toBe(false);
    expect(cancelEdit(b, "a")).toBe(b);
  });
});

describe("the dispatcher and an open editor", () => {
  it("takes the head only when there is one and nobody edits it", () => {
    expect(queueReady([])).toBe(false);
    expect(queueReady([q("a"), q("b")])).toBe(true);
    // the head is being edited: neither it nor the ones behind it go out
    expect(queueReady(beginEdit([q("a"), q("b")], "a"))).toBe(false);
    // a card further back doesn't hold the head
    expect(queueReady(beginEdit([q("a"), q("b")], "b"))).toBe(true);
  });

  it("goes on once the editor is saved or cancelled", () => {
    const open = beginEdit([q("a", "old")], "a");
    expect(queueReady(open)).toBe(false);
    expect(queueReady(editQueued(open, "a", "new").items)).toBe(true);
    expect(queueReady(cancelEdit(open, "a"))).toBe(true);
  });

  it("an item already taken by the dispatcher is not in the list to be edited", () => {
    // the dispatcher takes the head out before it sends it
    const head = q("a");
    const rest = removeQueued([head, q("b")], "a");
    expect(ids(rest)).toEqual(["b"]);
    expect(beginEdit(rest, "a")).toBe(rest);
    expect(editQueued(rest, "a", "x").status).toBe("gone");
    // a send that failed puts it back at the head: editable again
    const back = putBack(rest, head);
    expect(ids(back)).toEqual(["a", "b"]);
    expect(editQueued(back, "a", "fixed").status).toBe("saved");
  });

  it("takes the message out by id, not the head of the moment (the list may have been reordered)", () => {
    // the dispatcher saw [a, b] and chose a; before its update landed the person moved b up
    const reordered = moveQueued([q("a"), q("b")], "b", -1);
    expect(ids(reordered)).toEqual(["b", "a"]);
    expect(ids(removeQueued(reordered, "a"))).toEqual(["b"]);
  });

  it("never holds a message twice, whichever order the dispatcher's two updates are applied in", () => {
    const a = q("a");
    const start = [a, q("b")];
    // take it out, then put it back (a failed send): the original order
    expect(ids(putBack(removeQueued(start, "a"), a))).toEqual(["a", "b"]);
    // React may apply the put-back first (another lane) and the take-out later:
    // the render in between has it once, and the rebased result is the same
    const between = putBack(start, a);
    expect(between).toBe(start);
    expect(ids(between)).toEqual(["a", "b"]);
    expect(ids(putBack(removeQueued(between, "a"), a))).toEqual(["a", "b"]);
    // and a put-back into a list that has it already changes nothing, wherever it sits
    const second = [q("b"), a];
    expect(putBack(second, a)).toBe(second);
  });

  it("puts a message back first, with what it carries", () => {
    const msg = q("a", "text", ["/tmp/shot.png"]);
    const list = putBack([q("b")], msg);
    expect(list[0]).toBe(msg);
    expect(ids(list)).toEqual(["a", "b"]);
    expect(ids(putBack([], msg))).toEqual(["a"]);
  });
});

describe("reordering", () => {
  it("moves a card one place up or down", () => {
    const items = [q("a"), q("b"), q("c")];
    expect(ids(moveQueued(items, "b", -1))).toEqual(["b", "a", "c"]);
    expect(ids(moveQueued(items, "b", 1))).toEqual(["a", "c", "b"]);
    expect(ids(moveQueued(items, "a", 1))).toEqual(["b", "a", "c"]);
    expect(ids(items)).toEqual(["a", "b", "c"]);
  });

  it("stays put at either end and for a card that is gone (the same array)", () => {
    const items = [q("a"), q("b")];
    expect(moveQueued(items, "a", -1)).toBe(items);
    expect(moveQueued(items, "b", 1)).toBe(items);
    expect(moveQueued(items, "zzz", 1)).toBe(items);
    expect(moveQueued([], "a", 1)).toEqual([]);
  });

  it("changes who is sent next: the one moved to the top", () => {
    const items = moveQueued([q("a"), q("b")], "b", -1);
    expect(items[0].id).toBe("b");
  });
});

describe("removing and sending now", () => {
  it("removes one card", () => {
    const items = [q("a"), q("b"), q("c")];
    expect(ids(removeQueued(items, "b"))).toEqual(["a", "c"]);
    expect(removeQueued(items, "zzz")).toBe(items);
  });

  it("brings a card to the front, in place of the others' order", () => {
    const items = [q("a"), q("b"), q("c")];
    expect(ids(bringToFront(items, "c"))).toEqual(["c", "a", "b"]);
    // already first: the same array
    expect(bringToFront(items, "a")).toBe(items);
    expect(bringToFront(items, "zzz")).toBe(items);
  });

  it("closes an editor open on the card it sends", () => {
    const open = beginEdit([q("a"), q("b")], "a");
    const next = bringToFront(open, "a");
    expect(next[0].editing).toBeUndefined();
    expect(queueReady(next)).toBe(true);
    expect(ids(next)).toEqual(["a", "b"]);
    // …and one on a card behind it keeps its editor, now second
    const second = bringToFront(beginEdit([q("a"), q("b"), q("c")], "b"), "c");
    expect(ids(second)).toEqual(["c", "a", "b"]);
    expect(second[2].editing).toBe(true);
  });

  it("works on one session's list inside the record, leaving the others alone", () => {
    const queues = { s1: [q("a"), q("b")], s2: [q("c")] };
    const moved = inQueue(queues, "s1", (items) => moveQueued(items, "b", -1));
    expect(ids(moved.s1)).toEqual(["b", "a"]);
    expect(moved.s2).toBe(queues.s2);
    // nothing changed: the same record, so React skips the render
    expect(inQueue(queues, "s1", (items) => moveQueued(items, "a", -1))).toBe(queues);
    expect(inQueue(queues, "nope", (items) => items)).toBe(queues);
  });
});

describe("a held queue", () => {
  const none: ReadonlyMap<string, QueuePause> = new Map();

  it("still says why on its header, until a card is open for editing", () => {
    expect(holdLabelKey("limit")).toBe("chat.queue.paused");
    expect(holdLabelKey("failed")).toBe("chat.queue.pausedFailed");
    expect(holdLabelKey(null)).toBe("chat.queue.title");
    // an open editor says that nothing is sent, whatever the hold
    expect(holdLabelKey(null, true)).toBe("queue.editing");
    expect(holdLabelKey("limit", true)).toBe("queue.editing");
    expect(t("en", holdLabelKey(null, true))).toContain("until you save or cancel");
    expect(t("tr", holdLabelKey(null, true))).toContain("vazgeç");
  });

  it("is not touched by editing, moving or removing — the hold belongs to the session", () => {
    const held = withHold(none, "s1", "failed");
    const items = [q("a"), q("b")];
    editQueued(beginEdit(items, "a"), "a", "changed");
    moveQueued(items, "b", -1);
    removeQueued(items, "a");
    expect(held.get("s1")).toBe("failed");
    expect(withHold(held, "s1", "failed")).toBe(held);
  });

  it("is released by Send now, which also puts that card first", () => {
    // the composition App's "Send now" does: front of the queue, hold off
    const held = withHold(none, "s1", "limit");
    const queues = { s1: [q("a"), q("b"), q("c")] };
    const sent = inQueue(queues, "s1", (items) => bringToFront(items, "c"));
    const freed = withHold(held, "s1", null);
    expect(ids(sent.s1)).toEqual(["c", "a", "b"]);
    expect(freed.has("s1")).toBe(false);
    expect(queueReady(sent.s1)).toBe(true);
  });

  it("lets a card be edited while the queue is held, and then the head is ready to go", () => {
    // held after a failed send: the head went back, nobody has sent it yet
    const items = [q("a", "broken request"), q("b")];
    const { items: fixed, status } = editQueued(beginEdit(items, "a"), "a", "fixed request");
    expect(status).toBe("saved");
    expect(fixed[0].text).toBe("fixed request");
    expect(queueReady(fixed)).toBe(true);
  });
});

describe("steering", () => {
  it("only a text-only card that is not being edited can join the running turn", () => {
    expect(canSteerItem(q("a", "text"))).toBe(true);
    expect(canSteerItem(q("a", "text", ["/tmp/shot.png"]))).toBe(false);
    expect(canSteerItem({ ...q("a"), editing: true })).toBe(false);
  });

  it("is today's Codex rule: a running Codex turn through its app-server", () => {
    const ctx = { running: true, provider: "codex" as const, settings: {} };
    expect(canSteer(ctx)).toBe(true);
    expect(canSteer({ ...ctx, settings: { codex_live: true } })).toBe(true);
    // Live answers off = `codex exec`, which can't be steered…
    expect(canSteer({ ...ctx, settings: { codex_live: false } })).toBe(false);
    // …unless the turn is Supervised, which always runs through the app-server
    expect(canSteer({ ...ctx, settings: { codex_live: false, permissions: { codex: "supervised" } } })).toBe(true);
    expect(canSteer({ ...ctx, settings: null })).toBe(true);
  });

  it("is off when nothing runs and for the CLIs that have no mid-turn input yet", () => {
    expect(canSteer({ running: false, provider: "codex", settings: {} })).toBe(false);
    for (const provider of ["claude", "opencode", "copilot", "cursor", "grok", "pi", "antigravity"] as const) {
      expect(canSteer({ running: true, provider, settings: { codex_live: true } }), provider).toBe(false);
    }
    expect(canSteer({ running: true, provider: undefined, settings: {} })).toBe(false);
  });
});
