/** Which moves of a transcript are the reader's (Chat.tsx): it follows new
 *  content until they leave the end, and keeps a message brought into view
 *  where it is until they move. */

/** Whether the position went up because the reader moved it. A transcript
 *  that gets shorter (a retry cuts its last turn, an approval card goes, a
 *  row off screen is measured) makes the browser pull the position up on its
 *  own, and by the time the scroll event comes it may have grown again: such a
 *  move comes with another height than the one last seen. A wheel, a finger
 *  and the keys let go on their own (`releaseFollow`); what is left is the
 *  scrollbar or a drag (`held`, the pointer is down in the transcript) and a
 *  move by assistive tech, which leaves the height alone. */
export function readerMovedUp(o: {
  top: number;
  lastTop: number;
  height: number;
  lastHeight: number;
  held: boolean;
}): boolean {
  return o.top < o.lastTop - 1 && (o.held || o.height === o.lastHeight);
}

/** how long the transcript is still before a message brought into view is put
 *  at the centre for good (longer than the gap between two scroll events) */
export const SETTLE_MS = 200;

/** How to put a message brought into view back at the centre after content
 *  around it changed its height: not at all when it is there, at once when it
 *  was pushed a little, smoothly when the first scroll to it is still far. */
export function recentre(offCentre: number, clientHeight: number): "none" | "auto" | "smooth" {
  const off = Math.abs(offCentre);
  return off <= 1 ? "none" : off > clientHeight ? "smooth" : "auto";
}
