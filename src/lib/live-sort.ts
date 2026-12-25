// Live reordering (2026-10-26: items make room during the drag, where a
// blue line only marked the spot until release): every list the person drags
// to reorder — the session's blocks, the dock's tabs — moves its other items
// out of the way as the dragged one passes them, and the release only keeps
// the order.
// The pure part: where the dragged item belongs for a pointer position.

/** The order with `id` placed where its centre falls among the others.
 *  `mids` are the items' centres as the drag STARTED (in the start order):
 *  measuring them again after each swap made two items of different heights
 *  swap back and forth around one pointer position. */
export function liveOrder(start: readonly string[], id: string, center: number, mids: Readonly<Record<string, number>>): string[] {
  if (!start.includes(id)) return [...start];
  const others = start.filter((x) => x !== id);
  const at = others.filter((x) => (mids[x] ?? Infinity) < center).length;
  return [...others.slice(0, at), id, ...others.slice(at)];
}

export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** How far the pointer has to travel before a press becomes a drag. */
export const DRAG_SLOP = 4;

/** `full` with the items of `subset` put in `subset`'s order, each in one of
 *  the places those items held (the rest stay where they are): a reordered
 *  list of the items shown, merged back into the whole order. */
export function placeSubset<T extends string>(full: readonly T[], subset: readonly T[]): T[] {
  const set = new Set(subset);
  const queue = subset.filter((x) => full.includes(x));
  let i = 0;
  return full.map((x) => (set.has(x) ? queue[i++] ?? x : x));
}

/** Whether `a` and `b` hold the same items, whatever their order. */
export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

/** How far each item has to slide from its old place (FLIP), as
 *  `[id, old − new]`. Only a REORDER of the same items slides (a drag, Alt+↑/↓):
 *  when an item came or went (a panel opened or closed in a dock, a block
 *  appeared) the others jump to their new places at once (owner, 2026-11-15:
 *  panels appear and go with no motion). `held` = the item under the pointer;
 *  a jump over 2000px isn't animated either. */
export function flipShifts(
  prevIds: readonly string[],
  prev: ReadonlyMap<string, number>,
  ids: readonly string[],
  now: ReadonlyMap<string, number>,
  held: string | null
): Array<[string, number]> {
  if (!sameSet(prevIds, ids)) return [];
  const out: Array<[string, number]> = [];
  for (const [id, pos] of now) {
    const was = prev.get(id);
    if (id === held || was == null || was === pos || Math.abs(was - pos) > 2000) continue;
    out.push([id, was - pos]);
  }
  return out;
}
