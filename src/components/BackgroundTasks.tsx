import { clockText } from "@/lib/locale-number";
import { useEffect, useState } from "react";
import { Check, CircleX, Layers, Loader2, Square } from "lucide-react";
import type { BackgroundTask } from "../api";
import { useT } from "../i18n";
import { PANEL } from "./AgentCard";

/** "12s", "3m 05s" */
export function taskElapsed(from: number, to: number): string {
  const s = Math.max(0, Math.floor((to - from) / 1000));
  return clockText(s);
}

/** The running turn's background work in the chat (Claude Code: a command
 *  started with `run_in_background`, a watch): what each is, whether it still
 *  runs, how long. It is the work that keeps the CLI open after the model
 *  answered — the working line says so too. Live only: it goes with the turn. */
export function BackgroundTasks({ items }: { items: BackgroundTask[] }) {
  const t = useT();
  const running = items.some((x) => x.status === "running");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [running]);
  if (!items.length) return null;
  const done = items.filter((x) => x.status !== "running").length;
  return (
    <div
      className={PANEL}
      role="group"
      aria-label={t("chat.tasks.title")}
      data-background-tasks
    >
      <div className="flex items-center gap-2 text-label text-muted-foreground">
        <Layers className="size-3.5 shrink-0" aria-hidden />
        <span className="font-medium text-foreground">{t("chat.tasks.title")}</span>
        <span>{t("chat.plan.progress", { done, total: items.length })}</span>
      </div>
      <ul className="mt-1.5 space-y-1.5">
        {items.map((x) => (
          <li
            key={x.id}
            className="flex items-start gap-2 text-body leading-snug"
            title={x.output_file ? t("chat.tasks.output", { path: x.output_file }) : undefined}
          >
            <span className="mt-0.5 shrink-0">
              {x.status === "running" ? (
                <Loader2 className="size-3.5 animate-spin text-foreground" aria-label={t("chat.tool.running")} />
              ) : x.status === "completed" ? (
                <Check className="plan-tick size-3.5 text-ok" aria-label={t("chat.tool.ok")} />
              ) : x.status === "stopped" ? (
                <Square className="size-3 fill-current text-muted-foreground" aria-label={t("chat.tasks.stopped")} />
              ) : (
                <CircleX className="size-3.5 text-destructive" aria-label={t("chat.tool.failed")} />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{x.description || x.kind || x.id}</span>
              {x.status !== "running" && x.summary && (
                <span className="block truncate text-caption text-muted-foreground">{x.summary}</span>
              )}
            </span>
            <span className="mt-px shrink-0 tabular-nums text-caption text-muted-foreground">
              {taskElapsed(x.started, x.ended ?? now)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
