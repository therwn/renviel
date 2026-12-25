// Unified diffs (`git diff` of one file, from turn_diff / session_diff) as
// numbered rows for DiffView — unified or side by side. Pure, tested.

export interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk" | "note" | "gap";
  /** the line without its +/−/space marker (a hunk: its @@ header) */
  text: string;
  /** line number in the old file (del, ctx) */
  old: number | null;
  /** line number in the new file (add, ctx) */
  new: number | null;
  /** a "gap" (foldUnchanged): `count` unchanged lines folded away, the first
   *  of them at `at` in the parsed lines */
  gap?: Gap;
}

export interface Gap {
  at: number;
  count: number;
}

/** Numbered lines of a unified diff. File headers (`diff --git`, index,
 *  mode, ---/+++ …) are dropped — only between a `diff --git` line and the
 *  first hunk, so a removed "-- comment" line (`--- comment`) stays. */
export function parseDiff(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  let inHunk = false;
  let o = 0;
  let n = 0;
  const lines = text.split("\n");
  // the trailing newline leaves one empty string that isn't a line
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const l of lines) {
    if (l.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      inHunk = true;
      o = Number(h[1]);
      n = Number(h[2]);
      out.push({ kind: "hunk", text: l, old: null, new: null });
      continue;
    }
    if (!inHunk) continue;
    if (l.startsWith("+")) out.push({ kind: "add", text: l.slice(1), old: null, new: n++ });
    else if (l.startsWith("-")) out.push({ kind: "del", text: l.slice(1), old: o++, new: null });
    else if (l.startsWith("\\")) out.push({ kind: "note", text: l.slice(1).trim(), old: null, new: null });
    else out.push({ kind: "ctx", text: l.slice(1), old: o++, new: n++ });
  }
  return out;
}

/** Which hunk (0-based, in diff order) line `index` belongs to; -1 before
 *  the first hunk header. What a hunk button names back to the backend
 *  (git_stage.rs `hunk_patch` counts `@@` lines the same way). */
export function hunkOf(lines: readonly DiffLine[], index: number): number {
  let n = -1;
  for (let i = 0; i <= index && i < lines.length; i++) if (lines[i].kind === "hunk") n++;
  return n;
}

/** The number of every hunk header line, keyed by the line itself (split
 *  rows reuse the line objects, so both views find their header's number). */
export function hunkNumbers(lines: readonly DiffLine[]): Map<DiffLine, number> {
  const out = new Map<DiffLine, number>();
  let n = 0;
  for (const l of lines) if (l.kind === "hunk") out.set(l, n++);
  return out;
}

/** Unchanged lines that stay in view on each side of a change. */
export const FOLD_CONTEXT = 3;
/** A shorter stretch is shown: its fold line would save next to nothing. */
export const FOLD_MIN = 4;

/** The rows of a diff that holds the whole file ("All diffs"): the stretches
 *  far from every change become one "gap" line each, except those `open`ed (the
 *  gaps clicked; a comment that splits an opened one doesn't close its rest).
 *  `keep` = a line that must stay in view though it didn't change (a comment
 *  hangs on it). A diff with git's usual three lines of context comes back as
 *  it was. */
export function foldUnchanged(lines: DiffLine[], open: readonly Gap[] = [], keep?: (l: DiffLine) => boolean): DiffLine[] {
  const shown = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.kind === "add" || l.kind === "del" || (l.kind === "ctx" && keep?.(l))) {
      for (let j = Math.max(0, i - FOLD_CONTEXT); j <= Math.min(lines.length - 1, i + FOLD_CONTEXT); j++) shown[j] = true;
    }
    // a header stays, a note ("No newline at end of file") goes with its line
    else if (l.kind === "hunk") shown[i] = true;
  });
  lines.forEach((l, i) => {
    if (l.kind === "note") shown[i] = i === 0 || shown[i - 1];
  });
  // one hunk from the file's first line on: its @@ header says nothing
  const heads = lines.filter((l) => l.kind === "hunk");
  const whole = heads.length === 1 && lines[0] === heads[0] && /^@@ -[01](?:,\d+)? \+[01](?:,\d+)? @@/.test(heads[0].text);
  const out: DiffLine[] = [];
  for (let i = whole ? 1 : 0; i < lines.length; ) {
    if (shown[i]) {
      out.push(lines[i++]);
      continue;
    }
    let end = i;
    while (end < lines.length && !shown[end]) end++;
    if (end - i < FOLD_MIN || open.some((g) => i >= g.at && end <= g.at + g.count)) out.push(...lines.slice(i, end));
    else out.push({ kind: "gap", text: "", old: null, new: null, gap: { at: i, count: end - i } });
    i = end;
  }
  return out;
}

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
  /** a hunk header, a note or a gap spanning both columns */
  full?: DiffLine;
}

/** Side-by-side rows: context on both sides, a run of removed lines paired
 *  with the added lines that follow it (the longer run leaves blanks). */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      rows.push({ left: dels[i] ?? null, right: adds[i] ?? null });
    }
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === "del") {
      // a removal after additions starts a new change block
      if (adds.length) flush();
      dels.push(l);
    } else if (l.kind === "add") {
      adds.push(l);
    } else {
      flush();
      if (l.kind === "ctx") rows.push({ left: l, right: l });
      else rows.push({ left: null, right: null, full: l });
    }
  }
  flush();
  return rows;
}
