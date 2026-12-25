// Markdown text that looks like a tag — `List<String>`, `Vec<u8>::new()`,
// `Promise<void>` — was passed through by marked as an inline tag and then
// removed by the sanitizer, so the person saw `List` / `Vec::new()`. This
// runs BEFORE rendering (lib/markdown.ts is left as it is): outside code
// (fenced blocks and `inline spans`) a `<` is escaped when it is glued to a
// word (a generic type — real tags follow a space or start a line), and in
// the person's own messages every `<` is (they type text, not HTML).

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Escape `<` in the text runs of one line, leaving `inline code` alone. */
function escapeLine(line: string, all: boolean): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      // a code span: the same number of backticks closes it
      let n = 0;
      while (line[i + n] === "`") n++;
      const tick = "`".repeat(n);
      const end = line.indexOf(tick, i + n);
      if (end >= 0) {
        out += line.slice(i, end + n);
        i = end + n;
        continue;
      }
      out += tick;
      i += n;
      continue;
    }
    const c = line[i];
    // (a closing tag right after a word — `Ctrl</kbd>` — is a tag)
    if (c === "<" && (all || (i > 0 && line[i + 1] !== "/" && /[\p{L}\p{N}_]/u.test(line[i - 1])))) out += "&lt;";
    else out += c;
    i++;
  }
  return out;
}

/** `text` with its tag-looking `<` escaped (see above). `all` = the
 *  person's own message: every `<` outside code. Indented (4-space) code
 *  lines are left alone too. */
export function keepAngleText(text: string, all = false): string {
  if (!text.includes("<")) return text;
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const m = FENCE.exec(line);
      if (m) {
        if (fence === null) fence = m[1][0];
        else if (m[1][0] === fence) fence = null;
        return line;
      }
      if (fence !== null || /^( {4}|\t)/.test(line)) return line;
      return escapeLine(line, all);
    })
    .join("\n");
}
