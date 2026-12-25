import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Check, ChevronRight, CircleAlert, Loader2 } from "lucide-react";
import { parseTable, tableChartCode } from "@/lib/table-chart";
import { cn } from "@/lib/utils";
import { useT } from "../i18n";
import { fmtToolDuration, type ToolView } from "@/lib/tool-result";

/** A tool call's outcome beside its row: a spinner while it runs, a tick or
 *  a cross once the CLI said how it went, the exit code of a failed command
 *  and the duration when reported. Shape AND colour, plus a label for
 *  screen readers. */
export function ToolBadge({ view }: { view: ToolView }) {
  const t = useT();
  if (!view.status) return null;
  const label =
    view.status === "running"
      ? t("chat.tool.running")
      : view.status === "ok"
        ? t("chat.tool.ok")
        : view.exit_code != null
          ? t("chat.tool.exit", { n: view.exit_code })
          : t("chat.tool.failed");
  return (
    <span className="ml-1 flex shrink-0 items-center gap-1 font-sans text-caption tabular-nums" aria-label={label} title={label}>
      {view.status === "running" ? (
        <Loader2 className="size-3 animate-spin text-muted-foreground" aria-hidden />
      ) : view.status === "ok" ? (
        // the check draws itself once (styles.css .check-draw)
        <Check className="check-draw size-3 text-ok" aria-hidden />
      ) : (
        <CircleAlert className="size-3 text-destructive" aria-hidden />
      )}
      {view.status === "failed" && view.exit_code != null && (
        <span className="text-destructive">{view.exit_code}</span>
      )}
      {view.duration_ms != null && view.status !== "running" && (
        <span className="text-muted-foreground">{fmtToolDuration(view.duration_ms)}</span>
      )}
    </span>
  );
}

/** Where a chart of a tool's table output goes (the chat: a visual of its
 *  own in a dialog). Without one, no chart button. */
export const TableChartContext = createContext<((code: string) => void) | null>(null);

/** What a tool printed, terminal-style: open while it runs (following the
 *  newest line), closed once it succeeded, left open when it failed — unless
 *  the person opened or closed it themselves. */
export function ToolOutput({ view }: { view: ToolView }) {
  const t = useT();
  const running = view.status === "running";
  // a failure's output is what the person wants to read: it stays open
  const shown = running || view.status === "failed";
  const [open, setOpen] = useState(shown);
  const touched = useRef(false);
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!touched.current) setOpen(shown);
  }, [shown]);
  useEffect(() => {
    const el = pre.current;
    if (el && running) el.scrollTop = el.scrollHeight;
  }, [view.output, running, open]);
  // a finished output that is a table with numbers: Renviel draws it itself
  const chart = useContext(TableChartContext);
  const table = useMemo(() => (chart && !running ? parseTable(view.output) : null), [chart, running, view.output]);
  if (!view.output) return null;
  const lines = view.output.replace(/\n$/, "").split("\n").length;
  return (
    <div className="mt-1 min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          touched.current = true;
          setOpen((o) => !o);
        }}
        className="flex items-center gap-1 rounded px-1 py-0.5 text-caption text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden />
        {t("chat.tool.output", { n: lines })}
      </button>
      {table && chart && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            chart(tableChartCode(table));
          }}
          className="ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-caption text-muted-foreground hover:text-foreground"
        >
          <BarChart3 className="size-3" aria-hidden />
          {t("chat.tool.chart")}
        </button>
      )}
      {open && (
        <pre
          ref={pre}
          className={cn(
            "m-0 mt-0.5 max-h-60 overflow-auto rounded-md border border-border/60 bg-background px-2.5 py-1.5 font-sans text-label leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]",
            view.status === "failed" ? "text-destructive" : "text-foreground/80"
          )}
        >
          {view.output}
        </pre>
      )}
    </div>
  );
}
