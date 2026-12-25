import { useEffect, useRef, useState, type ReactNode } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

// A rail icon's contents on hover (2026-11-27: Home shows the sessions, the
// other icons what they hold):
// pointing at the icon a moment opens a panel to its right; leaving both the
// icon and the panel closes it, so the pointer can travel into it. A click on
// the icon still does what the icon does; the panel takes no focus (the
// keyboard reaches the same things through the icon itself and ⌘K).
// `children` gets `close`, for a row that acts.

/** how long the pointer rests on the icon before the panel opens, and how
 *  long it may be away from both before it closes */
export const FLYOUT_OPEN_MS = 220;
export const FLYOUT_CLOSE_MS = 180;

export function RailFlyout({
  trigger,
  children,
  width = 300,
  testId,
  disabled = false,
  onOpen,
}: {
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  /** the widest it gets: it hugs what it holds */
  width?: number;
  testId?: string;
  /** what it would show is on screen already (Home's sessions beside an open list, Settings' pages in Settings) */
  disabled?: boolean;
  /** it opened */
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  // as it is when the panel would open, not when the pointer came
  const off = useRef(disabled);
  off.current = disabled;
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const at = (ms: number, to: boolean) => {
    window.clearTimeout(timer.current);
    if (to && disabled) return;
    timer.current = window.setTimeout(() => {
      if (to && off.current) return;
      setOpen(to);
      if (to) onOpen?.();
    }, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={(o) => !o && close()}>
      <PopoverAnchor asChild>
        <div
          className="flex w-full justify-center"
          onPointerEnter={(e) => e.pointerType === "mouse" && at(FLYOUT_OPEN_MS, true)}
          onPointerLeave={(e) => e.pointerType === "mouse" && at(FLYOUT_CLOSE_MS, false)}
          // the icon's own click closes it (the page it opens is on screen)
          onClickCapture={close}
        >
          {trigger}
        </div>
      </PopoverAnchor>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={10}
        data-testid={testId}
        // as wide as what it holds (owner, 2026-11-30), `width` at most
        className="max-h-[min(560px,calc(100vh-24px))] w-max min-w-[200px] overflow-y-auto p-0"
        style={{ maxWidth: width }}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onPointerEnter={() => window.clearTimeout(timer.current)}
        onPointerLeave={() => at(FLYOUT_CLOSE_MS, false)}
      >
        {children(close)}
      </PopoverContent>
    </Popover>
  );
}

/** a flyout's heading row: its name, and an action on the right */
export function FlyoutHead({ title, action }: { title: ReactNode; action?: ReactNode }) {
  return (
    // px-4 = the rows' own edge (the list's p-1.5 + a row's px-2.5): the name
    // starts where every row does
    <div className="sticky top-0 z-[1] flex h-10 items-center justify-between gap-2 border-b border-border bg-popover pl-4 pr-2">
      <span className="truncate text-body font-semibold">{title}</span>
      {action}
    </div>
  );
}

/** one row of a flyout: an icon or mark, a line, a quiet second line, a value */
export function FlyoutRow({
  icon,
  title,
  sub,
  aside,
  onClick,
  testId,
  wrap = false,
}: {
  icon?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  aside?: ReactNode;
  onClick?: () => void;
  testId?: string;
  /** a sentence: two lines rather than losing its end */
  wrap?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {icon && <span className="grid size-4 shrink-0 place-items-center text-muted-foreground [&_svg]:size-4">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className={cn("text-body", wrap ? "line-clamp-2" : "block truncate")}>{title}</span>
        {sub && <span className="block truncate text-label text-muted-foreground">{sub}</span>}
      </span>
      {aside && <span className="shrink-0 text-label text-muted-foreground tabular-nums">{aside}</span>}
    </button>
  );
}

/** A count on a rail icon's corner, smaller than the 17 px icon it marks
 *  (owner, 2026-12-01: the 16 px badge read as big as the icon): 14 px, cut
 *  out of it by a ring in the rail's colour. */
export function RailCount({ n, face = false }: { n: number; /** on a face: further out, clear of its eyes */ face?: boolean }) {
  return (
    <span aria-hidden data-rail-count className={cn("absolute grid h-3.5 min-w-3.5 place-items-center rounded-full bg-foreground px-[3px] text-caption font-medium leading-none tabular-nums text-background ring-2 ring-sidebar", face ? "-right-0.5 -top-0.5" : "right-0.5 top-0.5")}>
      {n}
    </span>
  );
}
