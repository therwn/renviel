// The avatar's greeting on the start view (owner, 2026-12-24, approved draft;
// a card under the starting points before): its face over the greeting, and
// the daily brief (lib/brief.ts builds it) as one quiet line under it that
// opens the list. An optional suggestion like the others (topic "brief"): it
// remembers what the person did with it. A line opens what it counts; nothing
// here sends or changes anything.
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { remember } from "@/lib/agent-memory";
import { faceOf } from "@/lib/my-avatar";
import type { BriefItem, BriefTarget } from "@/lib/brief";
import { AgentAvatar, type AgentState } from "./AgentAvatar";
import { PILL } from "./AgentCard";
import { BRIEF_ICON, useBriefLine } from "./brief-ui";
import { useMyLook } from "./MyAvatar";
import { HeadSnow } from "./SnowCap";

/** the face over the greeting, px */
export const HELLO_SIZE = 52;

/** The person's avatar over the greeting; with the New Year look, snow on its head. */
export function HelloFace({ state }: { state: AgentState }) {
  const look = useMyLook();
  const face = faceOf(look);
  return (
    <span className="lio-hello mb-3.5 flex" data-testid="start-face">
      <AgentAvatar face={face} size={HELLO_SIZE} state={state} still={look.still} dot={false} cap={<HeadSnow shape={face.shape} size={HELLO_SIZE} />} />
    </span>
  );
}

/** "● 5 notifications, first: …" and its list: the most urgent first; "Got
 *  it" hides it until something new arrives, and "Not now" does the same and
 *  counts as turning the suggestion down (three in a row: it waits a while,
 *  like every suggestion). */
export function BriefPill({ items, onOpen, onGotIt, defaultOpen = false }: { items: readonly BriefItem[]; onOpen: (target: BriefTarget) => void; onGotIt: () => void; defaultOpen?: boolean }) {
  const t = useT();
  const line = useBriefLine();
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => remember("brief", "shown"), []);
  const urgent = items[0]?.kind === "waiting";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="brief-pill"
          className="group/pill flex h-8 max-w-full items-center gap-2 rounded-full bg-secondary px-3 text-label transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent"
        >
          <span aria-hidden className={cn("size-[7px] shrink-0 rounded-full", urgent ? "bg-warn-dot" : "bg-muted-foreground")} />
          <span className="min-w-0 truncate">
            {items.length > 1 && <b className="font-semibold">{t("brief.pill.count", { n: items.length })}</b>}
            {items.length > 1 && <span className="text-muted-foreground"> · </span>}
            {items[0] && line(items[0])}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/pill:rotate-180" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent sideOffset={8} aria-label={t("brief.lead")} data-testid="brief-list" className="w-[430px] max-w-[calc(100vw-48px)] rounded-2xl p-1.5">
        <ul className="flex flex-col gap-0.5" data-testid="brief-lines">
          {items.map((it) => {
            const Icon = BRIEF_ICON[it.kind];
            return (
              <li key={it.kind}>
                <button
                  type="button"
                  data-outcome="accepted"
                  data-brief={it.kind}
                  onClick={() => {
                    remember("brief", "accepted");
                    setOpen(false);
                    onOpen(it.target);
                  }}
                  className="group/line flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1 text-left text-body hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="line-clamp-2 min-w-0 flex-1">{line(it)}</span>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/line:opacity-100 group-focus-visible/line:opacity-100" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-1.5 flex items-center gap-1.5 border-t border-border px-1 pb-0.5 pt-2">
          {/* read, not turned down: no outcome, so it never feeds the back-off */}
          <button type="button" data-testid="brief-got-it" onClick={onGotIt} className={PILL.soft}>
            {t("brief.gotIt")}
          </button>
          {/* turned down: hidden the same way, and three in a row wait a while (lib/agent-memory.ts) */}
          <button
            type="button"
            data-outcome="dismissed"
            data-testid="brief-not-now"
            onClick={() => {
              remember("brief", "dismissed");
              onGotIt();
            }}
            className={PILL.quiet}
          >
            {t("brief.notNow")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
