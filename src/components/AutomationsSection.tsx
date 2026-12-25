import { clockText } from "@/lib/locale-number";
import { useContext, useEffect, useState } from "react";
import { usePanelFold } from "@/lib/panel-fold";
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react";
import type { Provider } from "../api";
import { LangContext, resolveLang, useT } from "../i18n";
import { providerName } from "../providers";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { NoteLine } from "./NoteLine";
import { ProviderLogo } from "./Sidebar";
import { IssueRunExtras } from "./IssueQueueSection";
import { Switch } from "./SettingsParts";
import { BudgetLine } from "./BudgetUi";
import { fmtCap } from "@/lib/budgets";
import type { AutomationsController } from "@/lib/use-automations";
import { BUDGET_SOURCE } from "@/lib/automation-runner";
import {
  automationProblem,
  describeSchedule,
  fmtAgo,
  fmtWhen,
  isDone,
  reasonKey,
  resultLine,
  RUN_TONE, statusKey,
  type Automation,
  type AutomationRun,
} from "@/lib/automations";

// The automations' inbox and schedule: what ran, what it found, what comes
// next. The Tasks panel's compact section; the page of the main area is
// ScheduledPage.tsx (cards, 2026-11-27). Rows act on the controller (use-automations.ts): open the run's
// session, mark it read, run the automation now, switch it on or off.

// `auto-btn`: 24px in the Tasks panel, 28px on the page (styles.css)
const BTN = "auto-btn flex h-6 items-center gap-1 rounded-md border border-border px-2 text-caption hover:bg-accent disabled:opacity-40";
const LINK_BTN =
  "auto-btn flex min-h-6 items-center gap-1 rounded px-1.5 py-0.5 text-caption font-medium hover:bg-accent hover:text-foreground disabled:opacity-40";

/** how many results show before "Show more" */
const FIRST_ROWS = 6;

const elapsed = (from: number, now: number) => {
  const s = Math.max(0, Math.floor((now - from) / 1000));
  return clockText(s);
};

function RunRow({ run, ctl, lang, now }: { run: AutomationRun; ctl: AutomationsController; lang: string; now: number }) {
  const t = useT();
  const unread = isDone(run) && !run.read;
  // "Run now" again: the automation is still there and can run (not an account a person must drive…)
  const owner = run.source === "automation" ? ctl.state.automations.find((a) => a.id === run.source_id) : undefined;
  const canRerun = !!owner && !automationProblem(owner, ctl.profiles(), ctl.asks);
  const rk = reasonKey(run.reason);
  // what to say under the title: the reply's first lines, or why it didn't run / finish
  const note = run.status === "finished" ? run.summary : rk ? t(rk) : (run.reason ?? run.summary);
  const at = run.ended_at ?? run.created_at;
  const who = run.provider ? providerName(run.provider as Provider) : null;
  const meta = run.source === BUDGET_SOURCE ? [] : [
    // "Codex · Work" (an account named like its provider isn't said twice)
    who && run.account && run.account.toLowerCase() !== who.toLowerCase() ? `${who} · ${run.account}` : (who ?? run.account),
    run.mode === "branch" ? t("auto.mode.branch") : t("auto.mode.readonly"),
    run.trigger === "manual" ? t("auto.trigger.manual") : null,
  ].filter(Boolean);
  const branch = run.branch ? run.branch.replace(/^renviel\//, "") : null;
  return (
    <li
      data-run-id={run.id}
      data-status={run.status}
      data-unread={unread || undefined}
      className={cn("group rounded-md px-1.5 py-1.5 hover:bg-accent/50", unread && "bg-foreground/[0.04]")}
    >
      <div className="flex items-start gap-1.5">
        {run.provider ? (
          <ProviderLogo provider={run.provider as Provider} className="mt-0.5 size-3.5 shrink-0" />
        ) : (
          <CalendarClock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {unread && <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-label={t("auto.inbox.new", { n: 1 })} />}
            <span className={cn("min-w-0 flex-1 truncate", unread && "font-semibold")}>{run.name}</span>
            <span
              className="shrink-0 tabular-nums text-caption text-muted-foreground"
              title={new Date(at).toLocaleString(lang)}
            >
              {run.status === "running" ? elapsed(run.started_at ?? run.created_at, now) : fmtAgo(at, now, lang)}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted-foreground">
            <StatusBadge tone={RUN_TONE[run.status]} busy={run.status === "running"}>
              {t(statusKey(run.status))}
            </StatusBadge>
            {run.status === "finished" && (run.files ?? 0) > 0 && (
              <span>{t(run.files === 1 ? "auto.files.one" : "auto.files.many", { n: run.files ?? 0 })}</span>
            )}
            {(run.tokens ?? 0) > 0 && run.source !== BUDGET_SOURCE && (
              <span className="tabular-nums">{t("auto.tokens", { n: fmtCap(run.tokens ?? 0) })}</span>
            )}
            <span className="min-w-0 truncate">{meta.join(" · ")}</span>
            {branch && <span className="min-w-0 truncate font-mono text-caption" title={run.branch ?? undefined}>{branch}</span>}
          </div>
          {note && (
            <div
              className={cn(
                "mt-1 line-clamp-3 whitespace-pre-line text-label leading-snug",
                run.status === "failed" || run.status === "limit" ? "text-foreground/80" : "text-foreground/90"
              )}
              title={run.status === "finished" ? undefined : resultLine(run, t)}
            >
              {note}
            </div>
          )}
          {/* a run of the issue queue: its issue's address and what the check said */}
          <IssueRunExtras run={run} />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {run.session_id && (
              <button type="button" className={BTN} onClick={() => void ctl.openRunSession(run)}>
                {t("auto.openSession")}
              </button>
            )}
            {run.status === "running" ? (
              <button type="button" className={BTN} onClick={() => ctl.stop(run.id)}>
                <Square className="size-2.5 fill-current" /> {t("auto.stop")}
              </button>
            ) : (
              <>
                {unread && (
                  <button type="button" className={BTN} onClick={() => ctl.markRead([run.id])}>
                    <Check className="size-3" /> {t("auto.markRead")}
                  </button>
                )}
                {canRerun && (
                  <button type="button" className={BTN} onClick={() => ctl.runNow(run.source_id)}>
                    <Play className="size-3" /> {t("auto.runNow")}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

function ScheduleRow({ a, ctl, lang, now }: { a: Automation; ctl: AutomationsController; lang: string; now: number }) {
  const t = useT();
  const profile = ctl.profiles().find((p) => p.id === a.profile_id);
  const next = ctl.nextRun(a);
  const running = ctl.state.runs.some((r) => r.status === "running" && r.source === "automation" && r.source_id === a.id);
  // an account a person must drive, a signed-out one…: it can't run, and says why
  const problem = a.enabled ? automationProblem(a, ctl.profiles(), ctl.asks) : null;
  const when = !a.enabled
    ? t("auto.paused")
    : next == null
      ? ""
      : next <= now
        ? t("auto.dueNow")
        : t("auto.next", { when: fmtWhen(next, lang, now) });
  const icon = "flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground";
  return (
    <li data-automation-id={a.id} data-enabled={a.enabled} className="rounded-md px-1.5 py-1.5 hover:bg-accent/50">
      <div className="flex items-start gap-2">
        {profile ? (
          <ProviderLogo provider={profile.provider} className="mt-0.5 size-3.5 shrink-0" />
        ) : (
          <CalendarClock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <div className={cn("truncate", !a.enabled && "text-muted-foreground")}>{a.name}</div>
          <div className="text-caption leading-snug text-muted-foreground">
            {describeSchedule(a.schedule, t, lang)}
            {when && ` · ${when}`}
          </div>
          {problem && <NoteLine className="mt-0.5 text-caption">{t(problem)}</NoteLine>}
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              disabled={running || !!problem}
              className={BTN}
              onClick={() => ctl.runNow(a.id)}
              title={running ? t("auto.busy.same") : problem ? t(problem) : t("auto.runNow")}
            >
              <Play className="size-3" /> {t("auto.runNow")}
            </button>
            <button type="button" aria-label={t("auto.edit")} title={t("auto.edit")} onClick={() => ctl.openEditor(a)} className={icon}>
              <Pencil className="size-3" />
            </button>
            <button
              type="button"
              aria-label={t("auto.delete")}
              title={t("auto.delete")}
              onClick={() => void ctl.remove(a)}
              className={cn(icon, "hover:text-destructive")}
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        </div>
        <Switch label={t("auto.toggle", { name: a.name })} checked={a.enabled} onChange={(on) => void ctl.setEnabled(a, on)} />
      </div>
    </li>
  );
}

/** the inbox + the schedule list, as a section of the Tasks panel */
export function AutomationsSection({ ctl, wide = false }: { ctl: AutomationsController; /** on the page: the page's header names it */ wide?: boolean }) {
  const t = useT();
  const lang = resolveLang(useContext(LangContext));
  const [, setBeat] = useState(0);
  useEffect(() => {
    // "3 min. ago", "Tomorrow 09:00" and a running run's timer move on their own
    const id = setInterval(() => setBeat((n) => n + 1), 5000);
    return () => clearInterval(id);
  }, []);
  const [all, setAll] = useState(false);
  const now = ctl.now();
  const { automations, runs } = ctl.state;
  const going = runs.filter((r) => r.status === "running");
  const done = runs.filter(isDone);
  const shown = all ? done : done.slice(0, FIRST_ROWS);
  // in the Tasks panel it starts folded (lib/panel-fold.ts); the page shows all
  const [foldOpen, toggleFold] = usePanelFold("automations");
  const open = wide || foldOpen;

  return (
    <section className="border-b border-border px-3 py-2.5" data-testid="automations">
      <div className={cn("flex items-center gap-1.5 text-caption font-medium text-muted-foreground", open && "mb-1.5")}>
        {wide ? (
          <span className="flex-1 truncate" />
        ) : (
          <button
            type="button"
            aria-expanded={open}
            onClick={toggleFold}
            className="-mx-1 flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
            <CalendarClock className="size-3.5 shrink-0" />
            <span className="truncate">{t("auto.title")}</span>
          </button>
        )}
        {ctl.unread > 0 && (
          <span
            className="shrink-0 whitespace-nowrap rounded-full bg-foreground/10 px-1.5 py-px text-caption font-medium text-foreground"
            data-testid="automations-unread"
          >
            {t("auto.inbox.new", { n: ctl.unread })}
          </span>
        )}
        <button
          type="button"
          onClick={() => ctl.openEditor()}
          className={cn(LINK_BTN, "shrink-0 whitespace-nowrap")}
          aria-label={t("auto.new")}
          title={t("auto.new")}
          data-testid="automations-new"
        >
          <Plus className="size-3" />
          {/* the panel is narrow: "New" there, the whole name on the page */}
          {wide ? t("auto.new") : t("auto.newShort")}
        </button>
      </div>
      {open && (
        <>
      <p className="mb-2 text-caption leading-snug text-muted-foreground">{t("auto.note")}</p>
      <BudgetLine now={now} className="mb-2" />

      {going.length > 0 && (
        <ul className="mb-1 flex flex-col gap-0.5" data-testid="automations-running">
          {going.map((r) => (
            <RunRow key={r.id} run={r} ctl={ctl} lang={lang} now={now} />
          ))}
        </ul>
      )}

      <div className="mb-1 mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption font-medium text-foreground/80">
        <span className="flex-1 whitespace-nowrap">{t("auto.inbox")}</span>
        {ctl.unread > 0 && (
          <button type="button" className={LINK_BTN} onClick={ctl.markAllRead}>
            <Check className="size-3" /> {t("auto.markAllRead")}
          </button>
        )}
        {done.length > 0 && (
          <button type="button" className={LINK_BTN} onClick={() => void ctl.clear()}>
            {t("auto.clear")}
          </button>
        )}
      </div>
      {done.length === 0 ? (
        <div className="text-label text-muted-foreground" data-testid="automations-empty">
          {t("auto.inbox.empty")}
        </div>
      ) : (
        <ul className="flex flex-col gap-0.5" data-testid="automations-inbox">
          {shown.map((r) => (
            <RunRow key={r.id} run={r} ctl={ctl} lang={lang} now={now} />
          ))}
        </ul>
      )}
      {done.length > FIRST_ROWS && (
        <button type="button" className={cn(LINK_BTN, "mt-1")} onClick={() => setAll((v) => !v)}>
          {all ? t("auto.showLess") : t("auto.showMore", { n: done.length - FIRST_ROWS })}
        </button>
      )}

      <div className="mb-1 mt-3 text-caption font-medium text-foreground/80">{t("auto.schedule")}</div>
      {automations.length === 0 ? (
        <div className="text-label text-muted-foreground" data-testid="automations-none">
          {t("auto.none")}
        </div>
      ) : (
        <ul className="flex flex-col gap-0.5" data-testid="automations-schedule">
          {automations.map((a) => (
            <ScheduleRow key={a.id} a={a} ctl={ctl} lang={lang} now={now} />
          ))}
        </ul>
      )}
        </>
      )}
    </section>
  );
}
