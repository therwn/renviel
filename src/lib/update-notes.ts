/** How much of a release's notes the confirm shows — keep equal to NOTES_SHOWN
 *  in src-tauri/scripts/release-feed.mjs (release.sh warns past it). The
 *  dialog is the system's own and doesn't scroll, so a very long text would
 *  push its buttons off a small screen; what fits is cut at a line. */
export const NOTES_SHOWN = 1500;

/** The notes as the dialog shows them: whole, or cut at the last line break
 *  that keeps most of the text, with an ellipsis. */
export function shownNotes(notes: string): string {
  const s = notes.trim();
  if (s.length <= NOTES_SHOWN) return s;
  const cut = s.slice(0, NOTES_SHOWN);
  const nl = cut.lastIndexOf("\n");
  return `${(nl > NOTES_SHOWN * 0.6 ? cut.slice(0, nl) : cut).trimEnd()}…`;
}
