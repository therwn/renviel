// "While you were away": what happened
// in a session since the person last had it on screen, read from its own
// transcript. No model call, nothing sent: one line above the composer
// (components/RecapCard.tsx), shown when the person comes back to a session
// whose turn ended unseen (hooks/useAttention.ts keeps when it was last seen).
// Pure, so the counting is tested without a DOM.
import type { ChatMsg, Session } from "../api";
import { checkState } from "./check";
import { sessionFiles } from "./session-history";
import type { I18nKey } from "../i18n";

type T = (k: I18nKey, v?: Record<string, string | number>) => string;

export interface Recap {
  /** turns that finished since (each turn's summary row, second opinions left out) */
  turns: number;
  /** files the agent changed in those turns (folded like the Changes panel) */
  files: number;
  /** project checks that failed, ran out of time or couldn't start after them */
  checksFailed: number;
  /** a turn stopped at a usage limit */
  limit: boolean;
  /** turns that failed with an error */
  errors: number;
  /** approval and question cards still waiting */
  pending: number;
  /** how many of those are questions */
  questions: number;
  /** the first row written after `since` (Show jumps there), null = none */
  firstIdx: number | null;
}

/** a row of the transcript written after `since` (ms; rows keep seconds) */
const after = (m: Pick<ChatMsg, "ts">, since: number) => m.ts * 1000 > since;

/** What happened in `s` after `since` (ms since the epoch). `pending` = the
 *  cards the attention layer knows are waiting, `questions` of them questions. null when nothing worth a line
 *  happened (the line is then not shown). */
export function recap(s: Pick<Session, "messages" | "workdir">, since: number, pending = 0, questions = 0): Recap | null {
  const waiting = Math.max(0, pending | 0);
  const r: Recap = { turns: 0, files: 0, checksFailed: 0, limit: false, errors: 0, pending: waiting, questions: Math.min(waiting, Math.max(0, questions | 0)), firstIdx: null };
  const recent: ChatMsg[] = [];
  s.messages.forEach((m, i) => {
    if (!after(m, since)) return;
    if (r.firstIdx === null) r.firstIdx = i;
    recent.push(m);
    // a second opinion is another account's review beside the session, not a turn of it
    if (m.role === "agent" && m.kind === "second") return;
    if (m.role === "system" && m.kind === "usagelimit") r.limit = true;
    if (m.role === "system" && m.kind === "error") r.errors++;
    if (m.turn) {
      if (!m.turn.stopped) r.turns++;
      if (m.turn.check) {
        const st = checkState(m.turn.check);
        if (st === "failed" || st === "timeout" || st === "error") r.checksFailed++;
      }
    }
  });
  r.files = sessionFiles({ ...s, messages: recent.filter((m) => !(m.role === "agent" && m.kind === "second")) } as Session).length;
  const any = r.turns || r.files || r.checksFailed || r.limit || r.errors || r.pending;
  return any ? r : null;
}

/** The recap would only repeat the card the chat already ends with (the usage
 *  limit's or the error's): nothing else happened since. */
export function saidByLastCard(r: Recap, messages: readonly ChatMsg[]): boolean {
  const last = messages.filter((m) => !(m.role === "agent" && m.kind === "second")).at(-1);
  if (last?.role !== "system" || (last.kind !== "usagelimit" && last.kind !== "error")) return false;
  const only = r.errors + (r.limit ? 1 : 0) === 1;
  // the turn that ended there carries its own summary
  return only && !r.files && !r.checksFailed && !r.pending && r.turns <= (last.turn ? 1 : 0);
}

/** The line itself: "2 turns finished · 5 files changed · check failed · 1 approval waiting". */
export function recapLine(r: Recap, t: T): string {
  const parts: string[] = [];
  const n = (count: number, one: I18nKey, many: I18nKey) => (count === 1 ? t(one) : t(many, { n: count }));
  if (r.turns) parts.push(n(r.turns, "recap.turns.one", "recap.turns.many"));
  if (r.files) parts.push(n(r.files, "recap.files.one", "recap.files.many"));
  if (r.checksFailed) parts.push(n(r.checksFailed, "recap.check.one", "recap.check.many"));
  if (r.limit) parts.push(t("recap.limit"));
  if (r.errors) parts.push(n(r.errors, "recap.errors.one", "recap.errors.many"));
  const approvals = r.pending - r.questions;
  if (approvals) parts.push(n(approvals, "recap.pending.one", "recap.pending.many"));
  if (r.questions) parts.push(n(r.questions, "recap.questions.one", "recap.questions.many"));
  return parts.join(" · ");
}
