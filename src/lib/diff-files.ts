import { parseDiff } from "./diff";

// A diff of many files (`gh pr diff`) as one diff per file, for the list that
// folds them (components/DiffList.tsx). Pure, tested.

export interface FileDiff {
  /** the path; where two files share one, unique all the same */
  id: string;
  path: string;
  /** the path before a rename */
  was?: string;
  /** A, D, R or M */
  status: string;
  added: number;
  removed: number;
  text: string;
}

const ESC: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** git's quoted path (`"a/\303\266.txt"`: bytes in octal) as the path. */
function unquote(s: string): string {
  if (!/^".*"$/.test(s)) return s;
  const bytes: number[] = [];
  const enc = new TextEncoder();
  for (const m of s.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/gu)) {
    if (m[1]) bytes.push(parseInt(m[1], 8) & 255);
    else if (m[2]) bytes.push(...(m[2] in ESC ? [ESC[m[2]]] : enc.encode(m[2])));
    else bytes.push(...enc.encode(m[0]));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The path a header line names, without git's `a/` or `b/`; null = /dev/null. */
function pathOf(raw: string): string | null {
  const p = unquote(raw.replace(/\t.*$/, "").trim());
  return p === "/dev/null" ? null : p.replace(/^[ab]\//, "");
}

/** Both paths of `diff --git a/x b/x`, for a file whose other headers name
 *  none (binary, a mode change): they are the same there, so the line is cut
 *  in its middle. */
function headPath(rest: string): string {
  const q = rest.match(/^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*")$/);
  if (q) return pathOf(q[2]) ?? "";
  return rest.slice((rest.length + 1) / 2 + 2);
}

export function splitDiff(text: string): FileDiff[] {
  // (inside a hunk every line starts with a space, +, − or a backslash)
  const parts = text.split(/^(?=diff --git )/m).filter((p) => p.startsWith("diff --git "));
  const ids = new Map<string, number>();
  return parts.map((part) => {
    const hunk = part.search(/^@@ /m);
    const head = (hunk < 0 ? part : part.slice(0, hunk)).split("\n");
    const after = (start: string) => head.find((l) => l.startsWith(start))?.slice(start.length);
    const [from, to] = [after("--- "), after("+++ ")].map((l) => (l === undefined ? undefined : pathOf(l)));
    const [was, now] = [after("rename from ") ?? after("copy from "), after("rename to ") ?? after("copy to ")].map((l) => (l === undefined ? undefined : unquote(l)));
    const path = now ?? to ?? from ?? headPath(head[0].slice("diff --git ".length));
    const status = after("new file mode") !== undefined ? "A" : after("deleted file mode") !== undefined ? "D" : after("rename from ") !== undefined ? "R" : after("copy from ") !== undefined ? "A" : "M";
    let [added, removed] = [0, 0];
    for (const l of parseDiff(part)) {
      if (l.kind === "add") added++;
      else if (l.kind === "del") removed++;
    }
    const n = ids.get(path) ?? 0;
    ids.set(path, n + 1);
    return { id: n ? `${path}\0${n}` : path, path, ...(status === "R" && was ? { was } : {}), status, added, removed, text: part };
  });
}
