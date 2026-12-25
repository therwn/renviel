import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { Disclosure } from "./AgentCard";

/** "Thought for 8s" for a finished stretch of thinking (null when the
 *  seconds aren't known or under one). */
export function thoughtLabel(seconds: number | null, t: ReturnType<typeof useT>): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 1) return t("chat.reason.thought");
  const s = Math.round(seconds);
  if (s < 60) return t("chat.reason.thoughtFor", { n: s });
  return t("chat.reason.thoughtForMin", { m: Math.floor(s / 60), s: s % 60 });
}

/** A turn's thinking on its own, before its answer: one line ("Thinking…"
 *  while it streams, "Thought for 8s" after), the text behind it. Open while
 *  the model thinks, showing the tail as it grows; it folds once the turn
 *  moves on, unless the person opened or closed it. */
export function ReasoningDisclosure({
  text,
  live = false,
  seconds = null,
  defaultOpen = false,
}: {
  text: string;
  live?: boolean;
  seconds?: number | null;
  /** open even once finished (the transcript's "Thinking" / "Verbose" views) */
  defaultOpen?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(live || defaultOpen);
  const touched = useRef(false);
  const bodyId = useId();
  const tail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!touched.current) setOpen(live || defaultOpen);
  }, [live, defaultOpen]);
  // while it streams the newest words stay in view
  useEffect(() => {
    const el = tail.current;
    if (live && open && el) el.scrollTop = el.scrollHeight;
  }, [text, live, open]);
  const label = live ? t("chat.reason.thinking") : thoughtLabel(seconds, t);
  return (
    <div className="ml-10 flex min-w-0 max-w-[calc(100%_-_2.5rem)] flex-col self-start" data-testid="reasoning">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          touched.current = true;
          setOpen((o) => !o);
        }}
        className="-ml-1.5 flex min-h-6 min-w-0 items-center gap-1.5 self-start rounded-md px-1.5 text-left text-label text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className={cn(live && "working-shimmer")}>{label}</span>
        <ChevronRight className={cn("size-3 shrink-0 transition-transform duration-200", open && "rotate-90")} aria-hidden />
      </button>
      <Disclosure open={open} id={bodyId}>
        <div
          ref={tail}
          className={cn(
            "ml-0.5 mt-0.5 max-w-[42rem] whitespace-pre-wrap border-l border-border pl-3 text-body leading-relaxed text-muted-foreground [overflow-wrap:anywhere]",
            live ? "max-h-32 overflow-hidden" : "max-h-80 overflow-y-auto"
          )}
        >
          {text}
        </div>
      </Disclosure>
    </div>
  );
}
