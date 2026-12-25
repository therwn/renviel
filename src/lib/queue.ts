// The send queue's hold: why a session's queued messages wait. Pure, so the
// transitions and labels are checked without React (App keeps the state).

/** a usage limit (every queued message would hit the same wall) or a send
 *  that failed (it would only fail the same way) */
export type QueuePause = "limit" | "failed";

/** `holds` with `sid` held for `why` (null = released). The same map comes
 *  back when nothing changes, so React skips the render. */
export function withHold(
  holds: ReadonlyMap<string, QueuePause>,
  sid: string,
  why: QueuePause | null
): ReadonlyMap<string, QueuePause> {
  if ((holds.get(sid) ?? null) === why) return holds;
  const next = new Map(holds);
  if (why) next.set(sid, why);
  else next.delete(sid);
  return next;
}

/** the locale key that says what the queue is doing (a hold says why it
 *  waits; a card open for editing says nothing goes out until it is closed) */
export function holdLabelKey(
  why: QueuePause | null,
  editing = false
): "chat.queue.title" | "chat.queue.paused" | "chat.queue.pausedFailed" | "queue.editing" {
  if (editing) return "queue.editing";
  if (why === "failed") return "chat.queue.pausedFailed";
  return why ? "chat.queue.paused" : "chat.queue.title";
}

/* ------------------------------------------------------------ the cards */

/** A message typed while the agent works. */
export interface QueuedMsg {
  id: string;
  text: string;
  attachments: string[];
  /** its card is open for editing: the queue doesn't send it (nor the ones
   *  behind it) until it is saved or cancelled, or the person would watch the
   *  old text go out under the editor */
  editing?: boolean;
}

/** How a queued message's edit ended. `gone` = it left the queue while the
 *  editor was open (it was sent, or removed): nothing to save into. `empty` =
 *  no text and no attachment, so there'd be nothing to send. */
export type EditStatus = "saved" | "unchanged" | "empty" | "gone";

const indexOf = (items: readonly QueuedMsg[], id: string) => items.findIndex((q) => q.id === id);

/** Opens `id`'s editor (only one at a time). The same array comes back when
 *  there is no such message, or it is the only one open already. */
export function beginEdit(items: QueuedMsg[], id: string): QueuedMsg[] {
  const at = indexOf(items, id);
  if (at < 0) return items;
  if (items.every((q) => !!q.editing === (q.id === id))) return items;
  return items.map((q) => (!!q.editing === (q.id === id) ? q : { ...q, editing: q.id === id }));
}

/** Closes `id`'s editor without changing the text. */
export function cancelEdit(items: QueuedMsg[], id: string): QueuedMsg[] {
  const at = indexOf(items, id);
  if (at < 0 || !items[at].editing) return items;
  const { editing: _closed, ...rest } = items[at];
  return items.map((q, i) => (i === at ? rest : q));
}

/** Saves `text` into `id` and closes its editor. The text is stored trimmed
 *  (like a sent one); an attachment-only message may have none. */
export function editQueued(items: QueuedMsg[], id: string, text: string): { items: QueuedMsg[]; status: EditStatus } {
  const at = indexOf(items, id);
  if (at < 0) return { items, status: "gone" };
  const cur = items[at];
  const next = text.trim();
  if (!next && cur.attachments.length === 0) return { items, status: "empty" };
  if (next === cur.text) return { items: cancelEdit(items, id), status: "unchanged" };
  const { editing: _closed, ...rest } = cur;
  return { items: items.map((q, i) => (i === at ? { ...rest, text: next } : q)), status: "saved" };
}

/** Moves `id` one place up (-1) or down (+1). The same array comes back at an
 *  end of the list or for an unknown id. */
export function moveQueued(items: QueuedMsg[], id: string, dir: -1 | 1): QueuedMsg[] {
  const at = indexOf(items, id);
  const to = at + dir;
  if (at < 0 || to < 0 || to >= items.length) return items;
  const out = [...items];
  [out[at], out[to]] = [out[to], out[at]];
  return out;
}

/** `items` without `id`. */
export function removeQueued(items: QueuedMsg[], id: string): QueuedMsg[] {
  return indexOf(items, id) < 0 ? items : items.filter((q) => q.id !== id);
}

/** `id` first in line ("Send now": the dispatcher sends the head). An editor
 *  open on it closes: it is about to go out as it stands. */
export function bringToFront(items: QueuedMsg[], id: string): QueuedMsg[] {
  const at = indexOf(items, id);
  if (at < 0) return items;
  const it = items[at];
  if (at === 0 && !it.editing) return items;
  const { editing: _closed, ...rest } = it;
  return [rest, ...items.filter((q) => q.id !== id)];
}

/** Applies `op` to session `sid`'s list inside the per-session record; the same
 *  record comes back when the list didn't change, so React skips the render. */
export function inQueue(
  queues: Record<string, QueuedMsg[]>,
  sid: string,
  op: (items: QueuedMsg[]) => QueuedMsg[]
): Record<string, QueuedMsg[]> {
  const cur = queues[sid];
  if (!cur) return queues;
  const next = op(cur);
  return next === cur ? queues : { ...queues, [sid]: next };
}

/** `msg` back at the head of the list (a send that failed must not eat it). It
 *  is not added a second time when it is there already: React applies the
 *  dispatcher's "take it out" and this "put it back" in separate passes when
 *  they land in different lanes, and a render in between must never hold the
 *  same message twice (duplicate keys). */
export function putBack(items: QueuedMsg[], msg: QueuedMsg): QueuedMsg[] {
  return indexOf(items, msg.id) >= 0 ? items : [msg, ...items];
}

/** The dispatcher may take the head: there is one, and nobody is editing it. */
export const queueReady = (items: readonly QueuedMsg[]): boolean => items.length > 0 && !items[0].editing;

/** Is a card open for editing? */
export const isEditing = (items: readonly QueuedMsg[]): boolean => items.some((q) => q.editing);

/** Can this message join the running turn (Steer)? Text only: what a running
 *  turn accepts mid-way carries no attachments, and a card open for editing
 *  isn't final yet. Whether the session's CLI takes mid-turn input at all is
 *  `canSteer` (lib/steer.ts). */
export const canSteerItem = (item: Pick<QueuedMsg, "attachments" | "editing">): boolean =>
  item.attachments.length === 0 && !item.editing;
