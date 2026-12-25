// The avatar's balloon beside its face in the rail (lib/lio-notice.ts has the
// rules): what a session that isn't on screen asks, Open and Later, and the
// brief's other lines behind "more". It never takes the focus and closes
// nothing else: Esc folds it only from inside it.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import type { BriefItem, BriefTarget } from "@/lib/brief";
import { BALLOON_MS, type LioNotice } from "@/lib/lio-notice";
import { isFront, watchFront } from "@/lib/window-front";
import { PILL } from "./AgentCard";
import { BRIEF_ICON, useBriefLine } from "./brief-ui";
import { FlyoutRow } from "./RailFlyout";
import { SnowCap } from "./SnowCap";

/** its fold's own motion (styles.css `lio-out`) */
const OUT_MS = 160;

export function LioBalloon({
  notice,
  title,
  face,
  more,
  onOpen,
  onLater,
  onBriefOpen,
}: {
  notice: LioNotice;
  /** the session's title */
  title: string;
  /** the face it speaks from */
  face: RefObject<HTMLElement | null>;
  /** the brief's other lines */
  more: readonly BriefItem[];
  onOpen: () => void;
  onLater: () => void;
  onBriefOpen?: (target: BriefTarget) => void;
}) {
  const t = useT();
  const line = useBriefLine();
  const [at, setAt] = useState<{ left: number; bottom: number } | null>(null);
  const [open, setOpen] = useState(false);
  // pointed at, or the keyboard is in it: either holds it open
  const [over, setOver] = useState(false);
  const [within, setWithin] = useState(false);
  const held = over || within;
  const rootRef = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [front, setFront] = useState(isFront);
  const laterRef = useRef(onLater);
  laterRef.current = onLater;

  useLayoutEffect(() => {
    const place = () => {
      const r = face.current?.getBoundingClientRect();
      if (r) setAt({ left: r.right + 13, bottom: Math.max(12, window.innerHeight - r.bottom - 8) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [face]);
  useEffect(() => watchFront(() => setFront(isFront())), []);

  // a new request starts over: closed, in full time
  useEffect(() => {
    setOpen(false);
    setLeaving(false);
  }, [notice]);
  // it waits while someone reads it, and while nobody is at the window
  useEffect(() => {
    if (held || open || !front || leaving) return;
    const id = window.setTimeout(() => setLeaving(true), BALLOON_MS);
    return () => window.clearTimeout(id);
  }, [notice, held, open, front, leaving]);
  useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(() => {
      // the keyboard was in it: it goes back to the face, not to nowhere
      if (rootRef.current?.contains(document.activeElement)) face.current?.focus();
      laterRef.current();
    }, OUT_MS);
    return () => window.clearTimeout(id);
  }, [leaving, face]);

  if (!at) return null;
  return createPortal(
    <div
      ref={rootRef}
      data-lio-balloon
      data-testid="lio-balloon"
      data-leaving={leaving || undefined}
      className="lio-balloon fixed z-40 w-[356px] max-w-[calc(100vw-84px)]"
      style={at}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onFocus={() => setWithin(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setWithin(false)}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        setLeaving(true);
      }}
    >
      <div className="relative rounded-2xl border border-border bg-card shadow-xl">
        <SnowCap most={9} seed={4} />
        <span aria-hidden className="absolute -left-[6px] bottom-5 size-[11px] rotate-45 border-b border-l border-border bg-card" />
        <div className="px-4 pb-3 pt-3.5">
          <div role="status">
            <p className="line-clamp-2 text-body font-semibold leading-snug" data-testid="lio-title">
              {t(notice.kind === "question" ? "lio.asks" : "lio.waits", { title })}
            </p>
            {notice.detail && <p className="mt-0.5 truncate text-label text-muted-foreground">{notice.detail}</p>}
          </div>
          <div className="mt-3 flex items-center gap-1">
            <button type="button" data-testid="lio-open" onClick={onOpen} className={PILL.primary}>
              {t("ws.approval.open")}
            </button>
            <button type="button" data-testid="lio-later" onClick={() => setLeaving(true)} className={PILL.quiet}>
              {t("lio.later")}
            </button>
            {more.length > 0 && onBriefOpen && (
              <button
                type="button"
                data-testid="lio-more"
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
                className="-mr-1.5 ml-auto flex h-7 items-center gap-1 rounded-full px-2 text-label text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t(more.length === 1 ? "lio.more.one" : "lio.more.many", { n: more.length })}
                <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
              </button>
            )}
          </div>
        </div>
        {open && onBriefOpen && (
          <div className="max-h-[min(320px,50vh)] overflow-y-auto border-t border-border p-1.5" data-testid="lio-rows">
            {more.map((it) => {
              const Icon = BRIEF_ICON[it.kind];
              return <FlyoutRow key={it.kind} testId="lio-row" wrap icon={<Icon />} title={line(it)} onClick={() => onBriefOpen(it.target)} />;
            })}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
