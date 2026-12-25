// Back / forward through the places the person looked at (owner,
// 2026-11-27: the arrows at the window's top left, ⌘[ / ⌘] on macOS,
// Alt+← / Alt+→ on Windows, the mouse's side buttons). A place is the
// session on screen (or none: the start view) and the page over it
// (Customize at a tab and view, the scheduled tasks, Settings, all diffs). Pure: App applies a
// place and reports each one it shows.

export type Page = { kind: "customize"; tab: string; view: string } | { kind: "scheduled" } | { kind: "settings" } | { kind: "diffs" } | null;

export interface Place {
  sid: string | null;
  page: Page;
}

export interface NavHistory {
  entries: Place[];
  /** the place on screen, an index into `entries` (-1 = nothing yet) */
  at: number;
}

/** how far back the arrows reach */
export const NAV_MAX = 50;

export const emptyNav = (): NavHistory => ({ entries: [], at: -1 });

export const samePlace = (a: Place, b: Place): boolean =>
  a.sid === b.sid && JSON.stringify(a.page) === JSON.stringify(b.page);

/** `p` came on screen: a new place drops the ones ahead of it (as a browser
 *  does); the place already on screen changes nothing. */
export function visit(h: NavHistory, p: Place): NavHistory {
  const cur = h.entries[h.at];
  if (cur && samePlace(cur, p)) return h;
  const entries = [...h.entries.slice(0, h.at + 1), p].slice(-NAV_MAX);
  return { entries, at: entries.length - 1 };
}

export const canGo = (h: NavHistory, step: -1 | 1): boolean => {
  const i = h.at + step;
  return i >= 0 && i < h.entries.length;
};

/** The place one step back (-1) or forward (1), and the history pointing at
 *  it; null when there is none. */
export function go(h: NavHistory, step: -1 | 1): { place: Place; next: NavHistory } | null {
  if (!canGo(h, step)) return null;
  const at = h.at + step;
  return { place: h.entries[at], next: { ...h, at } };
}

/** A session that is gone (deleted) leaves every place that showed it. */
export function forget(h: NavHistory, sid: string): NavHistory {
  if (!h.entries.some((p) => p.sid === sid)) return h;
  const entries: Place[] = [];
  let at = -1;
  h.entries.forEach((p, i) => {
    if (p.sid === sid) return;
    if (entries.length && samePlace(entries[entries.length - 1], p)) {
      if (i <= h.at) at = entries.length - 1;
      return;
    }
    entries.push(p);
    if (i <= h.at) at = entries.length - 1;
  });
  return { entries, at };
}

/** The navigation keys: ⌘[ / ⌘] on macOS, Alt+← / Alt+→ on Windows.
 *  On macOS layouts that type "[" "]" with ⌥ (Turkish Q ⌥8 / ⌥9, German
 *  ⌥5 / ⌥6), ⌘⌥ with what types a bracket counts too (App keeps it from the
 *  ⌥⌘digit quick actions), and so do the physical bracket keys where the
 *  layout puts a letter of its own there (ğ ü on Turkish Q, ü on German); a
 *  plain character there (Dvorak's "/", German's "+") keeps its own shortcut. */
export function navStep(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & { code?: string },
  mac: boolean
): -1 | 1 | 0 {
  if (mac) {
    if (e.ctrlKey || !e.metaKey) return 0;
    const bracket = e.key === "[" ? -1 : e.key === "]" ? 1 : 0;
    // ⌘[ ⌘], or ⌘⌥(⇧) where the layout types the bracket with ⌥
    if (bracket && (!e.shiftKey || e.altKey)) return bracket;
    if (e.shiftKey || e.altKey || e.key.length !== 1 || e.key.charCodeAt(0) < 128) return 0;
    return e.code === "BracketLeft" ? -1 : e.code === "BracketRight" ? 1 : 0;
  }
  if (e.shiftKey) return 0;
  if (e.metaKey || !e.altKey || e.ctrlKey) return 0;
  return e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
}
