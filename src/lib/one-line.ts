/** Text from a file or a repository, for a native dialog that lists one
 *  item per line: control characters and line / paragraph separators are
 *  shown as ⏎, never acted on (a newline would fake a line of its own), and
 *  the line is cut short. */
export function oneLine(s: string, max = 160): string {
  // eslint-disable-next-line no-control-regex
  const flat = s.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, "⏎");
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
