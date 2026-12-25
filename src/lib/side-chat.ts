import { useSyncExternalStore } from "react";
import { api } from "../api";
import { quoteLines } from "./quotes";

// Side questions (`/btw`, ⌘;): asked of the session's own account without
// adding to the conversation (side_chat.rs). The thread lives here, per
// session, until the window closes; each question carries the earlier
// exchanges back to the account. Renviel stores nothing of it on disk
// (an OpenCode fork stays in that account's own OpenCode session list).

export type SideNoteWhy = "long" | "unknown" | "fork_failed" | "running" | "edited";

export interface SideExchange {
  id: number;
  question: string;
  /** the part of an answer it was asked about (lib/quotes.ts) */
  quote?: string;
  /** null while the account answers */
  answer: string | null;
  /** the answer came from a fork of the session's own CLI context (it saw
   *  the whole conversation), not from the handoff note */
  forked?: boolean;
  /** why the note though the CLI can fork: the conversation is too long to
   *  read again (`long`), no turn said how long it is (`unknown`), the fork
   *  failed and the note answered (`fork_failed`), a turn of a CLI that
   *  can't be forked mid-turn is running (`running`), or an edit or rewind
   *  waits for the next turn (`edited`) */
  note?: SideNoteWhy | null;
  error?: string;
}

interface SideThread {
  open: boolean;
  items: SideExchange[];
  /** the part of an answer the next question is about */
  quote?: string;
}

const threads = new Map<string, SideThread>();
const listeners = new Set<() => void>();
const EMPTY: SideThread = { open: false, items: [] };
let nextId = 1;

function set(sid: string, next: SideThread) {
  threads.set(sid, next);
  for (const l of listeners) l();
}

export const sideThread = (sid: string): SideThread => threads.get(sid) ?? EMPTY;

export function useSideThread(sid: string): SideThread {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => sideThread(sid),
    // (the same thread when rendered to a string: the tests)
    () => sideThread(sid)
  );
}

/** Opens or closes the panel; `quote` = the next question is about that part
 *  of an answer (closing lets it go). */
export function openSide(sid: string, open = true, quote?: string) {
  const cur = sideThread(sid);
  set(sid, { ...cur, open, quote: open ? (quote ?? cur.quote) : undefined });
}

/** the next question is about nothing in particular again */
export const dropSideQuote = (sid: string) => set(sid, { ...sideThread(sid), quote: undefined });

/** a question as the account reads it: what it is about first */
const asked = (x: Pick<SideExchange, "question" | "quote">) => (x.quote ? `${quoteLines(x.quote)}\n\n${x.question}` : x.question);

/** the `/btw <question>` form: the question, or null */
export function btwQuestion(text: string): string | null {
  const m = /^\/btw(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? (m[1] ?? "").trim() : null;
}

/** The account is still answering a side question: one at a time. */
export const sideBusy = (sid: string): boolean => sideThread(sid).items.some((x) => x.answer === null && !x.error);

/** Asks; the answer (or the error) lands on the same exchange. One at a time. */
export async function askSide(sid: string, question: string): Promise<void> {
  const q = question.trim();
  const cur = sideThread(sid);
  if (!q || sideBusy(sid)) return;
  const history = cur.items
    .filter((x): x is SideExchange & { answer: string } => !!x.answer)
    .map((x) => ({ question: asked(x), answer: x.answer }));
  const id = nextId++;
  const item: SideExchange = { id, question: q, answer: null, ...(cur.quote ? { quote: cur.quote } : {}) };
  set(sid, { open: true, items: [...cur.items, item] });
  const land = (patch: Partial<SideExchange>) =>
    set(sid, { ...sideThread(sid), items: sideThread(sid).items.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  try {
    const a = await api.sideChat(sid, asked(item), history);
    land({ answer: a.text, forked: a.forked, note: a.note });
  } catch (e) {
    land({ error: String(e) });
  }
}

/** stops the side run (its exchange ends as "stopped") */
export const stopSide = (sid: string) => void api.stopTurn(`${sid}::side`).catch(() => {});

/** a deleted session's thread goes with it */
export function dropSide(sid: string) {
  if (threads.delete(sid)) for (const l of listeners) l();
}
