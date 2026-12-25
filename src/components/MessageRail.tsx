import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMsg } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { railFit, railPreview, railWindow, tickWidth } from "@/lib/message-rail";

/** The conversation's requests as ticks at the transcript pane's left edge
 *  (8px from the sidebar), centred vertically (the right edge holds the window's own handles and the
 *  scrollbar). The one in view is the longest and the rest taper off from
 *  it; hovering or focusing a tick shows the request and the start of its
 *  answer to its right, a click takes the transcript there (the last tick =
 *  back to the live edge). Drawn only when the transcript overflows and
 *  holds more than one request. It stays at the pane's edge whatever the
 *  column's width; where the column fills the pane it sits inside the
 *  content's own 32px padding (Chat.tsx), 12px clear of the messages. */
export function MessageRail({
  msgs,
  requests,
  active,
  onSelect,
}: {
  msgs: ChatMsg[];
  /** indexes of the person's requests in `msgs` */
  requests: number[];
  /** the request in view (an index in `msgs`) */
  active: number;
  /** a request's index in `msgs`, and whether it is the last one */
  onSelect: (idx: number, last: boolean) => void;
}) {
  const t = useT();
  const activePos = Math.max(0, requests.indexOf(active));
  // as many ticks as the pane has room for (it changes with the window)
  const nav = useRef<HTMLElement>(null);
  const [fit, setFit] = useState(() => railFit(0));
  useEffect(() => {
    const pane = nav.current?.parentElement;
    if (!pane) return;
    const measure = () => setFit(railFit(pane.clientHeight));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(pane);
    return () => ro.disconnect();
  }, []);
  const { start, end } = railWindow(requests.length, activePos, fit);
  const shown = requests.slice(start, end);
  const previews = useMemo(() => shown.map((i) => railPreview(msgs, i)), [msgs, start, end, requests]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <nav
      ref={nav}
      aria-label={t("chat.rail.aria")}
      // under the column's own width (max-w-4xl) the column fills the pane and
      // the ticks would sit on the messages (owner, 2026-11-30): no rail then
      className="absolute inset-y-0 left-2 z-10 my-auto flex h-fit max-h-[min(70%,24rem)] flex-col items-start gap-0 overflow-visible @max-4xl/chat:hidden"
    >
      {shown.map((idx, i) => {
        const pos = start + i;
        const isActive = idx === active || (active < 0 && pos === 0);
        const w = tickWidth(Math.abs(pos - activePos));
        const p = previews[i];
        return (
          <div key={idx} className="group/tick relative">
            {/* an 8px row (RAIL_PITCH) that takes its own clicks, 24px wide and
                out to the pane's edge; the ends reach 8px further, so the
                rail has no dead strip */}
            <button
              type="button"
              aria-label={t("chat.rail.go", { n: pos + 1, m: requests.length, title: p.title })}
              aria-current={isActive ? "true" : undefined}
              onClick={() => onSelect(idx, pos === requests.length - 1)}
              className={cn(
                "relative flex h-2 w-6 items-center justify-start rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 after:absolute after:inset-y-0 after:-left-2 after:right-0 after:content-['']",
                i === 0 && "after:-top-2",
                i === shown.length - 1 && "after:-bottom-2"
              )}
            >
              {/* the width comes from a variable, so the hover / focus rule can
                  override it (an inline `width` would always win) */}
              <span
                className={cn(
                  "block h-[2px] w-(--tw) rounded-full transition-[width,height,background-color] duration-150",
                  "group-hover/tick:h-[3px] group-hover/tick:w-4 group-has-[:focus-visible]/tick:w-4",
                  isActive ? "bg-foreground" : "bg-muted-foreground/40 group-hover/tick:bg-foreground"
                )}
                style={{ "--tw": `${w}px` } as React.CSSProperties}
              />
            </button>
            {/* centred on the tick by a flex row, not a -50% translate: the
                card's height is fractional and a half of it put the text
                between device pixels, blurred (as the dialogs were) */}
            <div className="pointer-events-none absolute inset-y-0 left-full z-20 ml-2 flex items-center">
              <div
                role="tooltip"
                className="invisible w-64 shrink-0 -translate-x-1 rounded-xl border border-border bg-popover p-2.5 text-left opacity-0 shadow-lg transition-[opacity,transform] duration-150 group-has-[:focus-visible]/tick:visible group-has-[:focus-visible]/tick:translate-x-0 group-has-[:focus-visible]/tick:opacity-100 group-hover/tick:visible group-hover/tick:translate-x-0 group-hover/tick:opacity-100"
              >
                <div className="line-clamp-2 text-label font-medium leading-snug">{p.title}</div>
                {p.excerpt && (
                  <div className="mt-1 line-clamp-3 text-label leading-snug text-muted-foreground">{p.excerpt}</div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </nav>
  );
}
