// The order of the session's blocks (components/OverviewPanel.tsx): the
// person drags a block to another place and that order is kept per viewer.

export const ORDER_KEY = "renviel-overview-order";

/** The blocks in the saved order: known ids where the saved list puts them,
 *  ids the list doesn't name (a block added later) after them in their own
 *  order, ids the list names that no longer exist dropped. */
export function orderedIds(defaults: readonly string[], saved: readonly unknown[] | null): string[] {
  const known = new Set(defaults);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of saved ?? []) {
    if (typeof id !== "string" || !known.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  for (const id of defaults) if (!seen.has(id)) out.push(id);
  return out;
}

/** `id` moved to just before `before` (null = to the end). */
export function moveBlock(order: readonly string[], id: string, before: string | null): string[] {
  if (id === before || !order.includes(id)) return [...order];
  const rest = order.filter((x) => x !== id);
  const at = before == null ? -1 : rest.indexOf(before);
  if (at < 0) return [...rest, id];
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** `id` one place up (-1) or down (+1) among the blocks shown. */
export function stepBlock(order: readonly string[], shown: readonly string[], id: string, dir: -1 | 1): string[] {
  const i = shown.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= shown.length) return [...order];
  // down: before the block after the next one (or the end); up: before the previous one
  const before = dir < 0 ? shown[j] : (shown[j + 1] ?? null);
  return moveBlock(order, id, before);
}

/** Whether dropping `id` before `before` would leave it where it is. */
export function staysPut(shown: readonly string[], id: string, before: string | null): boolean {
  const i = shown.indexOf(id);
  return before === id || (before == null ? i === shown.length - 1 : shown.indexOf(before) === i + 1);
}

export function readOrder(defaults: readonly string[]): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "null");
    return orderedIds(defaults, Array.isArray(v) ? v : null);
  } catch {
    return [...defaults];
  }
}

export function saveOrder(order: readonly string[]): void {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  } catch {
    // storage can be unavailable: the order is only a convenience
  }
}
