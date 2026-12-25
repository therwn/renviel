import { ReactNode, RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  CodeXml, FileDiff,
  Files,
  Globe,
  History,
  Smartphone,
  ListChecks,
  PictureInPicture2,
  SquareTerminal,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { ICON_BTN, ICON_BTN_SM } from "@/lib/chrome";
import { useT, type I18nKey } from "../i18n";
import { liveOrder, sameOrder } from "@/lib/live-sort";
import { useFlip } from "@/hooks/useLiveSort";
import { reducedMotion } from "@/lib/appearance";
import { HeadSlots, PanelHeadContext, type HeadSlotEls } from "./PanelHead";
import {
  activeIn,
  clampFloat,
  dropTarget,
  homeOf,
  Layout,
  PanelId,
  panelsIn,
  Rect,
  Slot,
  DockSlot,
} from "@/lib/layout";

export const PANEL_META: Record<PanelId, { icon: LucideIcon; label: I18nKey }> = {
  files: { icon: Files, label: "panel.tab.files" },
  terminal: { icon: SquareTerminal, label: "panel.tab.terminal" },
  tasks: { icon: ListChecks, label: "ws.panel.tasks" },
  changes: { icon: FileDiff, label: "ws.panel.changes" },
  history: { icon: History, label: "ws.panel.history" },
  browser: { icon: Globe, label: "panel.tab.browser" },
  device: { icon: Smartphone, label: "ws.panel.device" },
  code: { icon: CodeXml, label: "visual.code" },
};

/** Panels that name what they show and hold their own buttons in the header. */
const HEAD_PANELS: ReadonlySet<PanelId> = new Set<PanelId>(["changes", "code"]);

/** What the dock needs from App. */
export interface DockHost {
  layout: Layout;
  /** panels that can't show now (the browser without a page) */
  hide: PanelId[];
  /** a panel's content; `visible` = on screen (the browser's native pane
   *  hides otherwise) */
  render: (p: PanelId, visible: boolean) => ReactNode;
  onActivate: (slot: DockSlot, p: PanelId) => void;
  onClose: (p: PanelId) => void;
  onMove: (p: PanelId, to: Slot, at?: { x: number; y: number }) => void;
  onFloatRect: (p: PanelId, r: Rect) => void;
  /** a strip's tabs in a new order (a tab dragged along it) */
  onOrder: (strip: PanelId[]) => void;
  /** the layout as it was before a drag Esc cancelled */
  onRestore: (l: Layout) => void;
}

/* ------------------------------------------------------------ dragging */

// What is being dragged right now, outside React state (a pointer move must
// not re-render the app): the tab moving along its strip and where its left
// edge should be, read by the strip's layout effect after a reorder renders.
let tabDrag: { panel: PanelId; x: number } | null = null;
const tabEl = (slot: Slot, p: PanelId) =>
  document.querySelector<HTMLElement>(`[data-dock-slot="${slot}"] [data-sort-id="${p}"]`);
const stripEl = (slot: Slot) => document.querySelector<HTMLElement>(`[data-dock-slot="${slot}"] [role="tablist"]`);
function placeTab(slot: Slot) {
  if (!tabDrag) return;
  const el = tabEl(slot, tabDrag.panel);
  if (el) el.style.transform = `translateX(${tabDrag.x - el.offsetLeft}px)`;
}
function settleTab(slot: Slot, p: PanelId) {
  const el = tabEl(slot, p);
  if (!el) return;
  const from = el.style.transform;
  el.style.transform = "";
  if (from && !reducedMotion()) el.animate([{ transform: from }, { transform: "none" }], { duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
}

const floatEl = (p: PanelId) => document.querySelector<HTMLElement>(`[data-float-panel="${p}"]`);
const view = () => ({ width: window.innerWidth, height: window.innerHeight });

/** Tab / title-bar drags, LIVE (owner, 2026-10-26: things move while you
 *  drag, no drop preview): a tab has to move a few px before it drags (a
 *  click only switches tabs). Along its own strip it trades places with the
 *  other tabs as it passes them (lib/live-sort.ts); elsewhere the panel itself
 *  goes, at once, to the dock under the pointer — the right column's halves,
 *  the strip under the main view — or out as a floating window that follows
 *  the pointer. The release keeps where it is; Esc puts the layout back. The
 *  in-app browser's native pane hides meanwhile (BrowserView `covered`). */
export function useDockDrag(
  boxRef: RefObject<HTMLElement | null>,
  host: Pick<DockHost, "layout" | "hide" | "onMove" | "onFloatRect" | "onOrder" | "onRestore">,
) {
  const hostRef = useRef(host);
  hostRef.current = host;

  const begin = useCallback(
    (panel: PanelId, e: React.PointerEvent, float: boolean) => {
      if (e.button !== 0) return;
      const sx = e.clientX;
      const sy = e.clientY;
      const before = hostRef.current.layout;
      const rect0 = before.float[panel];
      // where in the floating window the pointer holds it (a panel pulled out
      // of a dock is held by its title bar's middle)
      let off: { x: number; y: number } | null = float && rect0 ? { x: sx - rect0.x, y: sy - rect0.y } : null;
      let started = false;
      let frame = 0;
      let last = { x: sx, y: sy };
      // where the floating window was put while moving (committed on drop)
      let placed: Rect | null = null;
      // the strip the tab is moving along: the tabs' order and middles as it began
      let strip: { slot: Slot; start: PanelId[]; mids: Record<string, number>; grab: number; size: number } | null = null;

      const leaveStrip = () => {
        if (!strip) return;
        tabDrag = null;
        settleTab(strip.slot, panel);
        strip = null;
      };
      const alongStrip = (cur: Slot): boolean => {
        const L = hostRef.current.layout;
        const tabs = panelsIn(L, cur, hostRef.current.hide);
        const sEl = stripEl(cur);
        const r = sEl?.getBoundingClientRect();
        if (cur === "float" || !sEl || !r || tabs.length < 2) return false;
        const pad = 12;
        if (last.x < r.left - pad || last.x > r.right + pad || last.y < r.top - pad || last.y > r.bottom + pad) return false;
        const px = last.x - r.left + sEl.scrollLeft;
        if (!strip || strip.slot !== cur) {
          leaveStrip();
          const el = tabEl(cur, panel);
          if (!el) return false;
          const mids: Record<string, number> = {};
          for (const p of tabs) {
            const n = tabEl(cur, p);
            if (n) mids[p] = n.offsetLeft + n.offsetWidth / 2;
          }
          const inside = px >= el.offsetLeft && px <= el.offsetLeft + el.offsetWidth;
          strip = { slot: cur, start: tabs, mids, grab: inside ? px - el.offsetLeft : el.offsetWidth / 2, size: el.offsetWidth };
        }
        tabDrag = { panel, x: px - strip.grab };
        const next = liveOrder(strip.start, panel, tabDrag.x + strip.size / 2, strip.mids) as PanelId[];
        if (!sameOrder(next, tabs)) hostRef.current.onOrder(next);
        placeTab(cur);
        return true;
      };
      const apply = () => {
        frame = 0;
        const cur = hostRef.current.layout.slot[panel];
        if (alongStrip(cur)) return;
        leaveStrip();
        const box = boxRef.current?.getBoundingClientRect();
        const t: Slot = box ? dropTarget(box, last.x, last.y) : "float";
        if (t !== cur) {
          if (t === "float") {
            off = null; // movePanel puts its title bar's middle under the pointer
            hostRef.current.onMove(panel, "float", last);
          } else hostRef.current.onMove(panel, t);
          placed = null;
          return;
        }
        // a floating window follows the pointer while it isn't over a dock
        if (t === "float") {
          const el = floatEl(panel);
          const rect = hostRef.current.layout.float[panel];
          if (!el || !rect) return;
          const o = off ?? { x: Math.round(rect.w / 2), y: 14 };
          placed = clampFloat({ ...rect, x: last.x - o.x, y: last.y - o.y }, view());
          el.style.left = `${placed.x}px`;
          el.style.top = `${placed.y}px`;
        }
      };
      const move = (ev: PointerEvent) => {
        if (!started) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
          started = true;
          document.body.dataset.dockDrag = "1";
        }
        ev.preventDefault();
        last = { x: ev.clientX, y: ev.clientY };
        if (!frame) frame = requestAnimationFrame(apply);
      };
      const end = (keep: boolean) => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("keydown", esc, true);
        cancelAnimationFrame(frame);
        delete document.body.dataset.dockDrag;
        leaveStrip();
        if (!started) return;
        if (!keep) {
          // Esc: everything back as it was (a floating window to its old place)
          hostRef.current.onRestore(before);
          const el = floatEl(panel);
          if (el && rect0) {
            el.style.left = `${rect0.x}px`;
            el.style.top = `${rect0.y}px`;
          }
          return;
        }
        if (placed && hostRef.current.layout.slot[panel] === "float") hostRef.current.onFloatRect(panel, placed);
        // the release isn't a click on the tab under it
        const swallow = (c: MouseEvent) => {
          c.preventDefault();
          c.stopPropagation();
        };
        document.addEventListener("click", swallow, true);
        setTimeout(() => document.removeEventListener("click", swallow, true), 80);
      };
      const up = () => end(true);
      const esc = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        end(false);
      };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("keydown", esc, true);
    },
    [boxRef],
  );
  return { begin };
}

/* --------------------------------------------------------------- slots */

function IconBtn({ label, onClick, btn = ICON_BTN_SM, children }: { label: string; onClick: () => void; btn?: string; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={btn}>
      {children}
    </button>
  );
}

/** One docked slot: a title (one panel) or tabs (several; drag one to move
 *  it) + the shown panel, on the chat's own tone (owner, 2026-12-24: a darker
 *  card inside the card read as a hole; what holds the slot has the border and
 *  the round corners). The header is `--topbar-h` tall, on the centre line of
 *  the rows beside it (lib/chrome). A panel of `HEAD_PANELS` that is alone in
 *  its slot draws its own title and buttons there (PanelHead.tsx).
 *  `edge` = the header ends at the
 *  window's right edge below the top, where the Beta handle (BetaReport,
 *  fixed at mid-height) covers the last 24px — the buttons keep clear. */
export function DockSlotView({
  slot,
  top = false,
  edge = false,
  host,
  onDragStart,
}: {
  slot: DockSlot;
  top?: boolean;
  edge?: boolean;
  host: DockHost;
  onDragStart: (p: PanelId, e: React.PointerEvent, float: boolean) => void;
}) {
  const t = useT();
  const panels = panelsIn(host.layout, slot, host.hide);
  const active = activeIn(host.layout, slot, host.hide);
  // the tabs slide to a new order; the dragged one stays under the pointer
  const stripRef = useRef<HTMLDivElement>(null);
  useFlip(stripRef, panels, "x", () => tabDrag?.panel ?? null);
  useLayoutEffect(() => placeTab(slot));
  const [slots, setSlots] = useState<HeadSlotEls | null>(null);
  if (!active) return null;
  const single = panels.length === 1;
  const headed = single && HEAD_PANELS.has(active);
  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-dock-slot={slot}>
      <div
        data-dock-header={top ? "top" : ""}
        data-tauri-drag-region={top || undefined}
        className={cn("@container/bar flex h-(--topbar-h) shrink-0 items-center gap-0.5 pl-2 pr-2", edge && "pr-6")}
      >
        {/* a bare drag region: only a press on the strip itself moves the
          window — the tabs are buttons */}
        <div
          ref={stripRef}
          className={cn("relative flex h-full items-center gap-0.5 overflow-hidden", headed ? "shrink-0 @max-[12rem]/bar:hidden" : "min-w-0 flex-1")}
          role="tablist"
          data-tauri-drag-region={top || undefined}
        >
          {panels.map((p) => {
            const { icon: Icon, label } = PANEL_META[p];
            return (
              <button
                key={p}
                data-sort-id={p}
                type="button"
                role="tab"
                aria-selected={p === active}
                aria-label={t(label)}
                title={`${t(label)} · ${t("ws.dock.dragHint")}`}
                onPointerDown={(e) => onDragStart(p, e, false)}
                onClick={() => host.onActivate(slot, p)}
                className={cn(
                  // the shown tab keeps its name; the others give way and end in
                  // "…" when the strip is narrow (three tabs didn't fit a 28% column)
                  "flex h-7 min-w-0 cursor-grab items-center gap-1.5 rounded-md px-2 text-label transition-colors active:cursor-grabbing",
                  p === active ? "shrink-0" : "shrink",
                  single
                    ? "font-medium text-foreground"
                    : cn("text-muted-foreground hover:text-foreground", p === active && "bg-accent text-foreground")
                )}
              >
                <Icon className="size-3.5 shrink-0 opacity-80" />
                {!headed && <span className="min-w-0 truncate">{t(label)}</span>}
              </button>
            );
          })}
        </div>
        {headed && <HeadSlots onSlots={setSlots} drag={top} />}
        {/* (such a panel has "open in a window" in its own menu) */}
        {!HEAD_PANELS.has(active) && (
          <IconBtn btn={ICON_BTN} label={t("ws.dock.popOut")} onClick={() => host.onMove(active, "float")}>
            <PictureInPicture2 />
          </IconBtn>
        )}
        <IconBtn btn={ICON_BTN} label={t("panel.close")} onClick={() => host.onClose(active)}>
          <X />
        </IconBtn>
      </div>
      <div className="relative min-h-0 flex-1">
        {panels.map((p) => (
          <div key={p} className={cn("absolute inset-0 flex min-h-0 flex-col", p !== active && "hidden")}>
            {HEAD_PANELS.has(p) ? (
              <PanelHeadContext.Provider value={{ slots: headed ? slots : null, own: !headed, popOut: () => host.onMove(p, "float") }}>
                {host.render(p, p === active)}
              </PanelHeadContext.Provider>
            ) : (
              host.render(p, p === active)
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A panel in its own window over the app: drag the title bar to move it
 *  (over a dock zone it docks there), the corner to resize. */
export function FloatWindow({
  p,
  host,
  z,
  onFocus,
  onDragStart,
}: {
  p: PanelId;
  host: DockHost;
  z: number;
  onFocus: () => void;
  onDragStart: (p: PanelId, e: React.PointerEvent, float: boolean) => void;
}) {
  const t = useT();
  const rect = host.layout.float[p];
  const { icon: Icon, label } = PANEL_META[p];
  const headed = HEAD_PANELS.has(p);
  const [slots, setSlots] = useState<HeadSlotEls | null>(null);
  // the window keeps its title bar on screen when the app window shrinks
  useEffect(() => {
    const onResize = () => {
      const r = host.layout.float[p];
      if (!r) return;
      const c = clampFloat(r, { width: window.innerWidth, height: window.innerHeight });
      if (c.x !== r.x || c.y !== r.y || c.w !== r.w || c.h !== r.h) host.onFloatRect(p, c);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [host, p]);
  if (!rect) return null;
  // resizing moves the window's own style (like a drag); the rect is
  // committed once, on release
  const resize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const el = e.currentTarget.parentElement as HTMLElement;
    let next: Rect = rect;
    let frame = 0;
    let last = { x: sx, y: sy };
    const apply = () => {
      frame = 0;
      next = clampFloat({ ...rect, w: rect.w + last.x - sx, h: rect.h + last.y - sy }, view());
      el.style.width = `${next.w}px`;
      el.style.height = `${next.h}px`;
    };
    const move = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY };
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const up = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      cancelAnimationFrame(frame);
      delete document.body.dataset.dockDrag;
      if (next !== rect) host.onFloatRect(p, next);
    };
    document.body.dataset.dockDrag = "1";
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
  };
  return (
    <div
      className="fixed flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl ring-1 ring-black/10"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: 40 + z }}
      onPointerDownCapture={onFocus}
      data-float-panel={p}
    >
      {/* the same header as a docked card; the whole row drags the window */}
      <div
        className={cn("@container/bar flex h-(--topbar-h) shrink-0 cursor-grab items-center active:cursor-grabbing", headed ? "gap-0.5 pl-3 pr-2" : "gap-1.5 pl-3.5 pr-2")}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          onDragStart(p, e, true);
        }}
      >
        <Icon className="size-3.5 shrink-0 text-foreground opacity-80" />
        {headed ? <HeadSlots onSlots={setSlots} /> : <span className="min-w-0 flex-1 truncate text-label font-medium">{t(label)}</span>}
        <IconBtn btn={ICON_BTN} label={t("ws.dock.dockBack")} onClick={() => host.onMove(p, homeOf(host.layout, p))}>
          <ArrowDownToLine className="-rotate-90" />
        </IconBtn>
        <IconBtn btn={ICON_BTN} label={t("panel.close")} onClick={() => host.onClose(p)}>
          <X />
        </IconBtn>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <PanelHeadContext.Provider value={{ slots, own: false }}>{host.render(p, true)}</PanelHeadContext.Provider>
      </div>
      <div
        className="absolute right-0 bottom-0 size-3.5 cursor-nwse-resize"
        onPointerDown={resize}
        aria-hidden
      />
    </div>
  );
}

/** The right column opened with nothing to show (owner, 2026-11-27): the panels it can
 *  hold, centred, instead of Files by default. `hide` = panels that can't show now (the
 *  browser without a page). */
export function DockChooser({ hide, onPick }: { hide: PanelId[]; onPick: (p: PanelId) => void }) {
  const t = useT();
  const list = (["changes", "files", "terminal", "tasks", "history", "device"] as PanelId[]).filter((p) => !hide.includes(p));
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-background p-6" data-testid="dock-chooser" data-tauri-drag-region>
      <div className="text-label text-muted-foreground">{t("dock.choose")}</div>
      <div className="grid w-full max-w-60 gap-1">
        {list.map((p) => {
          const { icon: Icon, label } = PANEL_META[p];
          return (
            <button
              key={p}
              type="button"
              data-chooser-panel={p}
              onClick={() => onPick(p)}
              className="flex h-8 items-center gap-2 rounded-md px-2.5 text-left text-body hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              {t(label)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

