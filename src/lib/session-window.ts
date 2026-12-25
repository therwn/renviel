import type { ChatMsg, Profile, Provider, Session, StreamEvent } from "../api";
import type { I18nKey } from "../i18n";
import { providerName, sameVendor } from "../providers";
import { mergeLive, withApprovals } from "./live";
import { lastRequestIndex } from "./requests";

// A session in a window of its own — the rules that need no DOM. The window
// (components/SessionWindow.tsx over lib/session-window-host.ts) is NOT a
// second App: the main window is the one host of everything that sends or
// notifies by itself (the send queue, auto-continue, workflows, the goal loop,
// automations, notifications, the update check…). A session window shows one
// session and acts only when its person does: send, stop, switch, undo.

/** Window labels, mirroring src-tauri/src/session_window.rs (src/session-window.test.ts reads that file). */
export const SESSION_WINDOW_PREFIX = "session-";
const MAX_ID_LEN = 100;

/** Session ids are uuids; labels allow letters, digits, `-` and `_` (and the backend refuses anything else). */
export const plainSessionId = (id: string): boolean => id.length > 0 && id.length <= MAX_ID_LEN && /^[A-Za-z0-9_-]+$/.test(id);

export const sessionWindowLabel = (id: string): string | null => (plainSessionId(id) ? SESSION_WINDOW_PREFIX + id : null);

/** The session a window label names (null: not a session window). */
export function sessionIdFromLabel(label: string): string | null {
  if (!label.startsWith(SESSION_WINDOW_PREFIX)) return null;
  const id = label.slice(SESSION_WINDOW_PREFIX.length);
  return plainSessionId(id) ? id : null;
}

/** A visual's own window: `visual-<session>:<id>`, as session_window.rs
 *  `visual_label` makes it; null when the label isn't one. */
export function visualFromLabel(label: string): { session: string; id: string } | null {
  if (!label.startsWith("visual-")) return null;
  const parts = label.slice("visual-".length).split(":");
  if (parts.length !== 2 || !plainSessionId(parts[0]) || !plainSessionId(parts[1])) return null;
  return { session: parts[0], id: parts[1] };
}

/** The OS title (session_window.rs title_for): the session's title, trimmed, then the product. */
export function windowTitle(sessionTitle: string): string {
  const t = [...sessionTitle.trim()]
    .filter((c) => !/\p{Cc}/u.test(c))
    .slice(0, 80)
    .join("")
    .trim();
  return t ? `${t} · Renviel` : "Renviel";
}

/** A session window keeps its own composer drafts: two windows holding one
 *  session must not write one saved draft over each other (a message already
 *  sent from one would come back from the other). Per window — each window is
 *  its own JS context, so this is set once, before the chat mounts. */
export const SESSION_WINDOW_DRAFT_SCOPE = "-w";

/** What the backend tells every window (event names, see session_window.rs). */
export const SESSION_WINDOWS_EVENT = "session-windows";
export const SESSION_SAVED_EVENT = "session-saved";
export const SETTINGS_CHANGED_EVENT = "settings-changed";

type Approval = Extract<StreamEvent, { type: "approval" }>;

/** The window's view of its session's turn: running or not, and what it shows meanwhile. */
export interface TurnView {
  running: boolean;
  live: StreamEvent[];
}

export const IDLE_TURN: TurnView = { running: false, live: [] };

/** `send_message` emits this the moment it has claimed the session — a window that
 *  did not send learns of the turn here, before the CLI says anything. */
export const TURN_STARTED = "turn started";

export const startsTurn = (ev: StreamEvent): boolean => ev.type === "info" && ev.message === TURN_STARTED;

/** A turn that another window sent: the start marker of a session this window doesn't count as
 *  running. Every send of this window marks the session running before it asks the backend, so
 *  a marker that finds it unmarked is somebody else's. The main window then counts the session as
 *  running too (its queue must not send into it) and a goal loop that was driving it ends (a person
 *  took over). */
export const isForeignTurnStart = (ev: StreamEvent, runningHere: boolean): boolean => startsTurn(ev) && !runningHere;

/** One agent event of the window's session applied to its turn view. `done` ends the turn;
 *  the start marker opens one; an answered approval changes a card, never the running state;
 *  anything else is the turn at work — also when this window missed its start (it opened
 *  mid-turn, or the event is a check's). Other `info` events aren't drawn (App drops them too). */
export function applyEvent(view: TurnView, ev: StreamEvent): TurnView {
  if (ev.type === "done") return IDLE_TURN;
  if (ev.type === "info") return startsTurn(ev) ? { running: true, live: [] } : view;
  if (ev.type === "approval_done") {
    const live = mergeLive(view.live, ev);
    return live.length === view.live.length ? view : { ...view, live };
  }
  // a card the window was already handed (`turn_snapshot` and the event can both reach it, in either order)
  if (ev.type === "approval" && view.live.some((x) => x.type === "approval" && x.id === ev.id)) {
    return view.running ? view : { ...view, running: true };
  }
  return { running: true, live: mergeLive(view.live, ev) };
}

/** What `turn_snapshot` answers. */
export interface TurnSnapshot {
  running: boolean;
  approvals: Approval[];
}

/** An answer to `turn_snapshot`, asked when the window had seen `askedAt` events and
 *  now has seen `nowSeq`: an event that arrived meanwhile is newer than the answer (a
 *  `done` may have passed it on the way), so the answer is dropped (null) and asked
 *  again. Otherwise it brings the view in line: a turn this window didn't know, its
 *  approval cards (never twice), or a turn that ended without the window hearing it. */
export function applySnapshot(view: TurnView, snap: TurnSnapshot, askedAt: number, nowSeq: number): TurnView | null {
  if (askedAt !== nowSeq) return null;
  if (!snap.running) return view.running || view.live.length ? IDLE_TURN : view;
  const live = withApprovals(view.live, snap.approvals);
  return view.running && live === view.live ? view : { running: true, live };
}

/** `send_message` refuses a session whose turn runs ("a turn is already running in this
 *  session"): another window sent first. The session does run, so a refusal like that
 *  must not clear the window's mark — the turn's own `done` will. */
export const isBusyRefusal = (e: unknown): boolean => /already running/i.test(String(e));

/** Switching right after a usage limit to another account of the SAME provider gets
 *  around that limit (against most providers' terms): the person is asked first, in
 *  the main window (App.requestSwitch) and in session windows alike. Returns the two
 *  products to name in the question (`limitQuestion`; not the same one when one company
 *  has both, `vendorOf`), else null. */
export function sameProviderAfterLimit(
  session: Pick<Session, "messages" | "profile_id">,
  profiles: readonly Pick<Profile, "id" | "provider">[],
  targetId: string,
): { from: Provider; to: Provider } | null {
  const cur = profiles.find((p) => p.id === session.profile_id);
  const target = profiles.find((p) => p.id === targetId);
  if (!cur || !target || !sameVendor(cur, target)) return null;
  const last = [...session.messages].reverse().find((m) => !(m.role === "agent" && m.kind === "second"));
  return last?.role === "system" && last.kind === "usagelimit" ? { from: cur.provider, to: target.provider } : null;
}

export function limitQuestion(pair: { from: Provider; to: Provider }, t: (key: I18nKey, vars?: Record<string, string | number>) => string): { text: string; title: string } {
  const name = providerName(pair.from);
  return pair.from === pair.to
    ? { text: t("app.switch.sameProviderLimit", { name }), title: t("app.switch.sameProviderTitle") }
    : { text: t("app.switch.sameCompanyLimit", { name, other: providerName(pair.to) }), title: t("app.switch.sameCompanyTitle") };
}

/** Index of the session's last request (-1: none); a steered row is passed over. */
export function lastUserIndex(messages: readonly Pick<ChatMsg, "role" | "kind" | "turn" | "ts">[]): number {
  return lastRequestIndex(messages);
}

/** `a` and `b` hold the same ids (the event repeats the whole list; an unchanged one must not re-render). */
export function sameIds(a: ReadonlySet<string>, b: readonly string[]): boolean {
  return a.size === b.length && b.every((id) => a.has(id));
}
