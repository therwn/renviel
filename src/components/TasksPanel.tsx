import { clockText } from "@/lib/locale-number";
import { useEffect, useMemo, useState } from "react";
import { useRunningTurns } from "@/lib/running-turns";
import { useLiveEvents } from "@/lib/live-store";
import { stepLabel } from "@/lib/tool-label";
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleDot,
  CircleX,
  Layers,
  ListTodo,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Square,
  Workflow as WorkflowIcon,
} from "lucide-react";
import { SubagentMark } from "./AttentionBadge";
import { api, BackgroundTask, ChatMsg, PlanItem, Profile, RunningTurn, Session, StreamEvent, SubagentItem } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { NoteLine } from "./NoteLine";
import { usePanelFold } from "@/lib/panel-fold";
import { ProviderLogo } from "./Sidebar";
import { fmtTokens } from "./usage-ui";
import { stepProfile, Workflow, WorkflowRun, workflowProblem } from "@/lib/workflows";
import { fmtCap } from "@/lib/budgets";
import { ScrollArea } from "@/components/ui/scroll-area";
import { accountName } from "@/lib/account-name";
import { isRequestAt } from "@/lib/requests";

// The Tasks panel: what is going on right now, live — turns running in any
// session, the open session's plan (the agent's todo list) and subagents,
// its queue, and workflows (run one, follow its steps, retry / skip / stop).

const elapsed = (from: number, now: number) => {
  const s = Math.max(0, Math.floor((now - from) / 1000));
  return clockText(s);
};

function Section({ title, icon: Icon, right, children }: { title: string; icon: typeof Bot; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-b border-border px-3 py-2.5 last:border-b-0">
      <div className="mb-1.5 flex items-center gap-1.5 text-caption font-medium text-muted-foreground">
        <Icon className="size-3.5" />
        <span className="flex-1">{title}</span>
        {right}
      </div>
      {children}
    </section>
  );
}

/** a Section that starts folded (lib/panel-fold.ts): its title opens it */
function FoldSection({ id, title, icon: Icon, right, children }: { id: string; title: string; icon: typeof Bot; right?: React.ReactNode; children: React.ReactNode }) {
  const [open, toggle] = usePanelFold(id);
  return (
    <section className="border-b border-border px-3 py-2.5 last:border-b-0">
      <div className={cn("flex items-center gap-1.5 text-caption font-medium text-muted-foreground", open && "mb-1.5")}>
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className="-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          <Icon className="size-3.5 shrink-0" />
          <span className="truncate">{title}</span>
        </button>
        {right}
      </div>
      {open && children}
    </section>
  );
}

function StatusIcon({ status, still = false }: { status: string; still?: boolean }) {
  if (status === "completed" || status === "done") return <Check className="size-3.5 shrink-0 text-ok" />;
  // a plan left in the transcript: its current item isn't being worked on
  if ((status === "in_progress" || status === "running") && still) return <CircleDot className="size-3.5 shrink-0 text-foreground" />;
  if (status === "in_progress" || status === "running") return <Loader2 className="size-3.5 shrink-0 animate-spin text-foreground" />;
  if (status === "failed") return <CircleX className="size-3.5 shrink-0 text-destructive" />;
  if (status === "skipped") return <SkipForward className="size-3.5 shrink-0 text-muted-foreground" />;
  return <CircleDashed className="size-3.5 shrink-0 text-muted-foreground opacity-70" />;
}

/** The agent's latest todo list: live while a turn runs, else the last
 *  one it left in the transcript (`live` = it is being worked on). */
function latestPlan(live: StreamEvent[], messages: ChatMsg[]): { items: PlanItem[]; live: boolean } | null {
  for (let i = live.length - 1; i >= 0; i--) {
    const e = live[i];
    if (e.type === "plan") return { items: e.items, live: true };
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user" && isRequestAt(messages, i)) return null;
    if (m.role === "plan" && m.detail) {
      try {
        return { items: JSON.parse(m.detail) as PlanItem[], live: false };
      } catch {
        return null;
      }
    }
  }
  return null;
}

export default function TasksPanel({
  session,
  live: liveGiven,
  profiles,
  visible,
  queued,
  workflows,
  runs,
  automations,
  onOpenSession,
  onStopTurn,
  onRunWorkflow,
  onEditWorkflow,
  onNewWorkflow,
  onStopWorkflow,
  onRetryStep,
  onSkipStep,
}: {
  session: Session | null;
  /** given by a caller with its own stream; else the session on screen's (lib/live-store) */
  live?: StreamEvent[];
  profiles: Profile[];
  visible: boolean;
  queued: { id: string; text: string }[];
  workflows: Workflow[];
  runs: Record<string, WorkflowRun>;
  /** the automations' inbox and schedule (AutomationsSection), after what runs now */
  automations?: React.ReactNode;
  onOpenSession: (id: string) => void;
  onStopTurn: (sid: string) => void;
  onRunWorkflow: (wf: Workflow) => void;
  onEditWorkflow: (wf: Workflow) => void;
  onNewWorkflow: () => void;
  onStopWorkflow: (sid: string) => void;
  onRetryStep: (sid: string) => void;
  onSkipStep: (sid: string) => void;
}) {
  const live = useLiveEvents(session?.id, liveGiven);
  const t = useT();
  // running turns in every session — while the panel is on screen, from the
  // window's one shared poll (lib/running-turns.ts)
  const turns = useRunningTurns(visible);
  const [now, setNow] = useState(() => Date.now());
  // the elapsed times move only while something runs: no redraw a second when idle
  const ticking = visible && turns.length > 0;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ticking]);

  const plan = useMemo(() => (session ? latestPlan(live, session.messages) : null), [live, session]);
  const agents: SubagentItem[] = useMemo(() => {
    const e = live.find((x) => x.type === "agents");
    return e && e.type === "agents" ? e.items : [];
  }, [live]);
  // Claude Code's background commands / watches of the running turn
  const bgTasks: BackgroundTask[] = useMemo(() => {
    const e = live.find((x) => x.type === "tasks");
    return e && e.type === "tasks" ? e.items : [];
  }, [live]);
  const run = session ? runs[session.id] : undefined;
  const current = session ? (profiles.find((p) => p.id === session.profile_id) ?? null) : null;
  const done = plan?.items.filter((i) => i.status === "completed").length ?? 0;

  return (
    <ScrollArea fit className="min-h-0 flex-1">
      <div className="text-label">
        {run && session && (
          <Section
            title={t("ws.tasks.workflow")}
            icon={WorkflowIcon}
            right={
              run.status === "running" ? (
                <button
                  type="button"
                  onClick={() => onStopWorkflow(session.id)}
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-caption font-medium hover:bg-accent hover:text-foreground"
                >
                  <Square className="size-2.5 fill-current" /> {t("ws.wf.stop")}
                </button>
              ) : null
            }
          >
            <div className="mb-2 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-medium">{run.workflow.name}</span>
              <StatusBadge
                tone={run.status === "paused" ? "amber" : run.status === "done" ? "green" : "neutral"}
                busy={run.status === "running"}
              >
                {t(`ws.wf.status.${run.status}` as const)}
              </StatusBadge>
            </div>
            {/* what its steps used, against its token budget when it has one (lib/budgets.ts) */}
            {(run.tokens ?? 0) > 0 || run.cap != null ? (
              <div className="-mt-1 mb-2 text-caption tabular-nums text-muted-foreground" data-testid="workflow-tokens">
                {run.cap != null
                  ? t("bud.wf.usedOf", { used: fmtCap(run.tokens ?? 0), cap: fmtCap(run.cap) })
                  : t("bud.wf.used", { used: fmtCap(run.tokens ?? 0) })}
              </div>
            ) : null}
            {run.endReason === "tokens" && run.cap != null && (
              <NoteLine className="mb-2 text-caption" data-testid="workflow-budget-stop">
                {t("bud.wf.stopped", { used: fmtCap(run.tokens ?? 0), cap: fmtCap(run.cap) })}
              </NoteLine>
            )}
            <div className="mb-2 h-1 overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full bg-foreground transition-all"
                style={{
                  width: `${(run.steps.filter((s) => s.status === "done" || s.status === "skipped").length / run.steps.length) * 100}%`,
                }}
              />
            </div>
            <ol className="flex flex-col gap-1">
              {run.workflow.steps.map((s, i) => {
                const st = run.steps[i];
                return (
                  <li key={s.id} className="flex items-start gap-2 rounded-md px-1 py-0.5">
                    <StatusIcon status={st.status} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-muted-foreground">{i + 1}.</span>
                        <span className="truncate">{s.mode === "review" ? t("ws.wf.mode.review") : t("ws.wf.mode.run")}</span>
                        {st.profile && <span className="truncate text-muted-foreground">· {st.profile}</span>}
                        {st.started && (
                          <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                            {elapsed(st.started, st.ended ?? now)}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-caption text-muted-foreground">
                        {s.prompt.replaceAll("{{task}}", run.task).replaceAll("{{previous}}", t("ws.wf.previousShort"))}
                      </div>
                      {st.error && (
                        <NoteLine tone="bad" className="mt-0.5 text-caption" textClassName="line-clamp-3">
                          {st.error}
                        </NoteLine>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            {run.status === "paused" && (
              <div className="mt-2 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onRetryStep(session.id)}
                  className="flex h-6 items-center gap-1 rounded-md border border-border px-2 text-caption hover:bg-accent"
                >
                  <RotateCcw className="size-3" /> {t("ws.wf.retry")}
                </button>
                <button
                  type="button"
                  onClick={() => onSkipStep(session.id)}
                  className="flex h-6 items-center gap-1 rounded-md border border-border px-2 text-caption hover:bg-accent"
                >
                  <SkipForward className="size-3" /> {t("ws.wf.skip")}
                </button>
                <button
                  type="button"
                  onClick={() => onStopWorkflow(session.id)}
                  className="flex h-6 items-center gap-1 rounded-md border border-border px-2 text-caption hover:bg-accent"
                >
                  <Square className="size-2.5 fill-current" /> {t("ws.wf.stop")}
                </button>
              </div>
            )}
          </Section>
        )}

        <Section title={t("ws.tasks.running")} icon={CircleDot}>
          {turns.length === 0 ? (
            <div className="text-label text-muted-foreground">{t("ws.tasks.nothingRunning")}</div>
          ) : (
            <div className="flex flex-col gap-1">
              {turns.map((r) => {
                const wf = runs[r.session_id];
                return (
                  <div
                    key={r.session_id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onOpenSession(r.session_id)}
                    onKeyDown={(e) => e.key === "Enter" && onOpenSession(r.session_id)}
                    className={cn(
                      "group flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 hover:bg-accent",
                      r.session_id === session?.id && "bg-accent/60"
                    )}
                  >
                    <ProviderLogo provider={r.provider} className="mt-0.5 size-3.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{r.title}</span>
                        {wf?.status === "running" && (
                          <span className="shrink-0 rounded bg-secondary px-1 text-caption text-muted-foreground">
                            {t("ws.tasks.wfStep", { i: wf.step + 1, n: wf.steps.length })}
                          </span>
                        )}
                        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{elapsed(r.started * 1000, now)}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">{r.step ? stepLabel(r.step, t) : t("chat.working")}</span>
                        {(r.tokens_in > 0 || r.tokens_out > 0) && (
                          <span className="shrink-0 tabular-nums">
                            {r.tokens_estimated ? `~${fmtTokens(r.tokens_out)}` : `↑${fmtTokens(r.tokens_in)} ↓${fmtTokens(r.tokens_out)}`}
                          </span>
                        )}
                      </div>
                      {/* the project's check, running after the turn (check.rs) */}
                      {r.check && (
                        <div className="mt-0.5 flex items-center gap-1.5 text-caption text-muted-foreground" data-check-running title={r.check.command}>
                          <Loader2 className="size-3 shrink-0 animate-spin text-foreground" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{t("check.row.title")}</span>
                          <span className="shrink-0 tabular-nums">{elapsed(r.check.started * 1000, now)}</span>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={t("ws.tasks.stopTurn")}
                      title={t("ws.tasks.stopTurn")}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStopTurn(r.session_id);
                      }}
                      className="mt-0.5 hidden size-5 shrink-0 items-center justify-center rounded hover:bg-background group-hover:flex"
                    >
                      <Square className="size-2.5 fill-current" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </Section>

        {automations}

        {session && plan && plan.items.length > 0 && (
          <Section
            title={t("ws.tasks.plan")}
            icon={ListTodo}
            right={<span className="tabular-nums">{done}/{plan.items.length}</span>}
          >
            <ul className="flex flex-col gap-1">
              {plan.items.map((it, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-px">
                    <StatusIcon status={it.status} still={!plan.live} />
                  </span>
                  <span className={cn("min-w-0 flex-1", it.status === "completed" && "text-muted-foreground line-through")}>
                    {it.text}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {session && agents.length > 0 && (
          <Section title={t("ws.tasks.agents")} icon={Bot}>
            <ul className="flex flex-col gap-1.5">
              {agents.map((a) => (
                <li key={a.id} className={cn("flex items-start gap-2", a.status === "done" && "text-muted-foreground")}>
                  {/* the sidebar's marks (AttentionBadge.tsx SubagentMark) */}
                  <span className="mt-px flex size-3.5 shrink-0 items-center justify-center">
                    <SubagentMark status={a.status} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{a.description || a.name}</div>
                    <div className="truncate text-caption text-muted-foreground">
                      {a.status === "running" && a.step ? stepLabel(a.step, t) : a.name}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {session && bgTasks.length > 0 && (
          <Section title={t("chat.tasks.title")} icon={Layers}>
            <ul className="flex flex-col gap-1.5">
              {bgTasks.map((b) => (
                <li key={b.id} className="flex items-start gap-2">
                  <span className="mt-px">
                    <StatusIcon status={b.status} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{b.description || b.kind || b.id}</div>
                    {b.status !== "running" && b.summary && (
                      <div className="truncate font-mono text-caption text-muted-foreground">{b.summary}</div>
                    )}
                  </div>
                  <span className="shrink-0 tabular-nums text-caption text-muted-foreground">
                    {elapsed(b.started, b.ended ?? now)}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {session && queued.length > 0 && (
          <Section title={t("ws.tasks.queue")} icon={ListTodo}>
            <ol className="flex flex-col gap-1">
              {queued.map((q, i) => (
                <li key={q.id} className="flex gap-2 text-label">
                  <span className="text-muted-foreground tabular-nums">{i + 1}.</span>
                  <span className="min-w-0 flex-1 truncate">{q.text}</span>
                </li>
              ))}
            </ol>
          </Section>
        )}

        <FoldSection
          id="workflows"
          title={t("ws.tasks.workflows")}
          icon={WorkflowIcon}
          right={
            <button
              type="button"
              onClick={onNewWorkflow}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-caption font-medium hover:bg-accent hover:text-foreground"
            >
              <Plus className="size-3" /> {t("ws.wf.new")}
            </button>
          }
        >
          {workflows.length === 0 ? (
            <div className="text-label text-muted-foreground">{t("ws.wf.none")}</div>
          ) : (
            <div className="flex flex-col gap-1">
              {workflows.map((wf) => {
                const problem = session ? workflowProblem(wf, current, profiles) : "ws.wf.err.noSession";
                const busy = !!run && (run.status === "running" || run.status === "paused");
                return (
                  <div key={wf.id} className="group flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent/60">
                    <WorkflowIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{wf.name}</div>
                      <div className="truncate text-caption text-muted-foreground">
                        {problem
                          ? t(problem)
                          : wf.steps
                              .map((s) => {
                                const p = stepProfile(s, current, profiles);
                                return `${s.mode === "review" ? t("ws.wf.mode.review") : t("ws.wf.mode.run")}${p ? ` · ${accountName(p)}` : ""}`;
                              })
                              .join(" → ")}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={t("ws.wf.edit")}
                      title={t("ws.wf.edit")}
                      onClick={() => onEditWorkflow(wf)}
                      className="hidden size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground group-hover:flex"
                    >
                      <Pencil className="size-3" />
                    </button>
                    <button
                      type="button"
                      disabled={!!problem || busy}
                      onClick={() => onRunWorkflow(wf)}
                      title={busy ? t("ws.wf.busy") : problem ? t(problem) : t("ws.wf.run")}
                      className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-border px-2 text-caption hover:bg-background disabled:opacity-40"
                    >
                      <Play className="size-3" /> {t("ws.wf.run")}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </FoldSection>
      </div>
    </ScrollArea>
  );
}
