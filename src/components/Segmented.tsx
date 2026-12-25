import { useRef, type KeyboardEvent } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The one segmented control for "pick one of a few" (Settings → density and
 *  chat width, the Usage page's metric and order, the Automations page's
 *  tabs): a radiogroup whose chosen option is the one Tab reaches; ← → ↑ ↓
 *  move the choice and the focus with it, Home / End go to the ends. Before
 *  it, five hand-made copies differed in radius, height and selected look,
 *  and none took the arrow keys. */
export function Segmented<V extends string | number>({
  value,
  options,
  onChange,
  label,
  size = "md",
  stretch = false,
  className,
}: {
  value: V;
  options: { v: V; l: string; icon?: LucideIcon; n?: number }[];
  onChange: (v: V) => void;
  label: string;
  size?: "sm" | "md";
  /** the options share the row's whole width */
  stretch?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chosen = options.findIndex((o) => o.v === value);
  const move = (e: KeyboardEvent) => {
    const n = options.length;
    const from = chosen < 0 ? 0 : chosen;
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : step ? (from + step + n) % n : -1;
    if (to < 0 || !n) return;
    e.preventDefault();
    onChange(options[to].v);
    box.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus();
  };
  return (
    <div
      ref={box}
      role="radiogroup"
      aria-label={label}
      onKeyDown={move}
      className={cn("flex gap-0.5 rounded-lg border border-border bg-background/40 p-0.5", stretch && "w-full", className)}
    >
      {options.map((o, i) => {
        const on = o.v === value;
        return (
          <button
            key={String(o.v)}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (chosen < 0 && i === 0) ? 0 : -1}
            onClick={() => onChange(o.v)}
            className={cn(
              "flex items-center gap-1.5 whitespace-nowrap rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              // on the height scale with its frame (1 px border + 2 px padding
              // each side): md is a 32 px control, sm a 28 px one (owner,
              // 2026-12-01: it was 34 beside 28 px chips and 32 px fields)
              size === "sm" ? "h-5.5 px-2 text-caption" : "h-6.5 px-2.5 text-label",
              stretch && "flex-1 justify-center",
              on ? "bg-accent font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {o.icon && <o.icon className="size-3.5 shrink-0" aria-hidden />}
            {o.l}
            {o.n !== undefined && <span className="text-caption tabular-nums text-muted-foreground">{o.n}</span>}
          </button>
        );
      })}
    </div>
  );
}
