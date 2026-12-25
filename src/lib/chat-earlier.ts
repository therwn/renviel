/** Older messages in a long transcript (Chat.tsx): it draws the last
 *  `MSG_PAGE`, and scrolling up near the top adds the next page on its own. */

export const MSG_PAGE = 80;
/** px from the top (or a screen, when taller) where scrolling up loads the
 *  next page of older messages */
export const EARLIER_EDGE = 600;
/** how long a reader's move up (wheel, finger, key) counts for that */
export const EARLIER_READER_MS = 1000;
/** ms without a scroll event before an older page lands */
export const EARLIER_IDLE = 120;

/** Whether the next older page should load now: some are still hidden, none
 *  is on its way (`pending`), the reader themself moved up within
 *  `EARLIER_READER_MS` (`readerUpAt`, 0 = a scroll by code since), and the
 *  view is within `EARLIER_EDGE` (or a screen) of the top. */
export function earlierDue(o: {
  hidden: number;
  pending: boolean;
  readerUpAt: number;
  now: number;
  scrollTop: number;
  clientHeight: number;
}): boolean {
  return (
    o.hidden > 0 &&
    !o.pending &&
    o.readerUpAt > 0 &&
    o.now - o.readerUpAt < EARLIER_READER_MS &&
    o.scrollTop < Math.max(EARLIER_EDGE, o.clientHeight)
  );
}
