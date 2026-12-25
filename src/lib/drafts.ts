import { cleanQuotes, type Quote } from "./quotes";

// Per-session composer drafts — survive session switches, the editor view
// (Chat unmounts there) and restarts. Per viewer, in localStorage.

// A session window has drafts of its own: its JS context sets a scope once,
// before the chat mounts (lib/session-window.ts SESSION_WINDOW_DRAFT_SCOPE);
// the main window's is "" — its keys are what they always were.
let scope = "";
export function setDraftScope(s: string) {
  scope = s;
}
/** Every scope a window can set: the main window's and a session window's
 *  (lib/session-window.ts SESSION_WINDOW_DRAFT_SCOPE, a test keeps them in
 *  step). A deleted session's drafts go from all of them, whichever window
 *  deletes it. */
export const DRAFT_SCOPES = ["", "-w"] as const;
const keyIn = (sc: string, id: string) => `renviel-draft${sc}:${id}`;
const DRAFT_KEY = (id: string) => keyIn(scope, id);

export interface Draft {
  text: string;
  attachments: string[];
  /** the answers' parts waiting above the box (lib/quotes.ts); left out when none */
  quotes?: Quote[];
}

/** a draft's fields as stored, checked: a stored null, a string or an old
 *  shape threw in the chat's first render */
function readDraft(v: unknown): Draft {
  const d = (v && typeof v === "object" ? v : {}) as { text?: unknown; attachments?: unknown; quotes?: unknown };
  const quotes = cleanQuotes(d.quotes);
  return {
    text: typeof d.text === "string" ? d.text : "",
    attachments: Array.isArray(d.attachments) ? d.attachments.filter((a): a is string => typeof a === "string") : [],
    ...(quotes.length ? { quotes } : {}),
  };
}

export function loadDraft(id: string): Draft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY(id));
    if (raw) return readDraft(JSON.parse(raw));
  } catch {
    /* storage unavailable */
  }
  return { text: "", attachments: [] };
}

/** Sessions deleted in this window: a chat unmounting right after the
 *  delete saves its composer once more, which would bring the draft back. */
const gone = new Set<string>();

/** Forget a deleted session's draft (it can hold pasted secrets and
 *  attachment paths) — and refuse to save it again. */
export function removeDraft(id: string) {
  gone.add(id);
  try {
    for (const sc of DRAFT_SCOPES) localStorage.removeItem(keyIn(sc, id));
  } catch {
    /* storage unavailable */
  }
}

/** Drop the saved drafts of sessions that no longer exist, every window's
 *  (deleted before `removeDraft` did it, or a session window's chat saved its
 *  composer once more while it closed). */
export function pruneDrafts(existing: Iterable<string>) {
  const keep = new Set(existing);
  const prefixes = DRAFT_SCOPES.map((sc) => keyIn(sc, ""));
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const p = k ? prefixes.find((x) => k.startsWith(x)) : undefined;
      if (k && p && !keep.has(k.slice(p.length))) stale.push(k);
    }
    for (const k of stale) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}

export function saveDraft(id: string, text: string, attachments: string[], quotes: readonly Quote[] = []) {
  if (gone.has(id)) return;
  try {
    if (!text && !attachments.length && !quotes.length) localStorage.removeItem(DRAFT_KEY(id));
    else localStorage.setItem(DRAFT_KEY(id), JSON.stringify({ text, attachments, ...(quotes.length ? { quotes } : {}) }));
  } catch {
    /* storage unavailable */
  }
}

/** "Open in a window" (the chat on the left, the sidebar's menu, or a pane's
 *  "Open in its own window") MOVES the session's unsent draft: a session
 *  window reads its own scope, so the main window's draft is copied into it
 *  before the window opens (`carryDraftToWindow`), then dropped from the main
 *  window once the window is open (`dropCarriedDraft`): a main copy left
 *  behind came back after the window sent the text, ready for a second Enter
 *  (the split view showed it). Called only when the window isn't open
 *  already (an open window's composer holds its own). */
const MOVE_EVENT = "renviel:draft-move";

/** What the move announces to the main window's composer of that session. */
export interface DraftMove {
  sessionId: string;
  /** "flush": save what the debounced save still holds, now (the last 300ms
   *  of typing); "moved": the window took this draft, the composer lets go
   *  of it (only while it still holds exactly this) */
  phase: "flush" | "moved";
  text: string;
  attachments: string[];
  quotes?: Quote[];
}

function announceMove(d: DraftMove) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<DraftMove>(MOVE_EVENT, { detail: d }));
}

/** The chat's side of the move. */
export function onDraftMove(cb: (d: DraftMove) => void): () => void {
  const h = (e: Event) => cb((e as CustomEvent<DraftMove>).detail);
  window.addEventListener(MOVE_EVENT, h);
  return () => window.removeEventListener(MOVE_EVENT, h);
}

const parseDraft = (raw: string | null): Draft | null => (raw ? readDraft(JSON.parse(raw)) : null);

/** The session window's own draft each carry wrote over, until the window
 *  opened (`dropCarriedDraft`) or didn't (`undoCarriedDraft` puts it back). */
const before = new Map<string, string | null>();

/** Copies the main window's draft into the session window's scope (an empty
 *  draft leaves the window's older one alone) and returns what it carried,
 *  for `dropCarriedDraft` once the window is open, or `undoCarriedDraft` when
 *  it didn't open; null when nothing went. */
export function carryDraftToWindow(id: string): string | null {
  if (gone.has(id)) return null;
  // the composer on screen saves its latest text first
  announceMove({ sessionId: id, phase: "flush", text: "", attachments: [] });
  try {
    const d = parseDraft(localStorage.getItem(keyIn("", id)));
    if (!d || (!d.text && !d.attachments.length && !d.quotes)) return null;
    const carried = JSON.stringify(d);
    const key = keyIn(DRAFT_SCOPES[1], id);
    if (!before.has(id)) before.set(id, localStorage.getItem(key));
    localStorage.setItem(key, carried);
    return carried;
  } catch {
    /* storage unavailable, or a draft of an old shape */
    return null;
  }
}

/** The window opened with the carried draft: the main window lets go of it,
 *  its saved copy and the composer on screen, unless either changed since
 *  (text typed while the window opened stays where it was typed). */
export function dropCarriedDraft(id: string, carried: string) {
  before.delete(id);
  try {
    const d = parseDraft(carried);
    if (!d) return;
    announceMove({ sessionId: id, phase: "moved", ...d });
    const main = parseDraft(localStorage.getItem(keyIn("", id)));
    if (main && JSON.stringify(main) === carried) localStorage.removeItem(keyIn("", id));
  } catch {
    /* storage unavailable, or a draft of an old shape */
  }
}

/** The window didn't open: its own older draft comes back (nothing moved,
 *  so the main window's copy stays as it was), unless the window's draft
 *  changed since the carry. */
export function undoCarriedDraft(id: string, carried: string) {
  const was = before.get(id);
  before.delete(id);
  if (was === undefined) return;
  try {
    const key = keyIn(DRAFT_SCOPES[1], id);
    if (localStorage.getItem(key) !== carried) return;
    if (was === null) localStorage.removeItem(key);
    else localStorage.setItem(key, was);
  } catch {
    /* storage unavailable */
  }
}

/** Adds `text` to the end of a session's saved draft (the editor's "Ask
 *  the agent" — the chat loads it when it opens). */
export function appendDraft(id: string, text: string) {
  const d = loadDraft(id);
  const sep = d.text && !/\s$/.test(d.text) ? " " : "";
  saveDraft(id, d.text + sep + text, d.attachments, d.quotes);
}

/** `text` under the draft `cur`, a blank line between them (the review bar's
 *  rule, for text that is several lines long). `once`: `cur` as it is when it
 *  says that already. */
export function joinDraft(cur: string, text: string, once = false): string {
  if (once && cur.includes(text)) return cur;
  return (cur.trim() ? `${cur.trimEnd()}\n\n` : "") + text;
}

const APPEND_EVENT = "renviel:draft-append";

/** What `addToDraft` announces to a composer that is on screen. */
export interface DraftAppend {
  sessionId: string;
  text: string;
  /** files to attach as well (a window snapshot) */
  attachments?: string[];
  /** only next to this attachment: the files go in while it is still in the
   *  message, else nowhere (a window's text that comes after its picture,
   *  which may have been sent or removed meanwhile) */
  beside?: string;
  /** not when the message already says it (a second click) */
  once?: boolean;
  /** the composer that took it sets this */
  handled: boolean;
}

/** Puts `text` into a session's composer, to be reviewed and sent by the
 *  person (nothing goes to an agent by itself): straight into the open
 *  composer when that session's chat is on screen — it listens through
 *  `onDraftAppend` — else into the saved draft, which the chat loads when it
 *  opens (the editor view has no chat, a background session none either).
 *  Says which one it was. */
export function addToDraft(id: string, text: string, attachments: string[] = [], beside?: string, once = false): "live" | "saved" {
  const detail: DraftAppend = { sessionId: id, text, attachments, beside, once, handled: false };
  // dispatchEvent runs the listeners before it returns
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<DraftAppend>(APPEND_EVENT, { detail }));
  if (detail.handled) return "live";
  const d = loadDraft(id);
  if (beside && !d.attachments.includes(beside)) return "saved";
  saveDraft(id, text ? joinDraft(d.text, text, once) : d.text, [...new Set([...d.attachments, ...attachments])], d.quotes);
  return "saved";
}

/** The chat's side of `addToDraft`: the callback sets `handled` when it takes
 *  the text. */
export function onDraftAppend(cb: (d: DraftAppend) => void): () => void {
  const h = (e: Event) => cb((e as CustomEvent<DraftAppend>).detail);
  window.addEventListener(APPEND_EVENT, h);
  return () => window.removeEventListener(APPEND_EVENT, h);
}
