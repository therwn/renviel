// What fills the context, in the panel the context ring opens: a bar in pieces
// and one row per part, largest first, the free space last. A row that is made
// of something opens in place (one at a time, so the panel stays short). The
// numbers and words are lib/context-breakdown.ts. The colours name parts, they
// are no progress: messages in blue, everything else in greys.
import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { partShare, shortTokens, type BreakdownView, type PartTone } from "@/lib/context-breakdown";

const grey = (n: number) => `color-mix(in oklab, var(--foreground) ${n}%, transparent)`;
const TONE_FILL: Record<PartTone, string> = {
  messages: "var(--ring)",
  mcp: grey(62),
  system: grey(42),
  quiet: grey(26),
  buffer: grey(16),
  free: grey(9),
};

const LINE = "flex min-h-7 w-full items-center gap-2 rounded-md px-1.5 text-label";

export function ContextBreakdown({
  view,
  window,
  onToggle,
  onManage,
}: {
  view: BreakdownView;
  window: number;
  /** right before a row opens or closes */
  onToggle?: () => void;
  onManage?: (page: "mcp" | "skills") => void;
}) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState<string | null>(null);
  const pct = (n: number) => t("chat.quota.percent", { n: partShare(n, window) });
  const cells = (tone: PartTone, name: string, tokens: number, chevron?: boolean) => (
    <>
      <span aria-hidden className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: TONE_FILL[tone] }} />
      <span className="min-w-0 flex-1 truncate text-left">{name}</span>
      <span className="tabular-nums text-muted-foreground">{shortTokens(tokens)}</span>
      <span className="w-11 text-right tabular-nums">{pct(tokens)}</span>
      {chevron === undefined ? (
        <span aria-hidden className="size-3 shrink-0" />
      ) : (
        <ChevronRight aria-hidden className={cn("size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", chevron && "rotate-90")} />
      )}
    </>
  );
  return (
    <div data-context-breakdown>
      <div aria-hidden className="mt-2.5 flex h-[7px] gap-0.5 overflow-hidden rounded-full">
        {[
          ...view.used.map((r) => ({ key: r.id, tone: r.tone, n: r.tokens })),
          { key: "free", tone: "free" as const, n: view.free },
          { key: "buffer", tone: "buffer" as const, n: view.buffer },
        ]
          .filter((p) => p.n > 0)
          .map((p) => (
            <span key={p.key} className="min-w-0.5" style={{ flex: `${p.n} 1 0px`, backgroundColor: TONE_FILL[p.tone] }} />
          ))}
      </div>
      <ul className="-mx-1.5 mt-2">
        {view.used.map((r, i) => {
          const manage = r.manage && onManage ? r.manage : null;
          if (!r.items.length && !manage) {
            return (
              <li key={r.id} className={LINE}>
                {cells(r.tone, r.name, r.tokens)}
              </li>
            );
          }
          const on = open === r.id;
          const inside = `${id}-${i}`;
          return (
            <li key={r.id}>
              <button
                type="button"
                aria-expanded={on}
                aria-controls={on ? inside : undefined}
                onClick={() => {
                  onToggle?.();
                  setOpen(on ? null : r.id);
                }}
                className={cn(LINE, "transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")}
              >
                {cells(r.tone, r.name, r.tokens, on)}
              </button>
              {on && (
                <div id={inside} className="pb-1.5 pl-[1.375rem] pr-1.5 text-caption text-muted-foreground">
                  <ul>
                    {r.items.map((x) => (
                      <li key={x.key} title={x.title} className="flex min-h-6 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{x.name}</span>
                        <span className="tabular-nums">{shortTokens(x.tokens)}</span>
                        <span aria-hidden className="w-[4rem] shrink-0" />
                      </li>
                    ))}
                    {r.more && (
                      <li className="flex min-h-6 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{t("chat.ring.more", { n: r.more.n })}</span>
                        <span className="tabular-nums">{shortTokens(r.more.tokens)}</span>
                        <span aria-hidden className="w-[4rem] shrink-0" />
                      </li>
                    )}
                  </ul>
                  {manage && (
                    <button
                      type="button"
                      onClick={() => onManage?.(manage)}
                      className="mt-0.5 rounded-sm py-0.5 text-foreground underline underline-offset-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {t(manage === "mcp" ? "chat.ring.manageMcp" : "chat.ring.manageSkills")}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {view.buffer > 0 && <li className={LINE}>{cells("buffer", t("chat.ring.part.buffer"), view.buffer)}</li>}
        <li className={cn(LINE, "text-muted-foreground")}>{cells("free", t("chat.ring.part.free"), view.free)}</li>
      </ul>
      {view.deferred > 0 && (
        <p className="mt-1 text-caption leading-snug text-muted-foreground">{t("chat.ring.deferred", { n: shortTokens(view.deferred) })}</p>
      )}
    </div>
  );
}
