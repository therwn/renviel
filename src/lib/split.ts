// Sessions side by side in the main window (components/SplitPane.tsx, App's
// `panes`): the one on screen on the left, up to `SPLIT_MAX_BESIDE` beside it.
// Pure: which session the doors open, how narrow the main area may get, how
// many panes fit, where a dragged sidebar row lands and which key toggles it.
// App and components/SplitButton.tsx draw.
import type { Session } from "../api";
import { paletteSessions } from "./palette";
import type { Activity } from "./session-row";
import { IS_MAC } from "./platform";
import { bindingFor } from "./keybindings";

/** the narrowest a chat may get beside the other one (px): under it the
 *  composer's chips and the header crowd each other out */
export const SPLIT_MIN_PANE = 360;

/** how many sessions may sit beside the one on screen (four chats in all) */
export const SPLIT_MAX_BESIDE = 3;

/** Both chats fit when the main area holds two of the narrowest. Below that
 *  the pane isn't drawn (it comes back once there is room: opening a dock or
 *  narrowing the window must not throw the choice away), and opening one says
 *  why instead. */
export function splitFits(mainWidth: number): boolean {
  return mainWidth >= 2 * SPLIT_MIN_PANE;
}

/** The resizable panels' minimum, in whole percent of the main area: what
 *  `SPLIT_MIN_PANE` is at this width (rounded up), never under the floor (25
 *  for two chats, less for more) or over an even share (half for two chats, a
 *  third for three…), so the minimums never add up to more than the whole.
 *  Whole percent on purpose: App keeps it as state, and a width that moves on
 *  every frame of a drag must not re-render the app on every frame. */
export function splitMinSize(mainWidth: number, chats: number = 2): number {
  const n = Math.max(2, Math.floor(chats));
  const most = Math.floor(100 / n);
  const floor = Math.min(25, Math.floor(50 / n));
  if (!(mainWidth > 0)) return floor;
  return Math.min(most, Math.max(floor, Math.ceil((SPLIT_MIN_PANE / mainWidth) * 100 - 1e-9)));
}

/** How many chats of the narrowest fit across the main area (0 = not measured
 *  yet: as many as may be open). */
export function splitRoom(mainWidth: number): number {
  if (!(mainWidth > 0)) return SPLIT_MAX_BESIDE + 1;
  return Math.floor(mainWidth / SPLIT_MIN_PANE);
}

/** How many of `beside` panes are drawn at this width: the ones from the left
 *  while there is room, the rest wait (hidden, kept) until there is. */
export function splitShownCount(beside: number, mainWidth: number): number {
  return Math.max(0, Math.min(beside, splitRoom(mainWidth) - 1));
}

/** What App keeps of the main area's width: whether two chats fit, how many
 *  panes are drawn and the panels' minimum. A resize re-renders the app only
 *  when one of them changes (`sameGeometry`). */
export interface SplitGeometry {
  fits: boolean;
  min: number;
  /** panes drawn beside the chat on the left (of `beside` open) */
  shown: number;
}
export function splitGeometry(mainWidth: number, beside: number = 1): SplitGeometry {
  // 0 = not measured yet: assume it fits (the measure follows at once)
  const shown = splitShownCount(beside, mainWidth);
  return { fits: !(mainWidth > 0) || splitFits(mainWidth), min: splitMinSize(mainWidth, Math.max(1, shown) + 1), shown };
}
export function sameGeometry(a: SplitGeometry, b: SplitGeometry): boolean {
  return a.fits === b.fits && a.min === b.min && a.shown === b.shown;
}

/** react-resizable-panels' id of the pane at `index` (0 = the first beside
 *  the chat). The first keeps the two-chat layout's id, so the width saved
 *  for two chats (`renviel-split`) still applies; three or four chats are
 *  other layouts of the group, each saved on its own. */
export function splitPaneId(index: number): string {
  return index === 0 ? "split-right" : `split-right-${index + 1}`;
}

/** Where a session goes among the panes: `replace` the one at an index (a
 *  row dropped on it), `insert` at an index, else (`append`) at the right end. */
export type PanePlace = { kind: "append" } | { kind: "insert"; index: number } | { kind: "replace"; index: number };

/** The panes after opening `id` beside `activeId`. A session already beside
 *  it moves only when dropped on another pane (the two trade places); with
 *  `SPLIT_MAX_BESIDE` open only `replace` adds one (`full` otherwise). */
export function placePane(
  panes: readonly string[],
  id: string,
  activeId: string | null,
  place: PanePlace = { kind: "append" },
): { panes: string[]; full?: boolean } {
  const cur = [...panes];
  if (id === activeId) return { panes: cur };
  const at = cur.indexOf(id);
  if (place.kind === "replace" && place.index >= 0 && place.index < cur.length) {
    if (at === place.index) return { panes: cur };
    if (at >= 0) {
      // already beside: the two trade places
      [cur[at], cur[place.index]] = [cur[place.index], cur[at]];
      return { panes: cur };
    }
    cur[place.index] = id;
    return { panes: cur };
  }
  if (at >= 0) return { panes: cur };
  if (cur.length >= SPLIT_MAX_BESIDE) return { panes: cur, full: true };
  if (place.kind === "insert") cur.splice(Math.max(0, Math.min(cur.length, place.index)), 0, id);
  else cur.push(id);
  return { panes: cur };
}

/** What opening `id` beside `activeId` does at this width (`placePane`, then
 *  the room): the panes after it, or what to say instead. With no room for
 *  even one pane it says so (`split.narrow`; panes already open stay, hidden,
 *  until there is room). When the session would land where it can't be drawn
 *  (one pane more than fit, or one that waits hidden) it takes the rightmost
 *  pane drawn instead: with one pane and room for one that is the two-chat
 *  view's old rule, opening another replaces it. With `SPLIT_MAX_BESIDE` open
 *  and all of them drawn it says they are full (`split.full`). */
export function besideOpen(
  panes: readonly string[],
  id: string,
  activeId: string | null,
  mainWidth: number,
  place?: PanePlace,
): { panes: string[] } | { say: "split.full" | "split.narrow" } {
  const room = splitShownCount(SPLIT_MAX_BESIDE, mainWidth);
  if (room === 0) return { say: "split.narrow" };
  const r = placePane(panes, id, activeId, place);
  const at = r.panes.indexOf(id);
  if (id === activeId || (at >= 0 && at < room)) return { panes: r.panes };
  const drawn = Math.min(panes.length, room);
  if (r.full && drawn >= SPLIT_MAX_BESIDE) return { say: "split.full" };
  // (drawn >= 1 here: with no pane open the first one lands at 0 < room)
  return { panes: placePane(panes, id, activeId, { kind: "replace", index: drawn - 1 }).panes };
}

/** No other session can go beside (`besideOpen` says `split.full`): as many
 *  as may be open, and every one of them drawn. `shown` = the panes drawn
 *  (App's `shownPanes`). With fewer drawn, a new one takes the rightmost
 *  drawn place, so ⌘K's "Open a session beside…" and the header's picker
 *  stay offered like Alt-click and the row's "Open beside". */
export function besideFull(panes: readonly string[], shown: number): boolean {
  return Math.min(panes.length, shown) >= SPLIT_MAX_BESIDE;
}

/** ⌘D's sessions back (`besideToggle`), as many as are drawn at this width:
 *  none at all says why. */
export function besideRestore(ids: readonly string[], mainWidth: number): { panes: string[] } | { say: "split.narrow" } {
  const n = splitShownCount(Math.min(ids.length, SPLIT_MAX_BESIDE), mainWidth);
  return n === 0 ? { say: "split.narrow" } : { panes: ids.slice(0, n) };
}

/** The backend sends `session-saved` while any pane is open
 *  (`set_split_pane`): a count of the panes mounted, so closing one of three
 *  doesn't switch it off for the other two. `open` / `close` say when to tell
 *  the backend (true on the first, false after the last). */
export function paneCounter() {
  let n = 0;
  return {
    open: (): boolean => ++n === 1,
    close: (): boolean => {
      if (n === 0) return false;
      n -= 1;
      return n === 0;
    },
  };
}

type Pick_ = Pick<Session, "id" | "updated_at" | "archived_at"> & Activity;

/** What the header's picker (and ⌘K's "Open a session beside…") lists: ⌘K's
 *  own rule (`paletteSessions`: the most recent few, no archived ones or quiet
 *  runs, everything that matches once typed), without the session on screen
 *  and the ones already beside it. */
export function besideCandidates<S extends Pick_>(
  sessions: S[],
  query: string,
  matches: (s: S) => boolean,
  activeId: string | null,
  splitId: string | null | readonly string[],
  quietRun: (s: S) => boolean = () => false,
): S[] {
  const beside = asList(splitId);
  return paletteSessions(sessions, query, matches, activeId, quietRun).filter((s) => !beside.includes(s.id));
}

const asList = (x: string | null | undefined | readonly string[]): readonly string[] =>
  x == null ? [] : typeof x === "string" ? [x] : x;

/** What ⌘D does. Panes open → close them all. Else the sessions that were
 *  last beside this one (those that still exist and aren't the one on screen),
 *  else the most recently active other session (`recent`, `besideCandidates`
 *  with no query); nothing when there is no other session or none on screen. */
export function besideToggle(opts: {
  split: string | null | readonly string[];
  activeId: string | null;
  lastBeside: string | null | readonly string[];
  exists: (id: string) => boolean;
  recent: string[];
}): { kind: "close" } | { kind: "open"; ids: string[] } | { kind: "none" } {
  if (asList(opts.split).length) return { kind: "close" };
  if (!opts.activeId) return { kind: "none" };
  const last = asList(opts.lastBeside).filter((x, i, all) => x !== opts.activeId && opts.exists(x) && all.indexOf(x) === i);
  if (last.length) return { kind: "open", ids: last.slice(0, SPLIT_MAX_BESIDE) };
  const id = opts.recent.find((x) => x !== opts.activeId);
  return id ? { kind: "open", ids: [id] } : { kind: "none" };
}

/** ⌘D / Ctrl+D (App's window keys): ⌘ alone on macOS (Ctrl+D is a text
 *  field's forward delete there), Ctrl alone on Windows. A letter on purpose:
 *  "\" needs Option or AltGr on Turkish Q, German and other layouts, so ⌘\
 *  could never be pressed there (and AltGr is Ctrl+Alt on Windows, which
 *  types characters). By the character, like ⌘K / ⌘E / ⌘J; by the key's
 *  place only on a layout without Latin letters. The older ⌘\ still works
 *  where "\" is a key of its own (US, UK), never by place: on Turkish Q that
 *  key types "," and ⌘, is Settings. The editor's ⌘D (CodeMirror) is left to
 *  it by App. The default of the "split" shortcut (lib/keybindings.ts, which
 *  App's window keys read and Settings → Shortcuts can move): this says
 *  whether a press is that default. */
export function isSplitKey(
  e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key" | "code">,
  mac: boolean = IS_MAC,
): boolean {
  return bindingFor(undefined, e, mac) === "split";
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A sidebar row dragged over the main area: its right half opens the session
 *  beside the one on screen. With a split already open the right half is the
 *  pane (dropping replaces its session); `paneLeft` is where it begins. */
export function besideZone(main: Box, x: number, y: number, paneLeft?: number | null): Box | null {
  if (x < main.left || x > main.right || y < main.top || y > main.bottom) return null;
  const from = paneLeft != null && paneLeft > main.left && paneLeft < main.right ? paneLeft : main.left + (main.right - main.left) / 2;
  if (x < from) return null;
  return { left: from, top: main.top, right: main.right, bottom: main.bottom };
}

/** A sidebar row dragged over the main area with any number of panes:
 *  `panes` are their boxes from the left (left / right edges matter). With
 *  none, the right half opens one (`besideZone`). Over a pane, the row
 *  replaces its session; over the right half of the chat on the left, while
 *  another pane may open, it goes in right beside that chat. */
export function besideDrop(
  main: Box,
  x: number,
  y: number,
  panes: readonly Pick<Box, "left" | "right">[],
  canAdd: boolean,
): { zone: Box; place: PanePlace } | null {
  if (x < main.left || x > main.right || y < main.top || y > main.bottom) return null;
  if (!panes.length) {
    const zone = besideZone(main, x, y);
    return zone ? { zone, place: { kind: "append" } } : null;
  }
  const i = panes.findIndex((p) => x >= p.left && x <= p.right);
  if (i >= 0) {
    return { zone: { left: panes[i].left, top: main.top, right: panes[i].right, bottom: main.bottom }, place: { kind: "replace", index: i } };
  }
  const end = panes[0].left;
  if (!canAdd || x >= end) return null;
  const mid = main.left + (end - main.left) / 2;
  if (x < mid) return null;
  return { zone: { left: mid, top: main.top, right: end, bottom: main.bottom }, place: { kind: "insert", index: 0 } };
}

/** a press on a sidebar row becomes a drag only after it moved this far (the
 *  dock's tabs use the same) */
export const DRAG_SLOP = 6;
