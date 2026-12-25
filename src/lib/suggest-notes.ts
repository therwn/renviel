import type { ChatMsg } from "../api";
import { t, type I18nKey } from "../i18n";
import { readTurn } from "./goal-loop";
import { isRequestAt } from "./requests";
import { agentToolsReach, isReadOnlyPerm, readOnlyPermOf } from "../providers";
import { READ_ONLY_TURN } from "./permission";
import type { Provider } from "../api";
import { NOTES_ANSWERED_KEY } from "./agent-memory";

// "Suggest notes from this session" (2026-12-09): one turn, started by the
// person, in which the session's own agent looks back over the conversation
// and files a few memory notes through Renviel's `memory_propose` tool
// (renviel_tools.rs). The notes wait in the session's Memory block for Keep /
// Drop as any proposal does. Reached from the session's menu, ⌘K and
// `/notes`; and the person's avatar offers it once in a long session that has
// gone quiet (an optional suggestion, `SuggestTopic` "notes"). Nothing here
// sends anything: the click does.
//
// The turn runs in the provider's read-only mode, for that turn only
// (`notesTurn`: send_message's "read-only", checked in main.rs)
// wherever Renviel's tools still reach a read-only turn (Codex, Claude,
// OpenCode): the agent can't change anything, and renviel_tools keeps a
// read-only turn's notes waiting even with auto-accept on. Elsewhere (Cursor
// and Pi lose the tools in their read-only modes; Copilot, Grok and
// Antigravity have none) it runs in the account's own mode with a prompt that
// says not to change files, and waits while "Keep agents' proposals without
// asking" is on and that mode can act: notes drawn from tool output and
// fetched pages must not stay by themselves. And
// it is housekeeping, not the person's request: an armed goal loop doesn't
// start with it (`goalSeesSend`), and it waits while a loop drives the
// session.

/** the message the action sends, in the app's language */
export const NOTES_PROMPT_KEY: I18nKey = "notes.prompt";

/** the person's requests a session needs before the avatar offers it */
export const NOTES_MIN_REQUESTS = 12;
/** how long the session stays quiet after its last turn before the offer */
export const NOTES_IDLE_MS = 20_000;
/** a turn that ended longer ago than this brings no offer: opening an old
 *  session (or one carried over from a terminal) is browsing, not a session
 *  that just went quiet */
export const NOTES_FRESH_MS = 60 * 60_000;

/** why the action can't run now */
export type NotesBlock = "running" | "goal" | "tools" | "memory" | "reach" | "autokeep" | "empty";

/** the reason shown on hover, per block */
export const NOTES_WHY: Record<NotesBlock, I18nKey> = {
  running: "notes.why.running",
  goal: "notes.why.goal",
  tools: "notes.why.tools",
  memory: "notes.why.memory",
  reach: "notes.why.reach",
  autokeep: "notes.why.autokeep",
  empty: "notes.why.empty",
};

/** Whether the action can run on a session, and if not why (the first reason
 *  that holds). */
export function notesBlock(o: {
  /** a turn runs in the session */
  running: boolean;
  /** a goal loop drives the session (lib/goal-loop-driver.ts `busy`): it
   *  sends its own turns and checks between them */
  goalRunning: boolean;
  /** Settings → Advanced "Renviel tools for agents" */
  agentTools: boolean;
  /** Settings → Memory "Give agents the memory" */
  memoryOn: boolean;
  /** Renviel's tools reach this account's turn in its mode (`agentToolsReach`,
   *  and not a Grok project that names its own `renviel` server) */
  reach: boolean;
  /** Settings → Memory "Keep agents' proposals without asking" would keep
   *  this turn's notes at once (`memoryAutoKeeps`) */
  autoKeep: boolean;
  /** the session holds at least one message */
  hasMessages: boolean;
}): NotesBlock | null {
  if (o.running) return "running";
  if (o.goalRunning) return "goal";
  if (!o.agentTools) return "tools";
  if (!o.memoryOn) return "memory";
  if (!o.reach) return "reach";
  if (o.autoKeep) return "autokeep";
  if (!o.hasMessages) return "empty";
  return null;
}

/** The mode the notes turn runs in: the provider's read-only mode for this
 *  turn (`lower`, sent as READ_ONLY_TURN) where the account's mode can act and
 *  Renviel's tools reach a read-only turn; else the account's own `perm`. */
export function notesTurn(provider: Provider, ownFolder: boolean, perm: string): { lower: typeof READ_ONLY_TURN | undefined; perm: string } {
  const ro = readOnlyPermOf(provider);
  if (ro && !isReadOnlyPerm(provider, perm) && agentToolsReach(provider, ownFolder, ro)) return { lower: READ_ONLY_TURN, perm: ro };
  return { lower: undefined, perm };
}

/** Whether a turn in permission mode `perm` keeps its `memory_propose` notes
 *  without asking: "Keep agents' proposals without asking" is on and the mode
 *  can act (renviel_tools.rs `memory_propose`: `memory_auto_accept &&
 *  !read_only`, read-only = `Provider::is_read_only_perm`). */
export function memoryAutoKeeps(autoAccept: boolean, provider: Provider, perm: string): boolean {
  return autoAccept && !isReadOnlyPerm(provider, perm);
}

/** the action's message, in either language (trimmed) */
export function isNotesPrompt(text: string): boolean {
  return ownPrompts().includes(text.trim());
}

/** Whether a goal loop treats a send as the person's request (App `send`):
 *  not /compact and not this action's message, which are housekeeping. An
 *  armed loop stays armed for the request that follows. */
export function goalSeesSend(text: string): boolean {
  return text.trim() !== "/compact" && !isNotesPrompt(text);
}

/** a `memory_propose` call's row, on every CLI: named after the tool
 *  (`mcp__renviel__memory_propose` on Claude, and the other CLIs' rows as
 *  engine.rs names them; whatever ends in it on Pi), or Codex's
 *  `mcp_tool_call` with the tool's name as its text (lib/visuals.ts
 *  `isVisualRow` reads show_visual the same way) */
export function isMemoryProposeRow(kind: string, text: string): boolean {
  return /memory_propose$/.test(kind) || (kind === "mcp_tool_call" && /^(?:renviel[/:._ -]+)?memory_propose\b/.test(text));
}

/** the action's own message, in either language */
const ownPrompts = (): string[] => (["en", "tr"] as const).map((l) => t(l, NOTES_PROMPT_KEY).trim());

/** the requests the person made in the session (steers left out) */
export function requestCount(messages: readonly ChatMsg[]): number {
  let n = 0;
  for (let i = 0; i < messages.length; i++) if (isRequestAt(messages, i)) n++;
  return n;
}

/** What the transcript says about the offer: the time (ms) from which it may
 *  show, or null for not in this session. After `NOTES_MIN_REQUESTS`
 *  requests, the latest turn finished well, no note came from the session
 *  yet (no `memory_propose` row) and the action wasn't sent there already;
 *  `NOTES_IDLE_MS` after the session's last row, and only while that row is
 *  under `NOTES_FRESH_MS` old at `now` (an old session opened again is not
 *  one that just went quiet). Only the messages: worked out once per
 *  transcript, not per keystroke. */
export function notesDue(messages: readonly ChatMsg[], now: number): number | null {
  if (!messages.length) return null;
  const last = messages[messages.length - 1].ts * 1000;
  if (now - last > NOTES_FRESH_MS) return null;
  if (requestCount(messages) < NOTES_MIN_REQUESTS) return null;
  if (readTurn(messages as ChatMsg[]).end !== "ok") return null;
  const own = ownPrompts();
  for (const m of messages) {
    if (m.role === "tool" && isMemoryProposeRow(m.kind ?? "", m.text)) return null;
    if (m.role === "user" && own.includes(m.text.trim())) return null;
  }
  return last + NOTES_IDLE_MS;
}

/** what the offer needs that is known at once */
export interface NotesOfferBase {
  due: number | null;
  block: NotesBlock | null;
  may: boolean;
  answered: boolean;
  typing: boolean;
}

/** Whether the rest is worth asking the backend about (the proposals waiting,
 *  the automation runs): only where the action could run, while this kind of
 *  suggestion may come (`mayOffer`: the switch, its own switch, the back-off),
 *  the person hasn't answered it in this session and nothing is typed. */
export function notesWorthAsking(o: NotesOfferBase): boolean {
  return o.due != null && !o.block && o.may && !o.answered && !o.typing;
}

/** When the avatar offers it: `due` (from `notesDue`) when everything else
 *  allows, else null. Never on a scheduled task's or the issue queue's
 *  session, nor while a proposal of the session's waits; null for either =
 *  not known yet, so no offer (a card must not show and then go once the
 *  answer lands). */
export function notesOfferAt(
  o: NotesOfferBase & {
    /** a scheduled task or the issue queue made the session; null = not known yet */
    unattended: boolean | null;
    /** a proposal of this session's waits for Keep / Drop; null = not known yet */
    proposed: boolean | null;
  }
): number | null {
  if (!notesWorthAsking(o) || o.unattended !== false || o.proposed !== false) return null;
  return o.due;
}

// ---- the sessions where the person answered the offer: it comes once per
// session. In this window's localStorage, the newest `KEEP` ids; Forget in
// Settings → Avatars → Suggestions clears them (lib/agent-memory.ts).

export { NOTES_ANSWERED_KEY };
const KEEP = 200;

function answeredIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(NOTES_ANSWERED_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** the person answered the offer in this session */
export function notesAnswered(sessionId: string): boolean {
  return answeredIds().includes(sessionId);
}

/** remember that the person answered it here (any button) */
export function markNotesAnswered(sessionId: string): void {
  const ids = answeredIds().filter((x) => x !== sessionId);
  ids.push(sessionId);
  try {
    localStorage.setItem(NOTES_ANSWERED_KEY, JSON.stringify(ids.slice(-KEEP)));
  } catch {
    /* it may come again in this session after a restart */
  }
}
