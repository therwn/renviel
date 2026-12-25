import { useState } from "react";
import { Check, CircleAlert, CircleDashed, CircleX, ExternalLink, ListChecks, Loader2, Minus, SkipForward, Square } from "lucide-react";
import { api } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { NoteLine } from "./NoteLine";
import { reasonKey, type AutomationRun } from "@/lib/automations";
import type { IssueQueueController } from "@/lib/use-issue-queue";
import {
  checkMetaLabel,
  countsOf,
  endLine,
  issueMetaOf,
  runningNumbers,
  summaryLine,
  type CheckMeta,
  type ItemStatus,
} from "@/lib/issue-queue";

// The queue's card at the top of the Tasks panel's automations area: where it
// is ("3 of 8 · running #14 · 2 finished · 1 failed"), each issue's state, Stop,
// and, once it ends, how it went with a way to put the card away. The results
// themselves are inbox rows (AutomationsSection): `IssueRunExtras` adds an
// issue's address and the check's verdict to such a row.

const ICON: Record<ItemStatus, typeof Check> = {
  waiting: CircleDashed,
  starting: Loader2,
  running: Loader2,
  finished: Check,
  failed: CircleX,
  limit: CircleAlert,
  stopped: Square,
  skipped: SkipForward,
  unstarted: Minus,
};

const TONE: Record<ItemStatus, string> = {
  waiting: "text-muted-foreground",
  starting: "text-ring",
  running: "text-foreground",
  finished: "text-ok",
  failed: "text-destructive",
  limit: "text-warn",
  stopped: "text-muted-foreground",
  skipped: "text-muted-foreground",
  unstarted: "text-muted-foreground",
};

const BTN = "flex h-6 items-center gap-1 rounded-md border border-border px-2 text-caption font-medium hover:bg-accent disabled:opacity-40";
const LINK = "inline-flex items-center gap-1 text-caption text-muted-foreground underline-offset-2 hover:text-foreground hover:underline";
const FIRST_ROWS = 6;

export function IssueQueueSection({ ctl }: { ctl: IssueQueueController }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const q = ctl.queue;
  if (!q) return null;
  const over = !!q.ended;
  const c = countsOf(q);
  const running = runningNumbers(q);
  const stopping = !over && q.halt === "stopped";
  const live = [t("iq.progress.of", { done: c.done, total: c.total }), running.length ? t("iq.progress.running", { list: running.map((n) => `#${n}`).join(", ") }) : "", summaryLine(q, t)]
    .filter(Boolean)
    .join(" · ");
  const shown = all ? q.items : q.items.slice(0, FIRST_ROWS);
  const runs = ctl.automations.state.runs;

  return (
    <section className="border-b border-border px-3 py-2.5" data-testid="issue-queue" data-state={over ? "ended" : stopping ? "stopping" : "running"}>
      <div className="mb-1.5 flex items-center gap-1.5 text-caption font-medium text-muted-foreground">
        <ListChecks className="size-3.5 shrink-0" />
        <span className="flex-1 truncate">{t("iq.title")}</span>
        {over ? (
          <button type="button" className={BTN} onClick={ctl.dismiss} data-testid="issue-queue-dismiss">
            {t("iq.dismiss")}
          </button>
        ) : (
          <button type="button" className={BTN} onClick={ctl.stop} disabled={stopping} data-testid="issue-queue-stop">
            <Square className="size-2.5 fill-current" /> {stopping ? t("iq.stopping") : t("iq.stop")}
          </button>
        )}
      </div>

      <div className="text-label leading-snug" data-testid="issue-queue-progress">
        {over ? (
          <>
            {q.ended !== "done" && q.ended !== "stopped" ? (
              <NoteLine className="font-medium">{endLine(q, t)}</NoteLine>
            ) : (
              <div className="font-medium">{endLine(q, t)}</div>
            )}
            <div className="text-muted-foreground">{summaryLine(q, t)}</div>
          </>
        ) : (
          <span className="text-foreground/90">{live}</span>
        )}
      </div>
      {!over && (
        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-valuemin={0} aria-valuemax={c.total} aria-valuenow={c.done}>
          <div className="h-full rounded-full bg-foreground transition-[width]" style={{ width: `${c.total ? Math.round((c.done / c.total) * 100) : 0}%` }} />
        </div>
      )}

      <ul className="mt-2 flex flex-col gap-0.5" data-testid="issue-queue-items">
        {shown.map((i) => {
          const Icon = ICON[i.status];
          const run = i.runId ? runs.find((r) => r.id === i.runId) : undefined;
          const rk = reasonKey(i.reason);
          const why = i.status === "skipped" || i.status === "failed" ? (rk ? t(rk) : (i.reason ?? "").split("\n")[0].slice(0, 140)) : "";
          const open = run?.session_id ? () => void ctl.automations.openRunSession(run) : undefined;
          return (
            <li key={i.number} data-issue={i.number} data-status={i.status} className="rounded px-1 py-0.5 hover:bg-accent/40">
              <div className="flex items-center gap-1.5 text-label">
                <Icon className={cn("size-3 shrink-0", TONE[i.status], (i.status === "running" || i.status === "starting") && "animate-spin")} aria-hidden />
                <span className="shrink-0 font-mono text-caption text-muted-foreground">#{i.number}</span>
                {open ? (
                  <button type="button" onClick={open} className="min-w-0 flex-1 truncate text-left hover:underline" title={t("auto.openSession")}>
                    {i.title}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 truncate">{i.title}</span>
                )}
                <span className={cn("shrink-0 text-caption", TONE[i.status])}>{t(`iq.item.${i.status}` as const)}</span>
              </div>
              {why && <div className="ml-[18px] mt-0.5 line-clamp-2 text-caption leading-snug text-muted-foreground">{why}</div>}
            </li>
          );
        })}
      </ul>
      {q.items.length > FIRST_ROWS && (
        <button type="button" className={cn(LINK, "mt-1")} onClick={() => setAll((v) => !v)}>
          {all ? t("iq.items.less") : t("iq.items.more", { n: q.items.length - FIRST_ROWS })}
        </button>
      )}
      {!over && <p className="mt-2 text-caption leading-snug text-muted-foreground">{t("iq.note")}</p>}
    </section>
  );
}

function CheckChip({ check }: { check: CheckMeta }) {
  const t = useT();
  return (
    <span className="inline-flex" data-check={check.state}>
      <StatusBadge tone={check.state === "passed" ? "green" : "red"}>{checkMetaLabel(check, t)}</StatusBadge>
    </span>
  );
}

/** What an issue's row in the inbox says besides the common ones: the issue's
 *  address, what the project's check said after the turn, and where it came from. */
export function IssueRunExtras({ run }: { run: AutomationRun }) {
  const t = useT();
  const meta = issueMetaOf(run.meta);
  if (!meta) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground" data-testid="issue-run-extras">
      <button type="button" className={LINK} onClick={() => void api.openUrl(meta.url).catch(() => {})} title={meta.url}>
        <ExternalLink className="size-3" aria-hidden />
        {t("iq.row.github", { n: meta.number })}
      </button>
      {meta.check && <CheckChip check={meta.check} />}
      <span>{t("iq.row.queue")}</span>
    </div>
  );
}
