// Which session needs the person? With several turns running at once the
// sidebar and the dock badge all answer from this one place.
// Pure, so every rule is held by tests without React (the hook that feeds it
// the app's state is hooks/useAttention.ts).
//
// What it builds on, nothing is counted twice:
//  - `runningIds` (App): a turn is in flight;
//  - the live approval cards (`approval` / `approval_done` events and the
//    `turns-resync` a restarted window gets): a turn waits for a go-ahead;
//  - the send queue and its hold (`QueuePause`): queued messages are stuck;
//  - a paused workflow run;
//  - how a turn ended while nobody was looking (the `done` event + the
//    transcript's usage-limit / error row), kept per session until the person
//    opens it again.
import type { ChatMsg, Session } from "../api";
import type { QueuePause } from "./queue";
import type { WorkflowRun } from "./workflows";

export type AttentionState = "needs-you" | "error" | "running" | "done-unread" | "idle";

/** How loud each state is, the strongest first. Only the first two want the
 *  person to look (`wantsLook`); a running turn doesn't, and a turn that
 *  finished unseen draws nothing (owner 2026-10-18: a finished run is not news
 *  in the sidebar; the state stays for the notification logic). */
export const ATTENTION_ORDER: readonly AttentionState[] = ["needs-you", "error", "running", "done-unread", "idle"];

export const attentionRank = (s: AttentionState): number => ATTENTION_ORDER.indexOf(s);

/** The states a person is told about: something is waiting on them, or failed. */
export type LookState = Extract<AttentionState, "needs-you" | "error">;
export const wantsLook = (s: AttentionState): s is LookState => s === "needs-you" || s === "error";

/** Why a session is in its state — the badge's tooltip says it. */
export type AttentionReason =
  | "approval" // a turn waits for the person's go-ahead
  | "question" // a turn waits for the person's answer to what it asked
  | "workflow" // a workflow run is paused (retry / skip / stop)
  | "queue-limit" // queued messages held after a usage limit
  | "queue-failed" // queued messages held because a send failed
  | "limit" // the turn ended at a usage limit
  | "error" // the turn failed
  | "running"
  | "unread" // finished, not opened yet
  | "marked"; // the person marked it unread themselves (a row's menu)

export interface Attention {
  state: AttentionState;
  reason: AttentionReason | null;
}

export const IDLE: Attention = { state: "idle", reason: null };

/** How the latest turn of a session ended while nobody was looking. Kept
 *  until the session is on screen again. "marked" = the person marked the
 *  session unread from its row's menu (nothing ended: a mark of their own). */
export type Unseen = "ok" | "limit" | "error" | "marked";

export interface AttentionInput {
  /** a turn is in flight */
  running: boolean;
  /** what a turn of this session waits for from the person (an approval, an
   *  answer to its question), null = nothing */
  waiting: WaitKind | null;
  /** the workflow run on this session, if any */
  workflow: WorkflowRun["status"] | null;
  /** messages waiting in the send queue */
  queued: number;
  /** the queue is held (usage limit / a send that failed) */
  hold: QueuePause | null;
  /** how the latest turn ended unseen (null = seen, or never ended) */
  unseen: Unseen | null;
  /** "Continue automatically" is armed: a usage limit needs nothing from the person */
  resumeArmed: boolean;
}

/** The ladder, top to bottom: what blocks on the person now (an approval, a
 *  paused workflow, a held queue) beats a running turn; then how the last
 *  turn ended unseen. A limit or error marker alone says nothing — a session
 *  that ended at a limit last week isn't "needs you" today, and one the person
 *  has looked at is theirs to decide about. */
export function classify(i: AttentionInput): Attention {
  if (i.waiting) return { state: "needs-you", reason: i.waiting };
  if (i.workflow === "paused") return { state: "needs-you", reason: "workflow" };
  if (i.queued > 0 && i.hold) return { state: "needs-you", reason: i.hold === "failed" ? "queue-failed" : "queue-limit" };
  if (i.running || i.workflow === "running") return { state: "running", reason: "running" };
  if (i.unseen === "ok") return { state: "done-unread", reason: "unread" };
  if (i.unseen === "marked") return { state: "done-unread", reason: "marked" };
  // an armed auto-continue will send the request by itself
  if (i.unseen === "limit" && !i.resumeArmed) return { state: "needs-you", reason: "limit" };
  if (i.unseen === "error") return { state: "error", reason: "error" };
  return IDLE;
}

export const sessionAttention = (i: AttentionInput): AttentionState => classify(i).state;
export const attentionReason = (i: AttentionInput): AttentionReason | null => classify(i).reason;

/** How a failed turn's transcript ends: the usage-limit or error row the
 *  runner writes last (a second opinion and the hidden row that only carries a
 *  turn's summary don't count), else null — a turn the person stopped. */
export function endOfTurn(messages: readonly ChatMsg[]): "limit" | "error" | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "agent" && m.kind === "second") continue;
    if (m.role === "system" && m.kind === "turn") continue;
    if (m.role === "system" && m.kind === "usagelimit") return "limit";
    if (m.role === "system" && m.kind === "error") return "error";
    return null;
  }
  return null;
}

/** What a finished turn leaves for a session nobody was looking at: "ok" for a
 *  success, the marker a failed turn ended on, null for a stopped one (the
 *  person did that, nothing to tell). `messages` = the stored transcript. */
export function unseenAfterDone(ok: boolean, messages: readonly ChatMsg[] | null): Unseen | null {
  if (ok) return "ok";
  return messages ? endOfTurn(messages) : null;
}

/* ---------------------------------------------------- approvals waiting */

/** what a card wants from the person: a go-ahead, or an answer */
export type WaitKind = "approval" | "question";

/** session id → the cards still waiting there, by id */
export type ApprovalMap = ReadonlyMap<string, ReadonlyMap<string, WaitKind>>;

/** the card's `kind` is what it is about ("command", "question", …) */
const waitKind = (kind?: string): WaitKind => (kind === "question" ? "question" : "approval");

/** What a session waits for: an approval wins over a question beside it. */
export function waitingFor(cards: ReadonlyMap<string, WaitKind> | undefined): WaitKind | null {
  if (!cards?.size) return null;
  return [...cards.values()].includes("approval") ? "approval" : "question";
}

/** How many of a session's waiting cards are questions. */
export const questionsWaiting = (cards: ReadonlyMap<string, WaitKind> | undefined): number =>
  cards ? [...cards.values()].filter((k) => k === "question").length : 0;

/** `map` after one agent event of session `sid` (the same map comes back when
 *  nothing changes, so React skips the render): a card opens, is answered, or
 *  the turn ended and takes its cards with it. */
export function approvalsAfter(
  map: ApprovalMap,
  sid: string,
  ev: { type: string; id?: string; kind?: string }
): ApprovalMap {
  if (ev.type === "approval" && ev.id != null) {
    const cur = map.get(sid);
    if (cur?.has(ev.id)) return map;
    const next = new Map(map);
    next.set(sid, new Map([...(cur ?? []), [ev.id, waitKind(ev.kind)]]));
    return next;
  }
  if (ev.type === "approval_done" && ev.id != null) {
    const cur = map.get(sid);
    if (!cur?.has(ev.id)) return map;
    const next = new Map(map);
    const left = new Map(cur);
    left.delete(ev.id);
    if (left.size) next.set(sid, left);
    else next.delete(sid);
    return next;
  }
  if (ev.type === "done" && map.has(sid)) {
    const next = new Map(map);
    next.delete(sid);
    return next;
  }
  return map;
}

/** `map` after a restarted window was told which turns wait on which cards:
 *  those sessions' cards are exactly the ones listed (a session not listed
 *  has no turn in flight, so nothing waits there). */
export function approvalsFromResync(
  map: ApprovalMap,
  turns: readonly { session_id: string; approvals: readonly { id: string; kind?: string }[] }[]
): ApprovalMap {
  const next = new Map<string, ReadonlyMap<string, WaitKind>>();
  for (const t of turns) if (t.approvals.length) next.set(t.session_id, new Map(t.approvals.map((a) => [a.id, waitKind(a.kind)])));
  const same =
    next.size === map.size &&
    [...next].every(([sid, ids]) => {
      const cur = map.get(sid);
      return cur != null && cur.size === ids.size && [...ids.keys()].every((id) => cur.has(id));
    });
  return same ? map : next;
}

/* ------------------------------------------------------------ the map */

/** What App knows, as one bundle. */
export interface AttentionContext {
  running: ReadonlySet<string>;
  approvals: ApprovalMap;
  queues: Readonly<Record<string, readonly unknown[]>>;
  holds: ReadonlyMap<string, QueuePause>;
  workflows: Readonly<Record<string, Pick<WorkflowRun, "status"> | undefined>>;
  unseen: Readonly<Record<string, Unseen | undefined>>;
}

/** One session's attention from the app's state. */
export function attentionOf(s: Pick<Session, "id" | "resume_at">, ctx: AttentionContext): Attention {
  return classify({
    running: ctx.running.has(s.id),
    waiting: waitingFor(ctx.approvals.get(s.id)),
    workflow: ctx.workflows[s.id]?.status ?? null,
    queued: ctx.queues[s.id]?.length ?? 0,
    hold: ctx.holds.get(s.id) ?? null,
    unseen: ctx.unseen[s.id] ?? null,
    resumeArmed: s.resume_at != null,
  });
}

/** Every session's attention, by id. */
export function attentionMap(
  sessions: readonly Pick<Session, "id" | "resume_at">[],
  ctx: AttentionContext
): Map<string, Attention> {
  const out = new Map<string, Attention>();
  for (const s of sessions) out.set(s.id, attentionOf(s, ctx));
  return out;
}

export interface AttentionCounts {
  "needs-you": number;
  error: number;
  running: number;
  "done-unread": number;
  idle: number;
  /** needs-you + error: the sessions worth opening */
  look: number;
  /** the louder of those two that is present */
  top: LookState | null;
}

/** How many sessions are in each state (a collapsed group's pill, the footer
 *  chip). */
export function attentionCounts(states: Iterable<AttentionState>): AttentionCounts {
  const c: AttentionCounts = { "needs-you": 0, error: 0, running: 0, "done-unread": 0, idle: 0, look: 0, top: null };
  for (const s of states) c[s]++;
  c.look = c["needs-you"] + c.error;
  c.top = c["needs-you"] ? "needs-you" : c.error ? "error" : null;
  return c;
}

/** Whether ⌘⌥A walks to this session: it wants a look (needs you, failed), or
 *  the person marked it unread themselves. */
export const nextWorthy = (a: Attention): boolean => wantsLook(a.state) || a.reason === "marked";

/** The session to open next (⌘⌥A / Ctrl+Alt+A, ⌘K): the strongest state first,
 *  the one waiting longest within a state, and after the one on screen when it
 *  is in the list itself (so repeated presses walk through all of them). The
 *  sessions the person marked unread come after the ones that want a look.
 *  null = nothing to go to. */
export function nextAttention(
  sessions: readonly Pick<Session, "id" | "updated_at">[],
  byId: ReadonlyMap<string, Attention>,
  activeId: string | null
): string | null {
  const list = sessions
    .filter((s) => nextWorthy(byId.get(s.id) ?? IDLE))
    .sort(
      (a, b) =>
        attentionRank(byId.get(a.id)!.state) - attentionRank(byId.get(b.id)!.state) ||
        a.updated_at - b.updated_at ||
        a.id.localeCompare(b.id)
    );
  if (!list.length) return null;
  const at = list.findIndex((s) => s.id === activeId);
  return list[at >= 0 ? (at + 1) % list.length : 0].id;
}

/* -------------------------------------------- what is kept between runs */

/** localStorage key of the unseen map (per viewer, like the layout) */
export const UNSEEN_KEY = "renviel-unseen";

/** Read the stored unseen map: only well-formed entries of sessions that exist. */
export function parseUnseen(raw: string | null, known?: ReadonlySet<string>): Record<string, Unseen> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
    const out: Record<string, Unseen> = {};
    for (const [sid, kind] of Object.entries(v)) {
      if ((kind === "ok" || kind === "limit" || kind === "error" || kind === "marked") && (!known || known.has(sid))) out[sid] = kind;
    }
    return out;
  } catch {
    return {};
  }
}

/** `unseen` without the sessions that are gone. The same object comes back when
 *  nothing was dropped. */
export function pruneUnseen<T>(unseen: Record<string, T>, known: ReadonlySet<string>): Record<string, T> {
  const gone = Object.keys(unseen).filter((sid) => !known.has(sid));
  if (!gone.length) return unseen;
  const out = { ...unseen };
  for (const sid of gone) delete out[sid];
  return out;
}

/** localStorage key of when each session was last on screen (ms), per viewer:
 *  the "while you were away" line (lib/recap.ts) counts what happened since */
export const SEEN_AT_KEY = "renviel-seen-at";

/** Read the stored "last seen" map: only finite positive times. */
export function parseSeenAt(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
    const out: Record<string, number> = {};
    for (const [sid, at] of Object.entries(v)) if (typeof at === "number" && Number.isFinite(at) && at > 0) out[sid] = at;
    return out;
  } catch {
    return {};
  }
}

/** Just before the latest request of a transcript (ms), 0 for none: what "while
 *  you were away" counts from for a session never on screen in this window. */
export function lastRequestAt(messages: readonly Pick<ChatMsg, "role" | "ts">[]): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") return messages[i].ts * 1000 - 1;
  return 0;
}
