// The avatar's balloon (owner, 2026-12-24, approved draft): a session that is
// not on screen asks for an approval or an answer, and the avatar says so
// beside its face at the bottom of the rail, where a toast used to. The rules
// are here, pure; `hooks/useLioNotice.ts` runs them and `LioBalloon.tsx`
// draws. It opens the session and nothing else: an answer is given on the
// session's own card.
//  - one balloon at a time: a newer request takes it over, the older ones
//    wait behind it, folded, and come up as the count once it is answered;
//  - unanswered it folds into the face after a while (`BALLOON_MS` of the
//    window in front and nobody pointing at it), or on "Later": the face then
//    carries a neutral count until its list is opened;
//  - a request goes by itself once its session no longer waits on a card or
//    comes on screen;
//  - on the start view the avatar's greeting says the same thing
//    (BriefPill.tsx), so the balloon doesn't open over it.
import type { StreamEvent } from "../api";
import type { ApprovalMap } from "./attention";
import { parseQuestions } from "./questions";
import { showInvisible } from "./untrusted";

export interface LioNotice {
  sessionId: string;
  /** the card it is about: the session may hold more than one */
  cardId: string;
  kind: "approval" | "question";
  /** what it asks about, one line, or null */
  detail: string | null;
}

export interface LioAsk {
  notice: LioNotice;
  /** what it said before for this session, the newest first: said again if the newer card is answered first */
  earlier: readonly LioNotice[];
  /** put away: the face's count says it */
  folded: boolean;
  /** the session was seen waiting since (its state arrives after the request) */
  seen: boolean;
}

/** what the sessions ask, at most one per session, the newest first */
export type LioState = readonly LioAsk[];

export const QUIET: LioState = [];

/** how long an unread balloon stays open */
export const BALLOON_MS = 12_000;
/** a request that never shows as waiting (answered at once) is dropped after this */
export const UNSEEN_MS = 5_000;
const DETAIL_MAX = 160;

export type LioEvent =
  | { type: "asked"; notice: LioNotice }
  /** how things stand: the cards that wait, the sessions on screen;
   *  `greeted`: the start view's greeting says what waits */
  | { type: "look"; waiting: ApprovalMap; onScreen: readonly string[]; greeted: boolean }
  | { type: "fold" }
  /** never seen waiting: answered before anyone could look */
  | { type: "unseen" }
  /** one session's (opened), or all (the avatar's list was opened) */
  | { type: "drop"; sessionId?: string };

export function lioStep(s: LioState, e: LioEvent): LioState {
  switch (e.type) {
    case "asked": {
      const had = s.find((a) => a.notice.sessionId === e.notice.sessionId);
      // told again (a resync): it stays as it is, also put away
      if (had?.notice.cardId === e.notice.cardId) return s;
      const rest = s.filter((a) => a !== had).map((a) => (a.folded ? a : { ...a, folded: true }));
      // the same session's next card changes the words, not the balloon
      return [{ notice: e.notice, earlier: had ? [had.notice, ...had.earlier] : [], folded: false, seen: !!had?.seen }, ...rest];
    }
    case "look": {
      const next = s.flatMap((a) => {
        const { sessionId, cardId } = a.notice;
        const cards = e.waiting.get(sessionId);
        if (e.onScreen.includes(sessionId) || (a.seen && !cards?.size)) return [];
        const seen = a.seen || !!cards?.has(cardId);
        const folded = a.folded || (seen && e.greeted);
        // its own card was answered elsewhere, another still waits
        const other = a.seen && cards && !cards.has(cardId) ? [...cards][cards.size - 1] : null;
        if (!other && seen === a.seen && folded === a.folded) return [a];
        const notice = other ? (a.earlier.find((n) => cards?.has(n.cardId)) ?? { sessionId, cardId: other[0], kind: other[1], detail: null }) : a.notice;
        return [{ notice, earlier: a.earlier.filter((n) => n !== notice), seen, folded }];
      });
      return next.length === s.length && next.every((a, i) => a === s[i]) ? s : next;
    }
    case "fold":
      return s.some((a) => !a.folded) ? s.map((a) => (a.folded ? a : { ...a, folded: true })) : s;
    case "unseen":
      return s.some((a) => !a.seen) ? s.filter((a) => a.seen) : s;
    case "drop":
      if (e.sessionId === undefined) return s.length ? QUIET : s;
      return s.some((a) => a.notice.sessionId === e.sessionId) ? s.filter((a) => a.notice.sessionId !== e.sessionId) : s;
  }
}

/** what the face says now: its balloon if one is open, else what it counts */
export const lioNow = (s: LioState): LioAsk | null => s.find((a) => a.seen && !a.folded) ?? s.find((a) => a.seen) ?? null;

/** a request's line under the title: the command or tool it asks about, or its
 *  first question, on one line, with characters that can't be seen written out */
export function noticeOf(sessionId: string, e: Extract<StreamEvent, { type: "approval" }>): LioNotice {
  const question = e.kind === "question";
  const raw = question ? (parseQuestions(e.body)[0]?.question ?? "") : e.title;
  const line = showInvisible(raw.replace(/\s+/g, " ").trim());
  return { sessionId, cardId: e.id, kind: question ? "question" : "approval", detail: line ? (line.length > DETAIL_MAX ? `${line.slice(0, DETAIL_MAX)}…` : line) : null };
}

/** The balloon can open: the face is on screen and nothing modal lies over it.
 *  Else the request is a toast, as it is without the avatar. */
export function faceOnScreen(doc: Document = document): boolean {
  const r = doc.querySelector('[data-testid="rail-my-avatar"]')?.getBoundingClientRect();
  return !!r && r.width > 0 && r.bottom > 0 && r.bottom <= window.innerHeight + 1;
}
