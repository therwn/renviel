/** How much of a message the preview looks at: it shows 140 characters,
 *  and the link pattern below is quadratic on a long run of `[`. */
const PREVIEW_SCAN = 4000;

/** One-line plain-text preview of a markdown message (the pinned list).
 *  The table-row pattern takes spaces and tabs only, never `\s`: with
 *  `\s` it ran across line ends and overlapped the class beside it, and a
 *  line of 1600 spaces took 3.3 s (5000: over a minute). */
export function plainPreview(md: string): string {
  return md
    .slice(0, PREVIEW_SCAN)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t|:-]{3,}$/gm, " ")
    .replace(/[`*_#>|~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}
