import { useEffect, type ReactNode, type RefObject } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** The pieces the agent-facing cards share (approval, question) and the
 *  collapsible under the sources: a disclosure that animates its height
 *  with a grid-row transition and leaves the tab order and the
 *  accessibility tree while closed (`visibility`, delayed past the close
 *  transition so it can still play). */
export function Disclosure({
  open,
  id,
  children,
  className,
}: {
  open: boolean;
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      id={id}
      aria-hidden={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        className
      )}
      style={{
        visibility: open ? "visible" : "hidden",
        transition: `grid-template-rows 200ms ease-out, opacity 200ms ease-out, visibility 0s linear ${open ? "0s" : "200ms"}`,
      }}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/** What Esc in the message box does while a card waits: the caret stays there
 *  after a send, and the card says "Esc to deny / skip" (Chat holds the ref). */
export type CardEsc = RefObject<(() => void) | null>;

/** The card on screen puts its Deny / Skip into `esc`, and takes it back when it goes. */
export function useCardEsc(esc: CardEsc | undefined, act: () => void) {
  useEffect(() => {
    if (!esc) return;
    esc.current = act;
    return () => {
      if (esc.current === act) esc.current = null;
    };
  });
}

/** A chevron that turns over when its disclosure opens. */
export function Chevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <ChevronDown
      aria-hidden
      className={cn("shrink-0 transition-transform duration-200", open && "rotate-180", className)}
    />
  );
}

/** a status's dot: amber waits on the person, red failed, green is done */
const DOTS = {
  amber: "bg-warn-dot",
  red: "bg-destructive",
  green: "bg-ok",
  neutral: "bg-muted-foreground/60",
} as const;
export type StatusTone = keyof typeof DOTS;

/** A card's status ("Approval required", "Sending…"): a small dot in the
 *  tone, the word in the quiet text colour (owner, 2026-12-22: the tinted
 *  pills, tiles and card fills read as alerts). The dot is the only colour a
 *  card has; while it is busy a spinner takes its place. */
export function StatusBadge({
  tone = "amber",
  busy,
  children,
}: {
  tone?: StatusTone;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-caption leading-snug text-muted-foreground">
      {busy ? (
        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
      ) : (
        <span className={cn("size-1.5 shrink-0 rounded-full", DOTS[tone])} aria-hidden />
      )}
      {children}
    </span>
  );
}

/** Every card in the transcript (approval, question, error, the agents'
 *  suggestions — 2026-10-18: cards were wider than what they held)
 *  shares one width rule and one surface: it starts where an agent's text
 *  starts (ml-10, past the avatar), is as wide as its content needs, never
 *  narrower than 20rem nor wider than 42rem or the column. */
export const CARD_W =
  "ml-10 w-fit min-w-[min(calc(100%_-_2.5rem),20rem)] max-w-[min(calc(100%_-_2.5rem),42rem)] self-start";
/** Cards of one turn that follow each other (two deploys…) share the widest
 *  one's width, so their right edges line up:
 *  the stack takes CARD_W's place and width rule (a grid as wide as its
 *  widest card), each card in it `CARD_IN_STACK` (stretched to the grid). */
export const CARD_STACK =
  "ml-10 grid w-fit min-w-[min(calc(100%_-_2.5rem),20rem)] max-w-[min(calc(100%_-_2.5rem),42rem)] gap-2 self-start";
export const CARD_IN_STACK = "w-full min-w-0";
export const CARD_SURFACE =
  "overflow-hidden rounded-2xl border border-border bg-card text-body shadow-[0_1px_2px_rgb(0_0_0/0.05)]";
/** the progress panels in a turn (plan, subagents, background tasks): the same
 *  left edge as the cards, the column's width up to 42rem */
export const PANEL =
  "ml-10 w-full max-w-[min(calc(100%_-_2.5rem),42rem)] self-start rounded-xl border border-border bg-muted/20 px-3 py-2";
/** an answer in a card (a second opinion): an agent message's width */
export const ANSWER_W = "ml-10 w-full max-w-[calc(92%_-_2.5rem)] self-start";
/** A card's edge is 16px on every side (owner, 2026-10-25: "Allow once" sat
 *  16px from the left edge and 10px from the bottom): the header's top, the
 *  footer all round, the sides of everything in between. */
export const CARD_HEAD = "px-4 pb-3 pt-4";
/** the footer row: actions at the left, a hint at the right */
export const CARD_FOOT = "flex flex-wrap items-center gap-1.5 border-t border-border bg-foreground/[0.02] p-4";
/** the footer's buttons (one that can't be pressed yet is the soft pill, not a
 *  half-lit slab, the heaviest shape on the card): the one to press, a second choice, a quiet way out */
export const PILL = {
  primary:
    "inline-flex h-8 items-center gap-1.5 rounded-full bg-foreground px-3.5 text-label font-medium text-background transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:bg-secondary disabled:text-muted-foreground disabled:active:scale-100",
  soft: "inline-flex h-8 items-center gap-1.5 rounded-full bg-secondary px-3.5 text-label font-medium transition-[transform,background-color] hover:bg-accent active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
  quiet:
    "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-label text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
} as const;
/** a status line over the composer (a workflow, a goal loop, a switch, a gone
 *  account): the icon carries the tone, no fill or stroke (owner, 2026-10-25:
 *  tinted boxes read as alerts competing with the cards) */
export const STATUS_LINE = "mb-1.5 flex items-center gap-2 px-4 py-1 text-label";
/** what runs, changes or went wrong: always shown, in a box inside the card */
export const CARD_INSET = "rounded-xl border border-border bg-background/60 px-3 py-2.5";

/** a card's icon: a round tile in the app's own tones, whatever happened (the
 *  status beside the title says it) */
export const CARD_TILE =
  "grid size-7 shrink-0 place-items-center rounded-full bg-foreground/[0.06] text-muted-foreground [&>svg]:size-4";

/** The card's header row: an icon in a round tile, the title, an optional
 *  monospace line and a description under it, the status at the right. */
export function CardHeader({
  icon,
  title,
  sub,
  desc,
  badge,
  id,
}: {
  icon: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  desc?: ReactNode;
  badge?: ReactNode;
  id?: string;
}) {
  return (
    // a title alone sits on the icon's centre line; with words under it, at the top
    <div className={cn("flex gap-3", sub || desc ? "items-start" : "items-center")}>
      <span className={cn(CARD_TILE, (sub || desc) && "mt-0.5")}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div id={id} className="text-body font-semibold leading-snug">
          {title}
        </div>
        {sub && <div className="mt-0.5 truncate text-label text-muted-foreground">{sub}</div>}
        {desc && <div className="mt-1.5 text-body leading-relaxed text-foreground/80 [overflow-wrap:anywhere]">{desc}</div>}
      </div>
      {badge && <span className="flex shrink-0 items-center gap-1.5">{badge}</span>}
    </div>
  );
}

/** "2/3" beside a card's status when several wait */
export function CardCount({ at, of }: { at: number; of: number }) {
  if (of <= 1) return null;
  return (
    <span className="rounded-full bg-foreground/10 px-1.5 py-0.5 text-caption font-medium leading-none tabular-nums text-muted-foreground">
      {at}/{of}
    </span>
  );
}
