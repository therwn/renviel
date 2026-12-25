import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CalendarClock, Check, ChevronDown, ExternalLink, Eye, Gauge, GitBranch, LayoutGrid, ListFilter, Pencil, Play, Plus, RotateCcw, Search, Square, Trash2, X } from "lucide-react";
import { LangContext, resolveLang, useT } from "../i18n";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { NoteLine } from "./NoteLine";
import { ProviderLogo } from "./Sidebar";
import { IssueRunExtras } from "./IssueQueueSection";
import { Switch } from "./SettingsParts";
import { TopBar } from "./TopBar";
import { EdgeLight } from "./EdgeLight";
import type { AgentState } from "./AgentAvatar";
import { IconTile } from "./SkillTile";
import { YourFace } from "./Suggestion";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { AutomationsController } from "@/lib/use-automations";
import { BUDGET_SOURCE } from "@/lib/automation-runner";
import {
  automationAccounts,
  automationProblem,
  describeSchedule,
  fmtAgo,
  fmtWhen,
  isDone,
  reasonKey,
  RUN_TONE, statusKey,
  type Automation,
  type AutomationMode,
  type AutomationRun,
} from "@/lib/automations";
import {
  TEMPLATES,
  byFolder,
  fmtDuration,
  fmtIn,
  fromTemplate,
  lastRuns,
  runProgress,
  tplKey,
  usualDuration,
  waitFraction,
  type BarTone,
  type TaskTemplate,
} from "@/lib/scheduled-cards";
import { accountName } from "@/lib/quota-warn";
import { useRunningTurns } from "@/lib/running-turns";
import { stepLabel } from "@/lib/tool-label";
import { newId } from "@/lib/workflows";
import { fmtCap, taskUsedToday } from "@/lib/budgets";
import { readLedger, useBudgetsVersion } from "@/lib/budget-store";
import { BudgetLine } from "./BudgetUi";

// The Scheduled tasks page (the owner's approved draft, 2026-11-27):
// three tabs (the tasks, their results, ready-made tasks), every task a card
// worn by one of the helper agents (lib/agents.ts), a running task in a card
// of its own with the edge light round it and its progress as a bar, and an
// empty page that invites the first task with the ready-made ones below.
// The motion is the app's own (AgentAvatar's faces, EdgeLight, `.sched-*` in
// styles.css) and stops with reduced motion. The Tasks panel keeps the
// compact list (AutomationsSection); the editor for one task stays a dialog.

type Tab = "tasks" | "results" | "templates";
type Show = "all" | "on" | "paused" | "problem";

const FIRST_RESULTS = 12;

const BAR: Record<BarTone, string> = {
  ok: "h-full bg-ok",
  bad: "h-[55%] bg-destructive",
  warn: "h-[72%] bg-warn",
  skip: "h-[32%] bg-muted-foreground/50",
  none: "h-1 bg-foreground/10",
};

/** a card's surface: a step off the page in both themes */
const CARD = "relative rounded-2xl border border-border bg-muted p-3.5";
const OUTLINE_BTN = "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-border px-2.5 text-label font-medium hover:bg-accent disabled:opacity-40";
const TAG = "inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md bg-secondary px-2 text-caption text-muted-foreground";

function ModeTag({ mode }: { mode: AutomationMode }) {
  const t = useT();
  const Icon = mode === "branch" ? GitBranch : Eye;
  return (
    <span className={TAG}>
      <Icon className="size-3 shrink-0" />
      {mode === "branch" ? t("auto.mode.branch") : t("auto.mode.readonly")}
    </span>
  );
}

/** the small ring before the next run: how far the wait has come */
function WaitRing({ frac }: { frac: number }) {
  const r = 12;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 30 30" className="size-[13px] shrink-0 -rotate-90" aria-hidden data-testid="sched-ring">
      <circle cx={15} cy={15} r={r} fill="none" strokeWidth={5} className="stroke-foreground/15" />
      <circle cx={15} cy={15} r={r} fill="none" strokeWidth={5} strokeLinecap="round" className="stroke-foreground" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} />
    </svg>
  );
}

function Section({ title, sub, children }: { title: ReactNode; sub?: string; children: ReactNode }) {
  return (
    <section className="mt-7 first:mt-5">
      <h3 className="mb-3 flex min-w-0 items-baseline gap-2 text-caption font-medium text-muted-foreground">
        {title}
        {sub && <span className="min-w-0 truncate font-normal text-muted-foreground/70">{sub}</span>}
      </h3>
      {children}
    </section>
  );
}

const GRID = "grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]";

/* ---------------------------------------------------------------- tasks */

function TaskCard({ a, i, ctl, lang, now }: { a: Automation; i: number; ctl: AutomationsController; lang: string; now: number }) {
  const t = useT();
  const profiles = ctl.profiles();
  const profile = profiles.find((p) => p.id === a.profile_id);
  const running = ctl.state.runs.some((r) => r.status === "running" && r.source === "automation" && r.source_id === a.id);
  const problem = a.enabled ? automationProblem(a, profiles, ctl.asks) : null;
  const next = a.enabled && !problem ? ctl.nextRun(a) : null;
  const bars = lastRuns(a.id, ctl.state.runs);
  const state: AgentState = running ? "work" : problem ? "error" : "idle";
  // its token budgets, when set: per run, and what today's runs used of the day's
  useBudgetsVersion();
  const budget = [
    a.token_cap ? t("bud.tag.run", { n: fmtCap(a.token_cap) }) : null,
    a.day_token_cap ? t("bud.tag.day", { used: fmtCap(taskUsedToday(readLedger(), a.id, now)), cap: fmtCap(a.day_token_cap) }) : null,
  ].filter(Boolean);
  const style = { "--i": i } as CSSProperties;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-automation-id={a.id}
          data-enabled={a.enabled}
          style={style}
          className={cn(CARD, "sched-card sched-rise flex flex-col gap-2.5", !a.enabled && "opacity-60")}
        >
          <div className="flex items-start gap-2.5">
            <TaskMark size={32} state={a.enabled ? state : "idle"} />
            <div className="min-w-0 flex-1">
              {/* the name opens the editor; its ::after covers the card, the switch sits over it */}
              <button
                type="button"
                onClick={() => ctl.openEditor(a)}
                className="block max-w-full truncate text-left font-semibold after:absolute after:inset-0 after:rounded-2xl after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
              >
                {a.name}
              </button>
              <div className="truncate text-label text-muted-foreground">{describeSchedule(a.schedule, t, lang)}</div>
            </div>
            <span className="relative z-10">
              <Switch label={t("auto.toggle", { name: a.name })} checked={a.enabled} onChange={(on) => void ctl.setEnabled(a, on)} />
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {profile && (
              <span className={TAG}>
                <ProviderLogo provider={profile.provider} className="size-3.5 shrink-0" />
                <span className="truncate">{accountName(profile, profiles)}</span>
              </span>
            )}
            <ModeTag mode={a.mode} />
            {budget.length > 0 && (
              <span className={TAG} data-testid="sched-budget">
                <Gauge className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate tabular-nums">{budget.join(" · ")}</span>
              </span>
            )}
          </div>
          {problem && (
            <NoteLine>{t(problem)}</NoteLine>
          )}
          <div className="mt-auto flex items-end gap-3">
            <span className="flex h-[22px] items-end gap-[3px]" title={t("auto.page.lastRuns", { n: bars.length })} data-testid="sched-bars">
              {bars.map((b, k) => (
                <i key={k} className={cn("sched-bar block w-1.5 rounded-[2px]", BAR[b])} style={{ "--b": k } as CSSProperties} />
              ))}
            </span>
            <span className="ml-auto min-w-0 text-right text-label leading-tight">
              <b
                className={cn(
                  "flex items-center justify-end gap-1.5 font-medium tabular-nums",
                  a.enabled && !problem ? "text-foreground" : "text-muted-foreground"
                )}
              >
                {!a.enabled ? t("auto.paused") : problem ? t("auto.page.cantRun") : next == null ? "" : next <= now ? t("auto.dueNow") : fmtWhen(next, lang, now)}
                {next != null && next > now && <WaitRing frac={waitFraction(a, next, now)} />}
              </b>
              {next != null && next > now && <span className="text-muted-foreground">{fmtIn(next, now, lang)}</span>}
            </span>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={running || !!problem} onSelect={() => ctl.runNow(a.id)}>
          <Play /> {t("auto.runNow")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => ctl.openEditor(a)}>
          <Pencil /> {t("auto.edit")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => void ctl.remove(a)}>
          <Trash2 /> {t("auto.delete")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** a task that runs now: its step, the edge light round it, its time as a bar */
function RunningCard({ run, ctl, lang, now, step }: { run: AutomationRun; ctl: AutomationsController; lang: string; now: number; step: string | null }) {
  const t = useT();
  const owner = ctl.state.automations.find((a) => a.id === run.source_id);
  const profiles = ctl.profiles();
  const profile = profiles.find((p) => p.id === run.profile_id);
  const folder = owner?.workdir.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const p = runProgress(run, usualDuration(run.source_id, ctl.state.runs), now);
  return (
    <div className={cn(CARD, "sched-rise grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3.5 p-[18px]")} data-run-id={run.id} data-testid="sched-running">
      <EdgeLight />
      <TaskMark size={44} state="work" />
      <div className="min-w-0">
        <div className="truncate text-body font-semibold">{run.name}</div>
        <div key={step ?? ""} className="sched-step truncate text-label text-muted-foreground">
          {step ?? t("auto.status.running")}
        </div>
        <div className="mt-1.5 flex min-w-0 flex-wrap gap-1.5">
          {profile ? (
            <span className={TAG}>
              <ProviderLogo provider={profile.provider} className="size-3.5 shrink-0" />
              <span className="truncate">{accountName(profile, profiles)}</span>
            </span>
          ) : run.account ? (
            <span className={TAG}>{run.account}</span>
          ) : null}
          {folder && <span className={TAG}>{folder}</span>}
          <ModeTag mode={run.mode} />
        </div>
      </div>
      <div className="flex gap-1.5 self-start">
        {run.session_id && (
          <button type="button" className={OUTLINE_BTN} onClick={() => void ctl.openRunSession(run)}>
            <ExternalLink className="size-3.5" /> {t("auto.openSession")}
          </button>
        )}
        <button type="button" className={OUTLINE_BTN} onClick={() => ctl.stop(run.id)}>
          <Square className="size-3 fill-current" /> {t("auto.stop")}
        </button>
      </div>
      <div className="col-span-full grid gap-1.5" data-testid="sched-progress">
        <div
          className="h-1.5 overflow-hidden rounded-full bg-foreground/10"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={p.pct}
        >
          <div className="sched-fill h-full rounded-full bg-foreground" style={{ width: `${p.pct}%` }} />
        </div>
        <div className="flex justify-between gap-3 text-caption text-muted-foreground tabular-nums">
          <span>{t("auto.page.elapsed", { time: fmtDuration(p.elapsed, lang) })}</span>
          <span>{t(p.usual ? "auto.page.usual" : "auto.page.limit", { time: fmtDuration(p.of, lang), pct: p.pct })}</span>
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------- ready-made */

function TemplateCard({ tpl, i, onAdd }: { tpl: TaskTemplate; i: number; onAdd: () => void }) {
  const t = useT();
  const lang = resolveLang(useContext(LangContext));
  return (
    <button
      type="button"
      onClick={onAdd}
      style={{ "--i": i } as CSSProperties}
      className={cn(CARD, "sched-card sched-rise group flex flex-col gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
      data-template={tpl.id}
    >
      <span className="flex items-start gap-2.5">
        <TaskMark size={32} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{t(tplKey(tpl, "name"))}</span>
          <span className="block truncate text-label text-muted-foreground">{describeSchedule(tpl.schedule, t, lang)}</span>
        </span>
      </span>
      <span className="text-label leading-snug text-muted-foreground">{t(tplKey(tpl, "desc"))}</span>
      <span className="mt-auto flex items-center justify-between gap-2">
        <ModeTag mode={tpl.mode} />
        <span className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-label font-medium text-primary-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Plus className="size-3.5" /> {t("auto.page.add")}
        </span>
      </span>
    </button>
  );
}

/* ------------------------------------------------------------- results */

function ResultCard({ run, i, ctl, lang, now }: { run: AutomationRun; i: number; ctl: AutomationsController; lang: string; now: number }) {
  const t = useT();
  const unread = !run.read;
  const owner = run.source === "automation" ? ctl.state.automations.find((a) => a.id === run.source_id) : undefined;
  const canRerun = !!owner && owner.enabled && !automationProblem(owner, ctl.profiles(), ctl.asks);
  const rk = reasonKey(run.reason);
  const note = run.status === "finished" ? run.summary : rk ? t(rk) : (run.reason ?? run.summary);
  const at = run.ended_at ?? run.created_at;
  const ok = run.status === "finished";
  return (
    <li
      data-run-id={run.id}
      data-status={run.status}
      data-unread={unread || undefined}
      style={{ "--i": i } as CSSProperties}
      className={cn(CARD, "sched-rise grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-3")}
    >
      <TaskMark size={28} state={ok ? "idle" : "error"} />
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={cn("min-w-0 truncate font-medium", unread && "font-semibold")}>{run.name}</span>
          {unread && <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-label={t("auto.inbox.new", { n: 1 })} />}
          <StatusBadge tone={RUN_TONE[run.status]} busy={run.status === "running"}>
            {t(statusKey(run.status))}
          </StatusBadge>
          <span className="shrink-0 text-caption text-muted-foreground" title={new Date(at).toLocaleString(lang)}>
            {fmtAgo(at, now, lang)}
          </span>
          {(run.tokens ?? 0) > 0 && run.source !== BUDGET_SOURCE && (
            <span className="shrink-0 text-caption tabular-nums text-muted-foreground">{t("auto.tokens", { n: fmtCap(run.tokens ?? 0) })}</span>
          )}
        </div>
        {note && <div className="mt-0.5 line-clamp-2 whitespace-pre-line text-label leading-snug text-muted-foreground">{note}</div>}
        <IssueRunExtras run={run} />
      </div>
      {ok && run.session_id ? (
        <button type="button" className={OUTLINE_BTN} onClick={() => void ctl.openRunSession(run)}>
          <ExternalLink className="size-3.5" /> {t("auto.openSession")}
        </button>
      ) : canRerun ? (
        <button type="button" className={OUTLINE_BTN} onClick={() => ctl.runNow(run.source_id)}>
          <RotateCcw className="size-3.5" /> {t("auto.page.runAgain")}
        </button>
      ) : run.session_id ? (
        <button type="button" className={OUTLINE_BTN} onClick={() => void ctl.openRunSession(run)}>
          <ExternalLink className="size-3.5" /> {t("auto.openSession")}
        </button>
      ) : unread ? (
        <button type="button" className={OUTLINE_BTN} onClick={() => ctl.markRead([run.id])}>
          <Check className="size-3.5" /> {t("auto.markRead")}
        </button>
      ) : (
        <span />
      )}
    </li>
  );
}

/* ---------------------------------------------------------------- page */

/** The Scheduled tasks page of the main area: the sidebar's rail button and
 *  ⌘K open it; any session put on screen closes it. */

/** A task's mark (owner, 2026-12-02: no character per task any more): the
 *  calendar in a neutral tile; running, a turning ring round it; failed, a
 *  red dot on its corner. */
function TaskMark({ size, state = "idle" }: { size: number; state?: AgentState }) {
  return (
    <span className="relative inline-grid shrink-0" data-task-mark={state}>
      <IconTile icon={CalendarClock} size={size} />
      {(state === "work" || state === "think") && (
        <svg viewBox="0 0 16 16" aria-hidden className="pointer-events-none absolute -inset-[3px] size-[calc(100%+6px)] animate-spin text-foreground motion-reduce:animate-none" style={{ animationDuration: "1.6s" }}>
          <circle cx="8" cy="8" r="7.4" fill="none" stroke="currentColor" strokeOpacity="0.5" strokeWidth="0.6" strokeDasharray="10 40" strokeLinecap="round" />
        </svg>
      )}
      {state === "error" && <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-destructive ring-2 ring-background" />}
    </span>
  );
}

export function AutomationsPage({
  ctl,
  extra,
  defaultWorkdir,
  showResults,
}: {
  ctl: AutomationsController;
  /** what goes above the tasks (the issue queue's card) */
  extra?: ReactNode;
  /** a ready-made task's folder until the person picks one */
  defaultWorkdir?: string | null;
  onClose?: () => void;
  /** a door that asks for the results (the daily brief's lines): changes each time */
  showResults?: number;
}) {
  const t = useT();
  const lang = resolveLang(useContext(LangContext));
  const [picked, setTab] = useState<Tab>(showResults ? "results" : "tasks");
  useEffect(() => {
    if (showResults) setTab("results");
  }, [showResults]);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [show, setShow] = useState<Show>("all");
  const [account, setAccount] = useState("all");
  const [allResults, setAllResults] = useState(false);
  const tplRef = useRef<HTMLDivElement>(null);
  const { automations, runs } = ctl.state;
  const going = runs.filter((r) => r.status === "running");
  // a running task's time moves every second; the rest ("in 3 hours") slowly
  const [, setBeat] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setBeat((n) => n + 1), going.length ? 1000 : 30_000);
    return () => clearInterval(id);
  }, [going.length]);
  const now = ctl.now();
  const turns = useRunningTurns(going.length > 0);
  const stepOf = (sid?: string | null) => {
    const r = sid ? turns.find((x) => x.session_id === sid) : undefined;
    return r?.step ? stepLabel(r.step, t) : null;
  };
  const profiles = ctl.profiles();
  const accounts = automationAccounts(profiles);

  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase(lang);
    return automations.filter((a) => {
      if (q && !`${a.name} ${a.workdir}`.toLocaleLowerCase(lang).includes(q)) return false;
      if (account !== "all" && a.profile_id !== account) return false;
      const problem = a.enabled && !!automationProblem(a, profiles, ctl.asks);
      if (show === "on") return a.enabled;
      if (show === "paused") return !a.enabled;
      if (show === "problem") return problem;
      return true;
    });
  }, [automations, query, account, show, lang, profiles, ctl.asks]);

  const done = runs.filter(isDone).sort((a, b) => (b.ended_at ?? b.created_at) - (a.ended_at ?? a.created_at));
  const results = allResults ? done : done.slice(0, FIRST_RESULTS);

  const addFrom = (tpl: TaskTemplate) =>
    ctl.openEditor(fromTemplate(tpl, newId(), accounts[0]?.id ?? "", defaultWorkdir ?? "", (k) => t(k)), true);

  const templates = (
    <div className={GRID} ref={tplRef} data-testid="sched-templates">
      {TEMPLATES.map((tpl, i) => (
        <TemplateCard key={tpl.id} tpl={tpl} i={i} onAdd={() => addFrom(tpl)} />
      ))}
    </div>
  );

  // no task yet (owner, 2026-11-27): the middle of the page invites the first
  // one, so the top bar has no New button, and Results has nothing to show
  const noTasks = automations.length === 0 && going.length === 0;
  const hideResults = noTasks && done.length === 0;
  const tabs: [Tab, string, number][] = [
    ["tasks", t("auto.page.tabs.tasks"), automations.length],
    ...(hideResults ? [] : ([["results", t("auto.page.tabs.results"), ctl.unread]] as [Tab, string, number][])),
    ["templates", t("auto.page.tabs.templates"), TEMPLATES.length],
  ];
  const tab = hideResults && picked === "results" ? "tasks" : picked;
  const filtered = query.trim() !== "" || show !== "all" || account !== "all";

  let body: ReactNode;
  if (tab === "templates") {
    body = <Section title={t("auto.page.tplGroup")}>{templates}</Section>;
  } else if (tab === "results") {
    body =
      done.length === 0 ? (
        <div className={cn(CARD, "sched-rise mt-5 flex items-center gap-3.5 border-dashed bg-transparent p-5")} data-testid="automations-empty">
          <YourFace size={36} />
          <div>
            <div className="font-semibold">{t("auto.page.results.empty")}</div>
            <div className="text-label text-muted-foreground">{t("auto.page.results.emptyBody")}</div>
          </div>
        </div>
      ) : (
        <Section
          title={
            <span className="flex flex-1 items-center gap-2">
              <span className="flex-1">{t("auto.page.results.title")}</span>
              {ctl.unread > 0 && (
                <button type="button" className="rounded px-1.5 py-0.5 font-medium hover:bg-accent hover:text-foreground" onClick={ctl.markAllRead}>
                  {t("auto.markAllRead")}
                </button>
              )}
              <button type="button" className="rounded px-1.5 py-0.5 font-medium hover:bg-accent hover:text-foreground" onClick={() => void ctl.clear()}>
                {t("auto.clear")}
              </button>
            </span>
          }
        >
          <ul className="flex flex-col gap-2" data-testid="automations-inbox">
            {results.map((r, i) => (
              <ResultCard key={r.id} run={r} i={i} ctl={ctl} lang={lang} now={now} />
            ))}
          </ul>
          {done.length > FIRST_RESULTS && (
            <button type="button" className="mt-2 rounded px-1.5 py-0.5 text-label font-medium text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => setAllResults((v) => !v)}>
              {allResults ? t("auto.showLess") : t("auto.showMore", { n: done.length - FIRST_RESULTS })}
            </button>
          )}
        </Section>
      );
  } else if (noTasks) {
    body = (
      <>
        {extra && <div className="mt-5 overflow-hidden rounded-2xl border border-border bg-background text-label empty:hidden [&>section]:border-b-0" data-density="page">{extra}</div>}
        <div className={cn(CARD, "sched-rise mt-5 flex flex-col items-center gap-2 px-6 pt-12 pb-11 text-center")} data-testid="automations-none">
          <YourFace size={64} className="sched-float mb-2" />
          <h2 className="text-display font-semibold">{t("auto.page.empty.title")}</h2>
          <p className="max-w-md text-body text-muted-foreground">{t("auto.page.empty.body")}</p>
          <div className="mt-3.5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => ctl.openEditor()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 font-medium whitespace-nowrap text-primary-foreground hover:bg-primary/90"
              data-testid="automations-new"
            >
              <Plus className="size-4" /> {t("auto.page.empty.add")}
            </button>
            <button
              type="button"
              onClick={() => tplRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3.5 font-medium whitespace-nowrap hover:bg-accent"
            >
              <LayoutGrid className="size-4" /> {t("auto.page.empty.browse")}
            </button>
          </div>
        </div>
        <Section title={t("auto.page.empty.or")}>{templates}</Section>
      </>
    );
  } else {
    body = (
      <>
        <BudgetLine now={now} className="mt-5" />
        {extra && <div className="mt-5 overflow-hidden rounded-2xl border border-border bg-background text-label empty:hidden [&>section]:border-b-0" data-density="page">{extra}</div>}
        {going.length > 0 && (
          <Section title={t("auto.page.running")}>
            <div className="flex flex-col gap-3" data-testid="automations-running">
              {going.map((r) => (
                <RunningCard key={r.id} run={r} ctl={ctl} lang={lang} now={now} step={stepOf(r.session_id)} />
              ))}
            </div>
          </Section>
        )}
        {shown.length === 0 && filtered ? (
          <p className="mt-6 text-label text-muted-foreground">{t("auto.page.noMatch")}</p>
        ) : (
          byFolder(shown).map((g, gi) => (
            <Section key={g.folder} title={<span className="font-semibold text-foreground">{g.name}</span>} sub={g.folder}>
              <div className={GRID} data-testid="automations-schedule">
                {g.tasks.map((a, i) => (
                  <TaskCard key={a.id} a={a} i={gi * 3 + i} ctl={ctl} lang={lang} now={now} />
                ))}
              </div>
            </Section>
          ))
        )}
      </>
    );
  }

  const iconBtn = "flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground";
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="automations-page">
      <TopBar className="flex items-center gap-1.5 pl-6 pr-3">
        <h1 className="flex shrink-0 items-center gap-1.5 text-body font-semibold" data-tauri-drag-region>
          <CalendarClock className="size-4 opacity-80" /> {t("auto.title")}
        </h1>
        <span className="flex-1 self-stretch" data-tauri-drag-region />
        {tab === "tasks" && automations.length > 0 && (
          <>
            {searching ? (
              <span className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
                <Input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setQuery("");
                      setSearching(false);
                    }
                  }}
                  placeholder={t("auto.page.search")}
                  aria-label={t("auto.page.search")}
                  className="h-7 w-48 pr-7 pl-7 text-label"
                />
                <button
                  type="button"
                  aria-label={t("dialog.close")}
                  className="absolute right-1 flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setQuery("");
                    setSearching(false);
                  }}
                >
                  <X className="size-3" />
                </button>
              </span>
            ) : (
              <button type="button" className={iconBtn} aria-label={t("auto.page.search")} title={t("auto.page.search")} onClick={() => setSearching(true)}>
                <Search className="size-4" />
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger className={cn(iconBtn, filtered && "text-foreground")} aria-label={t("auto.page.filter")} title={t("auto.page.filter")}>
                <ListFilter className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent collisionPadding={12} className="min-w-56">
                <DropdownMenuLabel>{t("auto.page.show")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={show} onValueChange={(v) => setShow(v as Show)}>
                  {(["all", "on", "paused", "problem"] as const).map((k) => (
                    <DropdownMenuRadioItem key={k} value={k}>
                      {t(`auto.page.show.${k}`)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                {accounts.length > 1 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>{t("auto.page.account")}</DropdownMenuLabel>
                    <DropdownMenuRadioGroup value={account} onValueChange={setAccount}>
                      <DropdownMenuRadioItem value="all">{t("auto.page.allAccounts")}</DropdownMenuRadioItem>
                      {accounts.map((p) => (
                        <DropdownMenuRadioItem key={p.id} value={p.id}>
                          {accountName(p, profiles)}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
        {!noTasks && (
          <DropdownMenu>
            <DropdownMenuTrigger
              className="ml-1 inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-label font-medium whitespace-nowrap text-primary-foreground hover:bg-primary/90"
              data-testid="automations-new-menu"
            >
              <Plus className="size-3.5" /> {t("auto.page.new")}
              <ChevronDown className="size-3 opacity-70" />
            </DropdownMenuTrigger>
            <DropdownMenuContent collisionPadding={12} className="min-w-64">
              <DropdownMenuItem onSelect={() => ctl.openEditor()}>
                <Pencil />
                <span className="flex flex-col">
                  {t("auto.page.newManual")}
                  <span className="text-caption text-muted-foreground">{t("auto.page.newManual.desc")}</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setTab("templates")}>
                <LayoutGrid />
                <span className="flex flex-col">
                  {t("auto.page.newTpl")}
                  <span className="text-caption text-muted-foreground">{t("auto.page.newTpl.desc")}</span>
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-6 pt-5 pb-12 text-body">
          <div role="tablist" aria-label={t("auto.title")} className="inline-flex gap-0.5 rounded-lg border border-border p-0.5">
            {tabs.map(([k, label, n]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-label text-muted-foreground hover:text-foreground",
                  tab === k && "bg-accent font-medium text-foreground"
                )}
              >
                {label}
                {n > 0 && <span className="text-caption tabular-nums text-muted-foreground">{n}</span>}
              </button>
            ))}
          </div>
          {body}
        </div>
      </div>
    </div>
  );
}
