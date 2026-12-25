// Where the tool panels (Files, Terminal, Tasks, Browser) live around the
// main view. The left sidebar is fixed; everything else docks:
//   right  — the right column (top half when it is split)
//   right2 — the right column's bottom half
//   bottom — under the chat / editor
//   float  — a floating window over the app
// Panels sharing a slot show as tabs. Pure helpers only — App keeps the
// state, Dock.tsx draws it. Stored per viewer in localStorage.


import { placeSubset } from "./live-sort";
export type PanelId = "files" | "terminal" | "tasks" | "changes" | "history" | "browser" | "device" | "code";
export type DockSlot = "right" | "right2" | "bottom";
export type Slot = DockSlot | "float";
export type Rect = { x: number; y: number; w: number; h: number };

/** tab order inside a slot */
export const PANELS: PanelId[] = ["files", "terminal", "tasks", "changes", "history", "browser", "device", "code"];
export const DOCK_SLOTS: DockSlot[] = ["right", "right2", "bottom"];

export interface Layout {
  slot: Record<PanelId, Slot>;
  /** panels on screen (a closed panel keeps its slot) */
  open: PanelId[];
  /** the tab shown in each docked slot */
  active: Partial<Record<DockSlot, PanelId>>;
  /** floating windows' rects, in CSS px of the app window */
  float: Partial<Record<PanelId, Rect>>;
  /** the slot a floating panel docks back into */
  home: Partial<Record<PanelId, DockSlot>>;
  /** what a slot showed when its toggle closed it — the toggle brings it back */
  last: Partial<Record<DockSlot, PanelId[]>>;
  /** the tabs' order (every panel once; dragging a tab along its strip
   *  changes it, lib/live-sort.ts) */
  order: PanelId[];
}

export const DEFAULT_LAYOUT: Layout = {
  slot: { files: "right", terminal: "right", tasks: "right", changes: "right", history: "right", browser: "right", device: "right", code: "right" },
  open: [],
  active: {},
  float: {},
  home: {},
  last: {},
  order: PANELS,
};

const isPanel = (v: unknown): v is PanelId => PANELS.includes(v as PanelId);
const isSlot = (v: unknown): v is Slot => v === "float" || DOCK_SLOTS.includes(v as DockSlot);
const isDock = (v: unknown): v is DockSlot => DOCK_SLOTS.includes(v as DockSlot);
const isRect = (v: unknown): v is Rect =>
  !!v &&
  typeof v === "object" &&
  (["x", "y", "w", "h"] as const).every((k) => Number.isFinite((v as Rect)[k]));

/** A stored layout, with anything unknown or malformed dropped. */
export function normalizeLayout(raw: unknown): Layout {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Layout>;
  const slot = { ...DEFAULT_LAYOUT.slot };
  for (const p of PANELS) if (isSlot(r.slot?.[p])) slot[p] = r.slot![p];
  const open = Array.isArray(r.open) ? [...new Set(r.open.filter(isPanel))] : [];
  const active: Layout["active"] = {};
  const last: Layout["last"] = {};
  for (const s of DOCK_SLOTS) {
    if (isPanel(r.active?.[s])) active[s] = r.active![s];
    const l = r.last?.[s];
    if (Array.isArray(l)) last[s] = l.filter(isPanel);
  }
  const float: Layout["float"] = {};
  const home: Layout["home"] = {};
  for (const p of PANELS) {
    if (isRect(r.float?.[p])) float[p] = r.float![p];
    if (isDock(r.home?.[p])) home[p] = r.home![p];
  }
  // the browser needs a page and Code a visual — they never come back open on their own
  const order = [...new Set(Array.isArray(r.order) ? r.order.filter(isPanel) : [])];
  for (const p of PANELS) if (!order.includes(p)) order.push(p);
  return { slot, open: open.filter((p) => p !== "browser" && p !== "code"), active, float, home, last, order };
}

const STORE_KEY = "renviel-layout";

export function loadLayout(): Layout {
  try {
    const s = localStorage.getItem(STORE_KEY);
    return s ? normalizeLayout(JSON.parse(s)) : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveLayout(l: Layout) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(l));
  } catch {
    /* private window / storage off: the layout just isn't remembered */
  }
}

/** The open panels in `slot`, in tab order (`hide` = panels that can't show
 *  right now, e.g. the browser without a page). */
export function panelsIn(l: Layout, slot: Slot, hide: PanelId[] = []): PanelId[] {
  return (l.order ?? PANELS).filter((p) => l.slot[p] === slot && l.open.includes(p) && !hide.includes(p));
}

/** A strip's tabs put in a new order (the other panels keep their places). */
export function orderTabs(l: Layout, strip: PanelId[]): Layout {
  return { ...l, order: placeSubset(l.order ?? PANELS, strip) };
}

/** The tab a docked slot shows. */
export function activeIn(l: Layout, slot: DockSlot, hide: PanelId[] = []): PanelId | null {
  const list = panelsIn(l, slot, hide);
  const a = l.active[slot];
  return a && list.includes(a) ? a : (list[0] ?? null);
}

/** Visible = open, and the tab its slot shows (a floating one always is). */
export function isVisible(l: Layout, p: PanelId, hide: PanelId[] = []): boolean {
  if (!l.open.includes(p) || hide.includes(p)) return false;
  const s = l.slot[p];
  return s === "float" || activeIn(l, s, hide) === p;
}

export function showPanel(l: Layout, p: PanelId): Layout {
  const s = l.slot[p];
  return {
    ...l,
    open: l.open.includes(p) ? l.open : [...l.open, p],
    active: s === "float" ? l.active : { ...l.active, [s]: p },
  };
}

export function closePanel(l: Layout, p: PanelId): Layout {
  return { ...l, open: l.open.filter((x) => x !== p) };
}

/** A panel's toggle: brings it to front, or closes it when it already is. */
export function togglePanel(l: Layout, p: PanelId, hide: PanelId[] = []): Layout {
  return isVisible(l, p, hide) ? closePanel(l, p) : showPanel(l, p);
}

/** Default size of a new floating window, centred in the app window. */
export function defaultFloat(view: { width: number; height: number }): Rect {
  const w = Math.min(560, Math.max(320, Math.round(view.width * 0.42)));
  const h = Math.min(420, Math.max(240, Math.round(view.height * 0.5)));
  return { x: Math.round((view.width - w) / 2), y: Math.round((view.height - h) / 2), w, h };
}

/** Keeps a floating window reachable: its title bar stays on screen. */
export function clampFloat(r: Rect, view: { width: number; height: number }): Rect {
  const w = Math.max(260, Math.min(r.w, view.width - 16));
  const h = Math.max(160, Math.min(r.h, view.height - 16));
  const x = Math.min(Math.max(r.x, 8 - w + 120), view.width - 120);
  const y = Math.min(Math.max(r.y, 8), view.height - 40);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** Moves `p` into `to` (opened, and the tab its slot shows). Floating needs
 *  the window size for a first rect; docking back remembers nothing. */
export function movePanel(
  l: Layout,
  p: PanelId,
  to: Slot,
  view: { width: number; height: number },
  at?: { x: number; y: number },
): Layout {
  const from = l.slot[p];
  const next: Layout = {
    ...l,
    slot: { ...l.slot, [p]: to },
    open: l.open.includes(p) ? l.open : [...l.open, p],
  };
  if (to === "float") {
    const base = l.float[p] ?? defaultFloat(view);
    const rect = at ? { ...base, x: at.x - Math.round(base.w / 2), y: at.y - 14 } : base;
    next.float = { ...l.float, [p]: clampFloat(rect, view) };
    if (from !== "float") next.home = { ...l.home, [p]: from };
  } else {
    next.active = { ...l.active, [to]: p };
  }
  return next;
}

/** The docked slot a floating panel goes back to. */
export function homeOf(l: Layout, p: PanelId): DockSlot {
  return l.home[p] ?? "right";
}

/** Header toggles for a whole dock: closes what the slot(s) show and
 *  remembers it, or brings that back (else the first of `fallbacks` that
 *  isn't open anywhere). `slots` = the right column's two halves
 *  together, or the bottom dock. A panel open in another dock or a
 *  floating window is never pulled over: Files dragged under the chat
 *  jumped back to the right (and vanished from the bottom) when the empty
 *  right dock was toggled on. With every fallback open elsewhere nothing
 *  changes. */
export function toggleDock(l: Layout, slots: DockSlot[], fallbacks: PanelId | PanelId[], hide: PanelId[] = []): Layout {
  const shown = slots.flatMap((s) => panelsIn(l, s, hide));
  if (shown.length) {
    const last = { ...l.last };
    for (const s of slots) last[s] = panelsIn(l, s, hide);
    return { ...l, open: l.open.filter((p) => !shown.includes(p)), last };
  }
  const back = slots.flatMap((s) =>
    (l.last[s] ?? []).filter((p) => l.slot[p] === s && !hide.includes(p) && !l.open.includes(p))
  );
  if (back.length) return { ...l, open: [...new Set([...l.open, ...back])] };
  // nothing remembered: a closed panel, moved here if it lived elsewhere
  const pick = (Array.isArray(fallbacks) ? fallbacks : [fallbacks]).find((p) => !hide.includes(p) && !l.open.includes(p));
  if (!pick) return l;
  const target = slots[0];
  const moved = l.slot[pick] === target ? l : { ...l, slot: { ...l.slot, [pick]: target } };
  return showPanel(moved, pick);
}

/** Where a panel dragged to (x, y) over `box` (the area right of the
 *  sidebar) would land: the right edge's upper / lower half, the bottom
 *  strip, else a floating window. */
export function dropTarget(box: { left: number; top: number; width: number; height: number }, x: number, y: number): Slot {
  const rx = (x - box.left) / box.width;
  const ry = (y - box.top) / box.height;
  if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return "float";
  if (rx >= 0.72) return ry < 0.5 ? "right" : "right2";
  if (ry >= 0.66) return "bottom";
  return "float";
}
