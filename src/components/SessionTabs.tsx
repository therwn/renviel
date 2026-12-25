// The open sessions as pill tabs in the window's top bar (owner, 2026-11-30,
// approved draft). A divider where they
// begin (over the list's edge) and where they end; every tab a pill of its
// own ground (opaque: `--tab*` in styles.css, white with a hairline on the
// light theme); the one in front as wide as its title, up to 220px (owner,
// 2026-12-08: a fixed 220px left a short title a gap before its menu), the
// rest give way to 46px and then the strip scrolls. Switching tabs slides
// their widths over (`slideWidths`) rather than jumping. A tab shows the session's state like its list row. A drag
// moves a tab: it follows the pointer, the tabs it passes slide aside, and it
// lands in its slot (lib/tabs.ts dropIndex); nothing re-renders until then.
// No drag region here (a Radix menu in one never opens on macOS, AGENTS.md):
// the strip around it is one.
import { useEffect, useLayoutEffect, useRef, type MutableRefObject, type ReactNode } from "react";
import { reducedMotion } from "@/lib/appearance";
import { Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ICON_BTN } from "@/lib/chrome";
import { dropIndex } from "@/lib/tabs";
import { useT } from "../i18n";
import { forkTitle, sessionTitle } from "@/lib/session-title";
import type { SessionSummary } from "../api";
import type { Attention } from "../lib/attention";
import { IDLE } from "../lib/attention";
import { ForkMark, RowState } from "./Sidebar";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { menuKeys } from "./SessionMenu";

export function SessionTabs({
  tabs,
  sessions,
  front,
  attention,
  onSelect,
  onClose,
  onMove,
  onNew,
  menuSlot,
  menu,
}: {
  tabs: readonly string[];
  sessions: readonly SessionSummary[];
  /** the session on screen, if any */
  front: string | null;
  attention?: ReadonlyMap<string, Attention>;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (from: number, to: number) => void;
  onNew: () => void;
  /** the front tab's slot: the chat puts its session menu (and its rename
   *  field) there (Chat.tsx, StripSlots) */
  menuSlot: (el: HTMLElement | null) => void;
  /** a tab's right-click menu (SessionMenu.tsx). On the front tab a chat
   *  answers first (Chat.tsx: its title's menu, with rename and export) and
   *  its preventDefault keeps this one shut; without a chat (the editor view,
   *  Compare) this one opens */
  menu?: (id: string) => ReactNode;
}) {
  const t = useT();
  const stripRef = useRef<HTMLDivElement>(null);
  const noClick = useRef(false);
  const drag: MutableRefObject<{ el: HTMLElement; els: HTMLElement[]; lefts: number[]; widths: number[]; from: number; x0: number; id: number; on: boolean; to: number; gap: number; min: number; max: number } | null> = useRef(null);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const shown = tabs.filter((id) => byId.has(id));

  // A tab's width changes when it comes to the front or leaves it, with its
  // title, and with its state's mark: each slides from the width it had to
  // its new one, so the strip moves instead of jumping (2026-12-08:
  // a switch happened in one frame). The widths before are read while the strip
  // still shows them (this render, before React commits; one still sliding
  // gives where it is now). The new ones wait for the next frame: the chat
  // puts its menu into the new front tab one commit later (the slot is App
  // state), and measured before it the tab would slide to ~29px too narrow
  // and then jump. Until that frame the tabs are held
  // at the widths they had, so nothing shows the new widths early. No slide
  // during a drag, with less motion, or in a strip that scrolls (its scroll
  // would be cut short while the tabs are narrower: it moves at once there).
  const layoutKey =
    shown.map((id) => `${id}\u0000${byId.get(id)?.title ?? ""}\u0000${(attention?.get(id) ?? IDLE).state === "idle" ? 0 : 1}`).join("\u0001") +
    `\u0002${front ?? ""}`;
  const lastKey = useRef(layoutKey);
  const before = useRef<Map<string, number> | null>(null);
  if (layoutKey !== lastKey.current) {
    lastKey.current = layoutKey;
    before.current = stripRef.current ? tabWidths(stripRef.current) : null;
  }
  // the strip scrolls to the front tab only when the front or the set of
  // tabs changed: a background tab's title or state must not pull it back
  const placed = useRef<string | null>(null);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const from = before.current;
    before.current = null;
    if (!strip) return;
    const where = `${front ?? ""}\u0002${shown.join("\u0001")}`;
    const place = where !== placed.current;
    placed.current = where;
    stopSlides(strip);
    // at once, on the layout there is now (a hidden window runs no frame)
    settle(strip, place);
    const still = () => !!drag.current?.on || strip.hasAttribute("data-sorting") || reducedMotion();
    if (!from || still()) return;
    holdWidths(strip, from);
    const frame = requestAnimationFrame(() => {
      stopSlides(strip);
      settle(strip, place);
      if (still() || strip.scrollWidth > strip.clientWidth + 1) return;
      const to = tabWidths(strip);
      const slides = slideWidths([...strip.querySelectorAll<HTMLElement>("[data-tab]")], from, to);
      if (!slides.length) return;
      // the front title is cut while its tab grows: faded at its end until it fits
      const grows = front !== null && (from.get(front) ?? Infinity) < (to.get(front) ?? 0);
      if (grows) strip.querySelector("[data-tab-front] .session-tab-title")?.setAttribute("data-clip", "");
      Promise.all(slides.map((a) => a.finished)).then(
        () => settle(strip, false),
        () => {}
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      stopSlides(strip);
    };
  }, [layoutKey]);
  // The front tab's width can change with nothing in the key: the chat's
  // menu comes or goes (Agent ⇄ Editor, the first load, a switch with less
  // motion). Its title's fade is measured again then; not mid-slide (the
  // slide's end measures it).
  useEffect(() => {
    const strip = stripRef.current;
    const on = strip?.querySelector<HTMLElement>("[data-tab-front]");
    if (!strip || !on || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!sliding(strip)) settle(strip, false);
    });
    ro.observe(on);
    return () => ro.disconnect();
  }, [front]);

  const down = (e: React.PointerEvent<HTMLDivElement>, i: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    // the strip is measured when the drag starts (`move`): a click on a tab
    // that is still sliding must stay where it is, or it lands on another
    drag.current = { el: e.currentTarget, els: [], lefts: [], widths: [], from: i, x0: e.clientX, id: e.pointerId, on: false, to: i, gap: 4, min: 0, max: 0 };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    let dx = e.clientX - d.x0;
    if (!d.on) {
      if (Math.abs(dx) < 4) return;
      const strip = stripRef.current;
      if (!strip) return;
      // a slide still running: its end is the layout the drag works from
      stopSlides(strip);
      d.els = [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
      const R = d.els.map((x) => x.getBoundingClientRect());
      const S = strip.getBoundingClientRect();
      d.lefts = R.map((r) => r.left);
      d.widths = R.map((r) => r.width);
      d.gap = R.length > 1 ? R[1].left - R[0].right : 4;
      d.min = S.left + 2 - R[d.from].left;
      d.max = S.right - 2 - R[d.from].right;
      d.on = true;
      d.el.setPointerCapture(d.id);
      d.el.dataset.lift = "";
      strip.setAttribute("data-sorting", "");
    }
    dx = Math.max(d.min, Math.min(d.max, dx));
    d.el.style.transform = `translateX(${dx}px)`;
    const to = dropIndex(d.lefts, d.widths, d.from, dx);
    d.to = to;
    const w = d.widths[d.from] + d.gap;
    d.els.forEach((el, i) => {
      if (i === d.from) return;
      const s = i > d.from && i <= to ? -w : i < d.from && i >= to ? w : 0;
      el.style.transform = s ? `translateX(${s}px)` : "";
    });
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    drag.current = null;
    if (!d.on) return;
    noClick.current = true;
    window.setTimeout(() => (noClick.current = false), 0);
    // land in the slot: where the tab it took the place of began (or ended)
    const f = d.from;
    const to = d.to;
    const land = to > f ? d.lefts[to] + d.widths[to] - (d.lefts[f] + d.widths[f]) : to < f ? d.lefts[to] - d.lefts[f] : 0;
    delete d.el.dataset.lift;
    d.el.dataset.land = "";
    d.el.style.transform = `translateX(${land}px)`;
    window.setTimeout(() => {
      d.els.forEach((el) => {
        el.style.transform = "";
        delete el.dataset.land;
      });
      stripRef.current?.removeAttribute("data-sorting");
      if (to !== f) onMove(f, to);
    }, 200);
  };

  return (
    <div className="flex min-w-0 flex-1 items-center" data-session-tabs>
      <span aria-hidden className="mr-1.5 h-[18px] w-px shrink-0 bg-border" data-tabs-start />
      <div
        ref={stripRef}
        role="tablist"
        aria-label={t("tabs.label")}
        className="session-tabs flex min-w-0 shrink items-center gap-1 overflow-x-auto px-0.5 py-1"
      >
        {shown.map((id, i) => {
          const s = byId.get(id)!;
          const on = id === front;
          const a = attention?.get(id) ?? IDLE;
          return (
            <ContextMenu key={id} modal={false}>
            <ContextMenuTrigger asChild disabled={!menu}>
            <div
              role="tab"
              aria-selected={on}
              tabIndex={on ? 0 : -1}
              data-tab={id}
              data-tab-front={on || undefined}
              title={sessionTitle(s.title, t)}
              onPointerDown={(e) => down(e, i)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onClick={() => {
                if (!noClick.current && !on) onSelect(id);
              }}
              onAuxClick={(e) => {
                if (e.button === 1) onClose(id);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") onSelect(id);
              }}
              className={cn(
                "session-tab group/tab relative flex h-7 min-w-[46px] select-none items-center gap-[7px] rounded-lg pl-2.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on ? "max-w-[220px] flex-[0_0_auto] pr-1 text-foreground" : "max-w-[180px] flex-[0_1_180px] pr-2 text-muted-foreground hover:pr-[30px] hover:text-foreground"
              )}
            >
              {/* only a state that says something takes room: an idle tab's
                  empty 14 px box read as a gap before its title (owner, 2026-12-07) */}
              {a.state !== "idle" && <RowState attention={a} />}
              {s.forked_from && <ForkMark />}
              <span className="session-tab-title min-w-0 flex-1 overflow-hidden whitespace-nowrap">{forkTitle(s, t)}</span>
              {on && <span ref={menuSlot} className="flex shrink-0 items-center empty:hidden" data-tab-menu />}
              <button
                type="button"
                aria-label={t("tabs.close")}
                title={t("tabs.close")}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(id);
                }}
                className={cn(
                  "grid size-[22px] shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground",
                  !on && "absolute inset-y-0 right-1 my-auto hidden group-hover/tab:grid"
                )}
              >
                <X className="size-3" />
              </button>
            </div>
            </ContextMenuTrigger>
            {menu && (
              <ContextMenuContent className="min-w-52" onKeyDown={menuKeys}>
                {menu(id)}
              </ContextMenuContent>
            )}
            </ContextMenu>
          );
        })}
      </div>
      <button type="button" className={cn(ICON_BTN, "ml-1")} aria-label={t("tabs.new")} title={t("tabs.new")} onClick={onNew} data-testid="tabs-new">
        <Plus />
      </button>
      <div className="h-full min-w-4 flex-1" data-tauri-drag-region />
      <span aria-hidden className="mx-1.5 h-[18px] w-px shrink-0 bg-border" data-tabs-end />
    </div>
  );
}

/** the Web Animation id of a tab's width slide */
const SLIDE = "tab-width";
/** how long a tab's width slides, as the tabs' drag lands (styles.css) */
export const SLIDE_MS = 200;

/** a slide (or a hold) is running on one of the strip's tabs */
function sliding(strip: HTMLElement): boolean {
  for (const el of strip.querySelectorAll<HTMLElement>("[data-tab]")) if (el.getAnimations().some((a) => a.id === SLIDE)) return true;
  return false;
}

/** the slides (and holds) running on the strip's tabs end where they are */
function stopSlides(strip: HTMLElement) {
  for (const el of strip.querySelectorAll<HTMLElement>("[data-tab]")) for (const a of el.getAnimations()) if (a.id === SLIDE) a.cancel();
}

/** Measured on the strip's own layout (no slide running): the front title
 *  fades at its end only when it doesn't fit (its tab is as wide as the
 *  title, so the fade would always eat its last letters), and with `place`
 *  the front tab is scrolled into view at its final width. */
function settle(strip: HTMLElement, place: boolean) {
  const on = strip.querySelector<HTMLElement>("[data-tab-front]");
  if (!on) return;
  const title = on.querySelector<HTMLElement>(".session-tab-title");
  title?.toggleAttribute("data-clip", title.scrollWidth > title.clientWidth + 1);
  if (!place) return;
  const a = on.offsetLeft;
  const b = a + on.offsetWidth;
  if (a < strip.scrollLeft) strip.scrollLeft = a - 2;
  else if (b > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = b - strip.clientWidth + 2;
}

/** keeps each tab at the width it had until the slide takes over (a second
 *  at most, should no frame come) */
function holdWidths(strip: HTMLElement, at: ReadonlyMap<string, number>) {
  for (const el of strip.querySelectorAll<HTMLElement>("[data-tab]")) {
    const w = at.get(el.dataset.tab!);
    if (w === undefined) continue;
    const k = held(w);
    el.animate([k, k], { id: SLIDE, duration: 1000 });
  }
}

/** a tab held to a width: its flex, min and max let go */
const held = (w: number) => ({ width: `${w}px`, flex: "0 0 auto", minWidth: "0px", maxWidth: "none" });

/** each tab's width on screen now, by its session */
function tabWidths(strip: HTMLElement): Map<string, number> {
  const out = new Map<string, number>();
  for (const el of strip.querySelectorAll<HTMLElement>("[data-tab]")) out.set(el.dataset.tab!, el.getBoundingClientRect().width);
  return out;
}

/** Each tab whose width changed slides from the one it had to its new one.
 *  While it runs it is held to that width (its flex, min and max let go), so
 *  a tab leaving the front shrinks from its width instead of jumping to its
 *  new max. A tab that just opened has no width before: it simply appears. */
export function slideWidths(els: HTMLElement[], from: ReadonlyMap<string, number>, to: ReadonlyMap<string, number>): Animation[] {
  const out: Animation[] = [];
  for (const el of els) {
    const a = from.get(el.dataset.tab!);
    const b = to.get(el.dataset.tab!);
    if (a === undefined || b === undefined || Math.abs(a - b) < 1) continue;
    out.push(el.animate([held(a), held(b)], { id: SLIDE, duration: SLIDE_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }));
  }
  return out;
}
