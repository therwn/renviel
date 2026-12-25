// The "All diffs" page's rules without its DOM (components/AllDiffs.tsx).
// Pure, tested.

import type { DiffLine } from "./diff";

/** A file with more changed lines than this shows its diff only when asked. */
export const LARGE_DIFF = 1500;
/** How many files' diffs are read at a time. */
export const READ_AT_ONCE = 4;
/** One diff row's height, for the room a file not drawn yet keeps. */
const ROW_H = 19;

/** The room a file's diff will about take, until it is drawn (a large one is
 *  a line that asks). */
export const guessHeight = (changed: number): number => (changed > LARGE_DIFF ? 2 : changed + 8) * ROW_H;

/** The file whose diff is read next: of those not read as they are now (`have`
 *  = the version read or being read), the one nearest to `here`, the ones after
 *  it first. */
export function nextRead<F extends { id: string; key: string }>(files: readonly F[], have: ReadonlyMap<string, string>, here: string | null): F | null {
  const at = Math.max(0, files.findIndex((f) => f.id === here));
  let best: F | null = null;
  let far = Infinity;
  files.forEach((f, i) => {
    const d = i >= at ? i - at : at - i + 0.5;
    if (d < far && have.get(f.id) !== f.key) [best, far] = [f, d];
  });
  return best;
}

/** `next`, with each file that is the same as in `was` as that very object, and
 *  `was` itself when nothing is new: a card draws again only for its own file. */
export function sameFiles<F extends { id: string }>(was: readonly F[], next: readonly F[]): readonly F[] {
  const old = new Map(was.map((f) => [f.id, f]));
  const same = (a: F, b: F) => (Object.keys(b) as (keyof F)[]).every((k) => typeof b[k] === "function" || a[k] === b[k]);
  const out = next.map((f) => {
    const o = old.get(f.id);
    return o && same(o, f) ? o : f;
  });
  return out.length === was.length && out.every((f, i) => f === was[i]) ? was : out;
}

/** Something to show: a binary file's or a mode change's diff has no lines. */
export const hasLines = (lines: readonly DiffLine[]): boolean => lines.some((l) => l.kind === "add" || l.kind === "del");

/** The file J (+1) or K (−1) goes to from the current one; stays at the ends. */
export function stepFile(ids: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (!ids.length) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return ids[step === 1 ? 0 : ids.length - 1];
  return ids[Math.min(ids.length - 1, Math.max(0, at + step))];
}

/** Which way a key goes: J down, K up; null for everything else, with a
 *  modifier held, and while it is typed into a field or meant for a menu or a
 *  dialog (`inDialog`: the files are in one themselves). */
export function stepKey(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "defaultPrevented" | "target">, inDialog = false): 1 | -1 | null {
  const held = [e.metaKey, e.ctrlKey, e.altKey].some(Boolean);
  if (e.defaultPrevented || held) return null;
  const k = e.key.toLowerCase();
  const step = k === "j" ? 1 : k === "k" ? -1 : null;
  return step && !takesKeys(e.target as Element | null, inDialog) ? step : null;
}

const OWN_KEYS = 'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable=""], [contenteditable="true"], [data-terminal], [role="menu"], [role="listbox"], [role="alertdialog"]';
/** The element handles its own keys (a field, the terminal, a menu, a dialog). */
export function takesKeys(el: Element | null, inDialog = false): boolean {
  return !!el?.closest?.(inDialog ? OWN_KEYS : `${OWN_KEYS}, [role="dialog"]`);
}

/** The file at the top of the view: the last one that starts at or above it
 *  (`tops` in page order, relative to the view's top). */
export function fileAtTop(tops: readonly { id: string; top: number }[], slack = 48): string | null {
  let at: string | null = tops[0]?.id ?? null;
  for (const f of tops) {
    if (f.top > slack) break;
    at = f.id;
  }
  return at;
}
