// The open sessions as tabs in the window's top bar (owner, 2026-11-30,
// approved draft): a session put on
// screen gets a tab next to the one in front, × closes it, a drag moves it.
// Kept per viewer and restored on the next start. Pure, so the rules are
// tested without a DOM; App.tsx holds the state and draws the strip.

export const TABS_KEY = "renviel-tabs";

export function loadTabs(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function saveTabs(tabs: readonly string[]): void {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
  } catch {
    /* the tabs last this run */
  }
}

/** `id` on screen: its tab stays where it is, or a new one opens right after
 *  `after` (the tab that was in front), else at the end */
export function openTab(tabs: readonly string[], id: string, after: string | null): string[] {
  if (tabs.includes(id)) return [...tabs];
  const i = after ? tabs.indexOf(after) : -1;
  return i < 0 ? [...tabs, id] : [...tabs.slice(0, i + 1), id, ...tabs.slice(i + 1)];
}

/** × on `id`: the tabs without it, and what comes to the front if it was in
 *  front — the tab to its right, else the one to its left, else none */
export function closeTab(tabs: readonly string[], id: string, front: string | null): { tabs: string[]; front: string | null } {
  const i = tabs.indexOf(id);
  if (i < 0) return { tabs: [...tabs], front };
  const rest = tabs.filter((x) => x !== id);
  if (front !== id) return { tabs: rest, front };
  return { tabs: rest, front: rest[i] ?? rest[i - 1] ?? null };
}

/** a tab dragged from `from` to `to` */
export function moveTab(tabs: readonly string[], from: number, to: number): string[] {
  const out = [...tabs];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

/** tabs whose session is gone (deleted) go; the order of the rest stays */
export function keepLiving(tabs: readonly string[], living: ReadonlySet<string>): string[] {
  const out = tabs.filter((x) => living.has(x));
  return out.length === tabs.length ? (tabs as string[]) : out;
}

/** ⌃Tab / ⌃⇧Tab: the next (or previous) tab, round the ends */
export function stepTab(tabs: readonly string[], front: string | null, dir: 1 | -1): string | null {
  if (!tabs.length) return null;
  const i = front ? tabs.indexOf(front) : -1;
  return tabs[(i + dir + tabs.length) % tabs.length] ?? null;
}

/** Where the dragged tab lands: past the middle of a neighbour it takes that
 *  neighbour's place. `lefts`/`widths` are the tabs as laid out before the
 *  drag; `dx` how far the pointer moved. */
export function dropIndex(lefts: readonly number[], widths: readonly number[], from: number, dx: number): number {
  const c = lefts[from] + widths[from] / 2 + dx;
  let to = from;
  lefts.forEach((l, i) => {
    if (i === from) return;
    const m = l + widths[i] / 2;
    if (i > from && c > m) to = Math.max(to, i);
    if (i < from && c < m) to = Math.min(to, i);
  });
  return to;
}
