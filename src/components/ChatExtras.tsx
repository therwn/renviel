// Chat pieces around the transcript that aren't messages themselves:
// provider-switch dividers, the agent's plan, per-turn summaries (with
// file-change cards + undo), second-opinion cards and the send queue.
import { dec } from "@/lib/locale-number";
import { Fragment, memo, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Columns2,
  Cpu,
  FileMinus,
  Code2,
  FilePlus,
  FileText,
  Info,
  ListTodo,
  Download,
  SquarePlus,
  LoaderCircle,
  MessageSquareText,
  Plus,
  RotateCcw,
  Coins,
  Rows2,
  ScanSearch,
  ShieldCheck,
  ShieldQuestion,
  Square,
  Undo2,
  UnfoldVertical,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog, ChatMsg, PlanItem, Profile, Provider, Session, StreamEvent, TurnMeta } from "../api";
import { providerName, READ_ONLY_PROVIDERS } from "../providers";
import { cn } from "@/lib/utils";
import { pathParts } from "@/lib/git-stage";
import { currentLang, useT } from "../i18n";
import { fmtCost, PRICES_CHECKED, turnCostInfo, type TurnCost } from "@/lib/pricing";
import { effortLabel, isThinkingOff, modelName } from "@/lib/models";
import { TurnOutputs } from "./TurnOutputs";
import { StreamBody } from "./StreamBody";
import { useSecondEvents } from "@/lib/live-store";
import { renderMarkdown } from "@/lib/markdown";
import { showInvisible } from "@/lib/untrusted";
import { DiffLine, foldUnchanged, hunkNumbers, parseDiff, splitRows, type Gap } from "@/lib/diff";
import {
  addReviewComment,
  clearBar,
  forMessage,
  removeReviewComment,
  restoreReview,
  reviewPrompt,
  selectFinding,
  takeForMessage,
  useReview,
  type ReviewRun,
} from "@/lib/review";
import { CLAUDE_REVIEW, CODEX_REVIEW, parseClaudeReview, replySummary, worstSeverity } from "@/lib/diff-review";
import { barWhere, FindingBox, ReviewNote, SeverityChip } from "./DiffReview";
import { absPath, hasExtraFiles, turnAllFiles, turnCanUndo, turnFileCount, undoMessage, undoNotes } from "@/lib/folders";
import { TurnFileList, UntrackedChip } from "./FolderGroups";
import { ProviderLogo } from "./Sidebar";
import DotMatrixLoader from "./DotMatrixLoader";
import { TurnResult } from "./TurnResult";
import { useTurnCheck } from "./CheckUi";
import { AgentAvatar } from "./AgentAvatar";
import { DUO } from "@/lib/agents";
import { ANSWER_W, useCardEsc, type CardEsc, CARD_FOOT, CARD_HEAD, CARD_INSET, CARD_SURFACE, CARD_W, PANEL, CardCount, CardHeader, Chevron, Disclosure, PILL, StatusBadge } from "./AgentCard";
import { accountDetail, accountName, stampedAccountName } from "@/lib/account-name";
import { AccountsContext } from "@/lib/accounts-context";

/* ------------------------------------------------------------ switch */

interface SwitchSide {
  provider?: Provider | null;
  label?: string;
  model?: string | null;
}

/** "Codex · Work (gpt-5-codex) → Claude · Personal (default model)" — the
 *  divider switch_provider writes; the note the new agent got is one click away */
export function SwitchDivider({ m }: { m: ChatMsg }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  let info: { from?: SwitchSide; to?: SwitchSide } = {};
  try {
    info = JSON.parse(m.text);
  } catch {
    /* older/foreign text — render nothing */
  }
  const accounts = useContext(AccountsContext);
  const side = (s?: SwitchSide) => {
    if (!s?.provider) return null;
    // the account as it is named everywhere, else the label stored then
    const name = stampedAccountName({ provider: s.provider, profile_label: s.label }, accounts);
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <ProviderLogo provider={s.provider} />
        <span className="font-medium text-foreground">{providerName(s.provider)}</span>
        {name && name !== providerName(s.provider) && <span className="truncate">· {name}</span>}
        <span className="truncate text-caption opacity-80">
          {s.model || t("chat.switch.defaultModel")}
        </span>
      </span>
    );
  };
  if (!info.to) return null;
  return (
    <div className="flex flex-col items-center gap-1.5 py-1">
      <div className="flex w-full items-center gap-3 text-label text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        <span className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1">
          {side(info.from)}
          <ArrowRight className="size-3.5 shrink-0" aria-hidden />
          {side(info.to)}
        </span>
        <span className="h-px flex-1 bg-border" />
      </div>
      {m.detail && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-1 rounded px-1.5 text-caption text-muted-foreground hover:text-foreground"
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          {open ? t("chat.switch.hideNote") : t("chat.switch.showNote")}
        </button>
      )}
      {open && m.detail && (
        <pre className="max-h-72 w-full overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/40 px-3 py-2 font-sans text-label leading-relaxed text-muted-foreground">
          {m.detail}
        </pre>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- plan */

export function parsePlan(detail?: string | null): PlanItem[] {
  if (!detail) return [];
  try {
    const v = JSON.parse(detail);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** A plan step's state as a shape: an empty ring
 *  to do, a spinning arc in progress, a disc with a check drawn once done,
 *  a dashed ring while it waits on another task. */
function PlanMark({ state, live }: { state: "done" | "now" | "todo" | "blocked"; live: boolean }) {
  const ring = "size-4 shrink-0";
  if (state === "done")
    return (
      <span className={cn(ring, "grid place-items-center rounded-full bg-ok text-white dark:text-black")} aria-hidden>
        <Check className={cn("size-2.5", live && "check-draw")} strokeWidth={3} />
      </span>
    );
  if (state === "now")
    return (
      <svg viewBox="0 0 16 16" className={cn(ring, "text-foreground", live && "live-ring")} aria-hidden>
        <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.5" />
        <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="12 30" />
      </svg>
    );
  return (
    <svg viewBox="0 0 16 16" className={cn(ring, "text-muted-foreground")} aria-hidden>
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.5" strokeDasharray={state === "blocked" ? "2.5 2.5" : undefined} />
    </svg>
  );
}

/** the agent's own todo list — live while it works, persisted per turn */
export function PlanCard({
  items,
  live = false,
  actions,
}: {
  items: PlanItem[];
  live?: boolean;
  /** a stored plan: "Implement in a new session" and "Save plan…" (Chat) */
  actions?: { implement: () => Promise<void> | void; save: () => Promise<void> | void };
}) {
  const t = useT();
  const [acting, setActing] = useState(false);
  const done = items.filter((i) => i.status === "completed").length;
  // a finished plan is a one-line summary (every past turn's plan used to
  // open in full); one still being worked through is open — and closes by
  // itself when its last item is ticked, unless the person toggled it
  const finished = items.length > 0 && done === items.length;
  const [open, setOpen] = useState(!finished);
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setOpen(!finished);
  }, [finished]);
  const listId = useId();
  if (!items.length) return null;
  return (
    <div className={PANEL}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          touched.current = true;
          setOpen((o) => !o);
        }}
        className="flex w-full items-center gap-2 text-left text-label text-muted-foreground"
      >
        <ListTodo className="size-3.5 shrink-0" aria-hidden />
        <span className="font-medium text-foreground">{t("chat.plan.title")}</span>
        <span aria-hidden>·</span>
        <span>{t("chat.plan.steps", { n: items.length })}</span>
        <span className="ml-auto tabular-nums" aria-label={t("chat.plan.progress", { done, total: items.length })}>
          {done} / {items.length}
        </span>
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
      </button>
      {/* a thin line under the header that fills as steps finish */}
      <span className="mt-2 block h-0.5 w-full overflow-hidden rounded-full bg-border" aria-hidden>
        <span
          className="block h-full rounded-full bg-ok/80 transition-[width] duration-500"
          style={{ width: `${(done / items.length) * 100}%` }}
        />
      </span>
      {open && (
        <ol id={listId} className="mt-2 space-y-1.5">
          {items.map((it, i) => {
            const state = it.status === "completed" ? "done" : it.status === "in_progress" ? "now" : it.blocked ? "blocked" : "todo";
            return (
              <li key={`${i}:${it.text}`} className="flex items-start gap-2.5 text-body leading-snug">
                <span className="sr-only">
                  {state === "done"
                    ? t("chat.plan.status.done")
                    : state === "now"
                      ? t("chat.plan.status.now")
                      : state === "blocked"
                        ? t("chat.plan.status.blocked")
                        : t("chat.plan.status.todo")}
                </span>
                <span className="mt-px">
                  <PlanMark state={state} live={live} />
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1",
                    state === "done" && "text-muted-foreground",
                    state === "now" && "font-medium",
                    state === "now" && live && "working-shimmer"
                  )}
                >
                  {it.text}
                </span>
                {state === "blocked" && <span className="mt-px shrink-0 text-caption text-muted-foreground">{t("chat.plan.blocked")}</span>}
              </li>
            );
          })}
        </ol>
      )}
      {actions && !live && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5" data-plan-actions>
          <button
            type="button"
            className={PILL.soft}
            disabled={acting}
            onClick={async () => {
              setActing(true);
              try {
                await actions.implement();
              } finally {
                setActing(false);
              }
            }}
          >
            {acting ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <SquarePlus className="size-3.5" aria-hidden />}
            {t("plan.implement")}
          </button>
          <button type="button" className={PILL.quiet} onClick={() => void actions.save()}>
            <Download className="size-3.5" aria-hidden />
            {t("plan.save")}
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------ turn summary */

export function fmtDuration(ms: number, t: ReturnType<typeof useT>): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return t("chat.turn.sec", { n: s });
  return t("chat.turn.min", { m: Math.floor(s / 60), s: s % 60 });
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${dec((n / 1_000_000).toFixed(1))}M`;
  if (n >= 1_000) return `${dec((n / 1_000).toFixed(1))}k`;
  return String(n);
}

/** "≈ $0.42" with where it comes from (the CLI's own report, or the list
 *  price) and what it means: the bill on an API key, the API-equivalent value
 *  on a subscription */
export function CostLabel({ cost, className }: { cost: TurnCost; className?: string }) {
  const t = useT();
  const estimated = cost.source !== "cli";
  const tip = estimated ? t("ws.cost.tip", { date: PRICES_CHECKED }) : t("ws.cost.tipCli");
  return (
    <span className={cn(estimated && "inline-flex items-center gap-1", className)} title={tip} data-cost-source={cost.source}>
      ≈ {fmtCost(cost.usd, currentLang())}
      {/* not the CLI's own number: say so where the number is */}
      {estimated && <Info className="size-3 shrink-0 opacity-70" role="img" aria-label={tip} />}
    </span>
  );
}

/* ------------------------------------------------------- approvals */

type ApprovalEvent = Extract<StreamEvent, { type: "approval" }>;

/** A supervised turn waiting for the person (codex_rpc.rs): what it wants
 *  to do — the command (with the exact line that runs) or the files and
 *  their diff — and Allow / Allow for this session / Deny. What will run or
 *  change is always on the card; only the context around it (the folder it
 *  runs in, the agent's stated reason) sits behind "View details". */
export function ApprovalCard({
  e,
  onAnswer,
  step,
  escRef,
}: {
  e: ApprovalEvent;
  onAnswer: (decision: "accept" | "acceptForSession" | "decline") => Promise<void>;
  /** several cards waiting: which one this is ("2/3"); one at a time is shown */
  step?: { at: number; of: number };
  /** what Esc in the message box does while this card waits (useCardEsc) */
  escRef?: CardEsc;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [showDiff, setShowDiff] = useState(true);
  const [details, setDetails] = useState(false);
  const file = e.kind === "file";
  const descId = useId();
  const detailsId = useId();
  // What is DRAWN names every character a person can't see (bidi overrides,
  // zero-width, look-alike spaces) by its code point: text the agent chose
  // must not read as another command than the one an Allow lets run. The
  // answer goes back for the original, never for this copy.
  const title = showInvisible(e.title);
  const body = showInvisible(e.body ?? "");
  const cwd = showInvisible(e.cwd ?? "");
  const reason = showInvisible(e.reason ?? "");
  const hasUnseen =
    title !== e.title || body !== (e.body ?? "") || cwd !== (e.cwd ?? "") || reason !== (e.reason ?? "");
  // a file card's "root" line is about what Allow-for-session covers: it
  // stays on the card; the folder and the reason are context
  // the agent's reason shows as the card's description; the folder a command
  // runs in is context, behind "View details"
  const contextRows = file ? [] : cwd ? [[t("ws.approval.cwdLabel"), cwd]] : [];
  // under the question, in monospace: what is asking ("Terminal command", or a tool's own name)
  const subtitle = file
    ? t("ws.approval.sub.files")
    : e.kind === "tool"
      ? (title.split(/\s/)[0] || t("ws.approval.sub.tool"))
      : e.kind === "stdin"
        ? t("ws.approval.sub.stdin")
        : t("ws.approval.sub.command");
  // the turn is on hold until this is answered: bring it into view, and
  // move focus to the card (never to a button: a stray Enter mustn't
  // approve) when nothing else holds it — someone typing keeps their caret
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const a = document.activeElement;
    if (document.hasFocus() && (!a || a === document.body)) box.current?.focus({ preventScroll: true });
  }, []);
  const answer = async (d: "accept" | "acceptForSession" | "decline") => {
    setBusy(true);
    try {
      await onAnswer(d);
    } catch (err) {
      // an answer the request doesn't offer (antigravity.rs OPTION_MISSING):
      // the card stays for another one
      const msg = String(err);
      toast.error(msg.includes("approval:option-missing") ? t("ws.approval.optionMissing") : msg);
      setBusy(false);
    }
  };
  useCardEsc(escRef, () => {
    if (!busy) void answer("decline");
  });
  return (
    <div
      ref={box}
      role="alertdialog"
      data-inline-card
      aria-label={t("ws.approval.aria")}
      aria-describedby={descId}
      aria-busy={busy}
      data-state={busy ? "approving" : "pending"}
      tabIndex={-1}
      onKeyDown={(ev) => {
        // Esc inside the card = Deny (and not "stop the turn")
        if (ev.key === "Escape" && !busy) {
          ev.preventDefault();
          ev.stopPropagation();
          void answer("decline");
        }
      }}
      className={cn(CARD_W, CARD_SURFACE, "outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}
    >
      {/* the question, what asks, why */}
      <div className={CARD_HEAD}>
        <CardHeader
          id={descId}
          icon={<ShieldQuestion aria-hidden />}
          title={t(file ? "ws.approval.q.file" : e.kind === "stdin" ? "ws.approval.q.stdin" : e.kind === "tool" ? "ws.approval.q.tool" : "ws.approval.q.command")}
          sub={subtitle}
          // the agent's own reason: what it says, not what runs (that is below, always shown)
          desc={reason || undefined}
          badge={
            <>
              {step && <CardCount at={step.at} of={step.of} />}
              <StatusBadge tone="amber" busy={busy}>
                {busy ? t("ws.approval.statusBusy") : t("ws.approval.status")}
              </StatusBadge>
            </>
          }
        />
      </div>
      {/* what an Allow runs or changes: never behind a toggle */}
      <div className={cn("mx-4 mb-3", CARD_INSET)}>
        {file ? (
          <>
            <div className="break-words text-label">{title || t("ws.approval.someFiles")}</div>
            {body && (
              <>
                <button
                  type="button"
                  aria-expanded={showDiff}
                  onClick={() => setShowDiff((o) => !o)}
                  className="mt-1 flex items-center gap-1 text-caption text-muted-foreground hover:text-foreground"
                >
                  {showDiff ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  {t("ws.approval.diff")}
                </button>
                {showDiff && (
                  <div className="mt-1">
                    <DiffView text={body} />
                  </div>
                )}
              </>
            )}
            {cwd && <div className="mt-1.5 break-all text-caption text-muted-foreground">{t("ws.approval.root", { path: cwd })}</div>}
          </>
        ) : (
          <>
            <div className="mb-1 text-caption text-muted-foreground">
              {e.kind === "tool" ? t("ws.approval.toolLabel") : t("ws.approval.commandLabel")}
            </div>
            <pre className="overflow-x-auto whitespace-pre-wrap break-words font-sans text-label">
              {e.kind !== "tool" && <span className="select-none text-muted-foreground">$ </span>}
              {title}
            </pre>
            {/* the same line twice says nothing: only what differs is shown */}
            {body && e.body !== e.title && (
              // pre-wrap on both: a newline in the exact line is a command
              // separator, drawn as a space it would read as one command
              <div
                className={cn(
                  "mt-1.5 whitespace-pre-wrap border-t border-border pt-1.5 text-caption text-muted-foreground",
                  e.kind === "tool" ? "max-h-40 overflow-auto break-words" : "break-all"
                )}
                title={e.kind === "tool" ? undefined : t("ws.approval.exact")}
              >
                {body}
              </div>
            )}
          </>
        )}
        {hasUnseen && (
          <div className="mt-1.5 flex items-start gap-1 text-caption text-warn">
            <Info className="mt-px size-3 shrink-0" aria-hidden />
            {t("ws.approval.unseen")}
          </div>
        )}
        {e.kind === "tool" && /^mcp__[^_]/.test(e.title) && (
          // a standing "allow for this session" on a server's tool arms that server's tools (the
          // backend never goes wider than the one server): say so before the button is pressed
          <div className="mt-1.5 text-caption text-muted-foreground">{t("ws.approval.mcpScope")}</div>
        )}
      </div>
      {contextRows.length > 0 && (
        <div className="mx-4 mb-3">
          <button
            type="button"
            aria-expanded={details}
            aria-controls={detailsId}
            onClick={() => setDetails((o) => !o)}
            className="flex items-center gap-1 rounded text-label text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {details ? t("ws.approval.hideDetails") : t("ws.approval.details")}
            <Chevron open={details} className="size-3" />
          </button>
          <Disclosure open={details} id={detailsId}>
            <dl className="mt-1.5 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-xl border border-border bg-background/60 px-3 py-2 text-label">
              {contextRows.map(([label, value]) => (
                <Fragment key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 break-words">{value}</dd>
                </Fragment>
              ))}
            </dl>
          </Disclosure>
        </div>
      )}
      <div className={CARD_FOOT}>
        <button type="button" disabled={busy} onClick={() => void answer("accept")} className={PILL.primary}>
          <Check className="size-3.5" /> {t("ws.approval.allow")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void answer("acceptForSession")}
          title={t("ws.approval.sessionHint")}
          className={PILL.soft}
        >
          {t("ws.approval.allowSession")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void answer("decline")}
          className={cn(PILL.quiet, "hover:text-destructive")}
        >
          {t("ws.approval.deny")}
        </button>
        <span className="ml-auto text-caption text-muted-foreground">{t("ws.approval.escHint")}</span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- diffs */

// unified or side by side — one choice for every diff, per viewer
type DiffMode = "unified" | "split";
const DIFF_MODE_KEY = "renviel-diff-mode";
let diffMode: DiffMode = (() => {
  try {
    return localStorage.getItem(DIFF_MODE_KEY) === "split" ? "split" : "unified";
  } catch {
    return "unified";
  }
})();
const diffModeSubs = new Set<() => void>();
export function setDiffMode(m: DiffMode) {
  diffMode = m;
  try {
    localStorage.setItem(DIFF_MODE_KEY, m);
  } catch {
    /* storage unavailable: this run only */
  }
  diffModeSubs.forEach((f) => f());
}
export function useDiffMode(): DiffMode {
  return useSyncExternalStore(
    (f) => {
      diffModeSubs.add(f);
      return () => diffModeSubs.delete(f);
    },
    () => diffMode
  );
}

const ROW_BG: Record<DiffLine["kind"], string> = {
  add: "bg-ok/10",
  del: "bg-destructive/10",
  ctx: "",
  hunk: "",
  note: "",
  gap: "",
};
const ROW_FG: Record<DiffLine["kind"], string> = {
  add: "text-ok",
  del: "text-destructive",
  ctx: "",
  hunk: "text-info",
  note: "text-muted-foreground italic",
  gap: "",
};

/** Hunk buttons of a Source Control diff (git_stage.rs `HunkAction`). */
export type HunkActions = {
  actions: ("stage" | "unstage" | "revert")[];
  busy?: boolean;
  onAction: (action: "stage" | "unstage" | "revert", hunk: number) => void;
};
const HUNK_LABEL = { stage: "gs.stageHunk", unstage: "gs.unstageHunk", revert: "gs.revertHunk" } as const;

type LineRef = { side: "new" | "old"; line: number };
/** what a comment on this line points at: removed lines by their old
 *  number, everything else by the new one */
const lineRef = (l: DiffLine): LineRef | null =>
  l.kind === "del" && l.old != null
    ? { side: "old", line: l.old }
    : (l.kind === "add" || l.kind === "ctx") && l.new != null
      ? { side: "new", line: l.new }
      : null;

/** A file's diff with line numbers, unified or side by side; with `review`
 *  every line takes a comment ("+" in its gutter) for Chat's review bar, and
 *  with `review.findings` (the Changes panel: the session's whole diff, the
 *  span a reviewer read) a reviewer's findings show at their lines. `page` =
 *  on the "All diffs" page: as tall as it is, no frame of its own, and the
 *  unchanged stretches of a whole-file diff folded (lib/diff.ts). */
export function DiffView({
  text,
  review,
  hunkActions,
  page = false,
}: {
  text: string;
  review?: { sessionId: string; path: string; findings?: boolean };
  /** buttons on every hunk header (Source Control only: StageGroups.tsx);
   *  `hunk` = its number in the diff, as git_stage.rs counts them */
  hunkActions?: HunkActions;
  page?: boolean;
}) {
  const t = useT();
  const mode = useDiffMode();
  const parsed = useMemo(() => parseDiff(text), [text]);
  const all = useReview(review?.sessionId ?? "");
  const comments = useMemo(
    () => (review ? all.filter((c) => c.path === review.path && (!c.finding || review.findings)) : []),
    [all, review?.path, review?.findings, !review]
  );
  const [editing, setEditing] = useState<LineRef | null>(null);
  // the unchanged stretches opened by hand; a new diff starts folded
  const [opened, setOpened] = useState<{ text: string; gaps: Gap[] }>({ text, gaps: [] });
  const lines = useMemo(() => {
    if (!page) return parsed;
    const at = new Set(comments.map((c) => `${c.side}:${c.line}`));
    if (editing) at.add(`${editing.side}:${editing.line}`);
    return foldUnchanged(parsed, opened.text === text ? opened.gaps : [], (l) => at.has(`new:${l.new}`));
  }, [page, parsed, comments, editing, opened, text]);
  const rows = useMemo(() => (mode === "split" ? splitRows(lines) : null), [lines, mode]);
  const numbers = useMemo(() => hunkNumbers(lines), [lines]);
  // on the page every line would be a Tab stop between two files: the first
  // one is, the arrows go on from there
  const first = useMemo(() => (page ? lines.find((l) => lineRef(l)) : undefined), [page, lines]);
  const frame = useRef<HTMLDivElement>(null);
  const onArrows = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!page || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-line-add]");
    if (!from) return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-line-add]")];
    const to = all[all.indexOf(from) + (e.key === "ArrowDown" ? 1 : -1)];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };
  /** what had the keyboard is gone: the file's card takes its place on the page */
  const toCard = () => frame.current?.closest<HTMLElement>("[data-diff-card]")?.focus({ preventScroll: true });
  // side by side on the page the two halves share the width and wrap: cut off,
  // a narrow window showed only what was there before
  const wrap = page && mode === "split";
  const code2 = wrap ? "whitespace-pre-wrap align-top [overflow-wrap:anywhere]" : "w-1/2 whitespace-pre";
  const digits = useMemo(() => (wrap ? String(parsed.reduce((n, l) => Math.max(n, l.old ?? 0, l.new ?? 0), 0)).length : 0), [wrap, parsed]);
  const gapRow = (g: Gap) => (
    <button
      type="button"
      title={t("diffs.gapTip")}
      data-diff-gap={g.count}
      onClick={() => {
        toCard();
        setOpened((o) => ({ text, gaps: [...(o.text === text ? o.gaps : []), g] }));
      }}
      className="sticky left-0 flex h-6 w-[100cqw] items-center gap-1.5 bg-muted/50 px-2.5 font-sans text-caption text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <UnfoldVertical className="size-3" aria-hidden />
      {t("diffs.gap", { n: g.count })}
    </button>
  );
  const hunkHead = (l: DiffLine) => {
    const n = numbers.get(l);
    if (!hunkActions || n === undefined) return l.text;
    return (
      // the buttons first: a narrow panel scrolls a long header sideways
      <span className="flex items-center gap-2">
        <span className="flex shrink-0 items-center gap-1 font-sans" data-hunk-actions={n}>
          {hunkActions.actions.map((a) => (
            <button
              key={a}
              type="button"
              disabled={hunkActions.busy}
              onClick={() => hunkActions.onAction(a, n)}
              className="h-5 rounded border border-border bg-panel px-1.5 text-caption text-foreground hover:bg-accent disabled:opacity-50"
            >
              {t(HUNK_LABEL[a])}
            </button>
          ))}
        </span>
        <span>{l.text}</span>
      </span>
    );
  };
  // findings at a line this diff doesn't show (outside its hunks) go under it
  const shownLines = useMemo(() => new Set(parsed.flatMap((l) => (l.new != null ? [l.new] : []))), [parsed]);
  const outside = comments.filter((c) => c.finding && c.line > 0 && !shownLines.has(c.line));
  const at = (r: LineRef | null) => (r ? comments.filter((c) => c.side === r.side && c.line === r.line) : []);
  const isEditing = (r: LineRef | null) => !!r && !!editing && editing.side === r.side && editing.line === r.line;

  const plus = (l: DiffLine | null) => {
    const r = l && review ? lineRef(l) : null;
    if (!r || !l) return null;
    return (
      <button
        type="button"
        data-line-add
        tabIndex={page && l !== first ? -1 : undefined}
        onClick={() => setEditing(r)}
        aria-label={t("ws.review.add")}
        title={t("ws.review.add")}
        className="absolute left-0.5 scroll-mt-12 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded bg-primary text-primary-foreground opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100"
      >
        <Plus className="size-3" />
      </button>
    );
  };
  const extras = (refs: (LineRef | null)[], span: number, code: string) => {
    const shown = refs.flatMap((r) => at(r));
    const edit = refs.find((r) => isEditing(r)) ?? null;
    if (!shown.length && !edit) return null;
    return (
      <tr>
        {/* the box stays in view while a long line scrolls the diff sideways:
            as wide as the diff's frame (100cqw), stuck to its left edge */}
        <td colSpan={span} className="p-0">
          <div className="sticky left-0 w-[100cqw] px-2 py-1 font-sans">
            {shown.map((c) =>
              c.finding ? (
                <FindingBox key={c.id} sessionId={review!.sessionId} c={c} code={code} />
              ) : (
                <div
                  key={c.id}
                  className="mb-1 flex items-start gap-2 rounded-md border border-border bg-panel px-2.5 py-1.5 text-label leading-snug"
                >
                  <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{c.text}</span>
                  <button
                    type="button"
                    onClick={() => review && removeReviewComment(review.sessionId, c.id)}
                    aria-label={t("ws.review.remove")}
                    title={t("ws.review.remove")}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              )
            )}
            {edit && review && (
              <CommentBox
                onCancel={() => {
                  setEditing(null);
                  if (page) toCard();
                }}
                onSave={(body) => {
                  addReviewComment(review.sessionId, { path: review.path, ...edit, code, text: body });
                  setEditing(null);
                  if (page) toCard();
                }}
              />
            )}
          </div>
        </td>
      </tr>
    );
  };
  const num = "w-9 select-none px-1.5 text-right align-top text-muted-foreground/60 tabular-nums";

  return (
    <div ref={frame} className="group/diff relative" onKeyDown={onArrows} {...(page && review ? { role: "group", "aria-label": t("diffs.lines", { file: review.path }) } : {})}>
      {/* a query container only where comments can show: it stops the frame
          sizing to its content, which a card that fits its content (an
          approval's diff) needs */}
      <div
        className={cn(
          "bg-background font-mono text-label leading-[1.55]",
          page ? "overflow-x-auto" : "max-h-80 overflow-auto rounded-md border border-border",
          (review || page) && "@container"
        )}
      >
        <table className={cn("border-collapse", wrap ? "w-full table-fixed" : "min-w-full")}>
          {wrap && (
            <colgroup>
              <col style={{ width: `calc(${digits}ch + 1rem)` }} />
              <col />
              <col style={{ width: `calc(${digits}ch + 1rem)` }} />
              <col />
            </colgroup>
          )}
          <tbody>
            {rows
              ? rows.map((r, i) => {
                  if (r.full?.gap) {
                    return (
                      <tr key={`g${r.full.gap.at}`}>
                        <td colSpan={4} className="p-0">
                          {gapRow(r.full.gap)}
                        </td>
                      </tr>
                    );
                  }
                  if (r.full) {
                    return (
                      <tr key={i}>
                        <td colSpan={4} className={cn("whitespace-pre px-2.5", i > 0 && "pt-1", ROW_FG[r.full.kind])}>
                          {hunkHead(r.full)}
                        </td>
                      </tr>
                    );
                  }
                  // a context line is one line: its comment sits on the right
                  const leftRef = r.left?.kind === "del" ? lineRef(r.left) : null;
                  const rightRef = r.right ? lineRef(r.right) : null;
                  const code = leftRef && isEditing(leftRef) ? (r.left?.text ?? "") : (r.right ?? r.left)?.text ?? "";
                  return [
                    <tr key={i} className="group/row">
                      <td className={cn(num, "relative", r.left && ROW_BG[r.left.kind])}>
                        {r.left?.kind === "del" && plus(r.left)}
                        {r.left?.old ?? ""}
                      </td>
                      <td
                        className={cn(
                          code2,
                          "border-r border-border pl-2 pr-3",
                          r.left ? [ROW_BG[r.left.kind], ROW_FG[r.left.kind]] : "bg-muted/30"
                        )}
                      >
                        {r.left ? r.left.text || " " : ""}
                      </td>
                      <td className={cn(num, "relative", r.right && ROW_BG[r.right.kind])}>
                        {plus(r.right)}
                        {r.right?.new ?? ""}
                      </td>
                      <td
                        className={cn(
                          code2,
                          "pl-2 pr-3",
                          r.right ? [ROW_BG[r.right.kind], ROW_FG[r.right.kind]] : "bg-muted/30"
                        )}
                      >
                        {r.right ? r.right.text || " " : ""}
                      </td>
                    </tr>,
                    <Fragment key={`x${i}`}>{extras([leftRef, rightRef], 4, code)}</Fragment>,
                  ];
                })
              : lines.map((l, i) => {
                  if (l.gap) {
                    return (
                      <tr key={`g${l.gap.at}`}>
                        <td colSpan={3} className="p-0">
                          {gapRow(l.gap)}
                        </td>
                      </tr>
                    );
                  }
                  if (l.kind === "hunk" || l.kind === "note") {
                    return (
                      <tr key={i}>
                        <td colSpan={3} className={cn("whitespace-pre px-2.5", i > 0 && "pt-1", ROW_FG[l.kind])}>
                          {hunkHead(l)}
                        </td>
                      </tr>
                    );
                  }
                  const ref = lineRef(l);
                  return [
                    <tr key={i} className={cn("group/row", ROW_BG[l.kind])}>
                      <td className={cn(num, "relative")}>
                        {plus(l)}
                        {l.old ?? ""}
                      </td>
                      <td className={num}>{l.new ?? ""}</td>
                      <td className={cn("whitespace-pre pl-2 pr-3", ROW_FG[l.kind])}>
                        <span className="select-none opacity-60">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                        {l.text || " "}
                      </td>
                    </tr>,
                    <Fragment key={`x${i}`}>{extras([ref], 3, l.text)}</Fragment>,
                  ];
                })}
          </tbody>
        </table>
      </div>
      {/* the page has one switch for every file, in its head */}
      {!page && (
        <button
          type="button"
          onClick={() => setDiffMode(mode === "split" ? "unified" : "split")}
          aria-label={mode === "split" ? t("ws.diff.unified") : t("ws.diff.split")}
          title={mode === "split" ? t("ws.diff.unified") : t("ws.diff.split")}
          className="absolute right-1.5 top-1 flex size-6 items-center justify-center rounded-md border border-border bg-panel text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/diff:opacity-100"
        >
          {mode === "split" ? <Rows2 className="size-3.5" /> : <Columns2 className="size-3.5" />}
        </button>
      )}
      {outside.length > 0 && review && (
        <div className={page ? "px-2 py-1.5" : "mt-1.5"} data-findings-outside>
          <div className="mb-1 text-caption font-medium text-muted-foreground">{t("dr.outside")}</div>
          {outside.map((c) => (
            <FindingBox key={c.id} sessionId={review.sessionId} c={c} where={t("ws.review.prompt.line", { line: c.line })} />
          ))}
        </div>
      )}
    </div>
  );
}

/** the inline comment editor under a diff line */
function CommentBox({ onSave, onCancel }: { onSave: (text: string) => void; onCancel: () => void }) {
  const t = useT();
  const [text, setText] = useState("");
  return (
    <div className="rounded-md border border-ring/60 bg-panel p-1.5">
      <textarea
        autoFocus
        value={text}
        rows={2}
        placeholder={t("ws.review.placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (text.trim()) onSave(text.trim());
          }
        }}
        className="block w-full resize-y bg-transparent px-1 py-0.5 text-label leading-snug outline-none placeholder:text-muted-foreground/80"
      />
      <div className="mt-1 flex items-center justify-end gap-1">
        <button
          type="button"
          onClick={onCancel}
          className="h-6 rounded-md px-2 text-label text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {t("ws.common.cancel")}
        </button>
        <button
          type="button"
          disabled={!text.trim()}
          onClick={() => onSave(text.trim())}
          className="h-6 rounded-md bg-primary px-2 text-label font-medium text-primary-foreground disabled:opacity-50"
        >
          {t("ws.review.save")}
        </button>
      </div>
    </div>
  );
}

/** Above the composer while the session has review comments or picked
 *  findings: the list, Clear (with Undo) and "Add to message" — they become
 *  one request in the draft, and the person sends it. A finding nobody
 *  picked stays on its diff. */
export function ReviewBar({ sessionId, onAdd }: { sessionId: string; onAdd: (text: string) => void }) {
  const t = useT();
  const all = useReview(sessionId);
  const comments = useMemo(() => forMessage(all), [all]);
  const [open, setOpen] = useState(false);
  if (!comments.length) return null;
  return (
    <div className="mb-2 rounded-2xl border border-border bg-card text-label">
      <div className="flex items-center gap-2 px-4 py-1.5">
        <MessageSquareText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
        >
          <span className="truncate">
            {comments.length === 1 ? t("ws.review.barOne") : t("ws.review.bar", { n: comments.length })}
          </span>
          {open ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />}
        </button>
        <button
          type="button"
          onClick={() => {
            // comments go, picked findings go back to their diff
            const gone = clearBar(sessionId);
            toast(t("ws.review.cleared"), {
              action: { label: t("ws.review.undo"), onClick: () => restoreReview(sessionId, gone) },
            });
          }}
          className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {t("ws.review.clear")}
        </button>
        <button
          type="button"
          onClick={() => onAdd(reviewPrompt(takeForMessage(sessionId)))}
          className="shrink-0 rounded-md bg-primary px-2 py-0.5 font-medium text-primary-foreground"
        >
          {t("ws.review.addToMessage")}
        </button>
      </div>
      {open && (
        <ul className="max-h-40 overflow-auto border-t border-border px-2.5 py-1">
          {comments.map((c) => (
            <li key={c.id} className="flex items-center gap-2 py-0.5">
              {c.finding && <SeverityChip severity={c.finding.severity} />}
              <span className="shrink-0 text-muted-foreground" title={c.path}>
                {barWhere(c, t("dr.prompt.noFile"))}
              </span>
              <span className="min-w-0 flex-1 truncate" title={c.finding ? [c.finding.title, c.text].filter(Boolean).join("\n") : c.text}>
                {c.finding ? c.finding.title || c.text : c.text}
              </span>
              <button
                type="button"
                // a finding goes back to its diff; a comment is deleted
                onClick={() => (c.finding ? selectFinding(sessionId, c.id, false) : removeReviewComment(sessionId, c.id))}
                aria-label={c.finding ? t("dr.unpick") : t("ws.review.remove")}
                title={c.finding ? t("dr.unpick") : t("ws.review.remove")}
                className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A changed file: status, +/−, its diff on click (`loadDiff` — one turn's
 *  checkpoints, or the whole session's in the Changes panel). */
export function FileChangeRow({ loadDiff, path, status, added, removed, onOpen, sessionId, reviewPath, findings, onJump, version, hunkActions, actions }: {
  loadDiff: () => Promise<string>;
  path: string;
  status: string;
  added: number;
  removed: number;
  /** open the file in the editor (absent for deleted files) */
  onOpen?: () => void;
  /** lines take review comments for this session (Chat's review bar) */
  sessionId?: string;
  /** what the review comments call the file when `path` alone is ambiguous:
   *  a file of an extra folder (absolute path) */
  reviewPath?: string;
  /** a reviewer's findings show too (the Changes panel's whole-session diff) */
  findings?: boolean;
  /** the "All diffs" page is open: a click goes to the file there instead of
   *  opening its diff here */
  onJump?: () => void;
  /** moves with what the diff holds: an open one is read again */
  version?: string;
  /** buttons on the diff's hunks, and before "open in the editor" on the row
   *  (StageGroups.tsx StageFileRow) */
  hunkActions?: HunkActions;
  actions?: ReactNode;
}) {
  const t = useT();
  const mine = useReview(sessionId ?? "").filter((c) => c.path === (reviewPath ?? path));
  const notes = mine.filter((c) => !c.finding).length;
  const found = findings ? mine.flatMap((c) => (c.finding ? [c.finding] : [])) : [];
  const worst = worstSeverity(found);
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  const seq = useRef(0);
  const read = async () => {
    const n = ++seq.current;
    try {
      const d = await loadDiff();
      if (n !== seq.current) return;
      setDiff(d);
      setErr(false);
    } catch {
      if (n === seq.current) setErr(true);
    }
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && diff == null && !err) void read();
  };
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    if (open) void read();
    else {
      seq.current++;
      setDiff(null);
      setErr(false);
    }
    // (only a new version reads again)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  const Icon = status === "A" ? FilePlus : status === "D" ? FileMinus : FileText;
  const word = status === "A" ? t("chat.turn.added") : status === "D" ? t("chat.turn.deleted") : null;
  const shown = open && !onJump;
  const { name, dir } = pathParts(path);
  const openable = onOpen && status !== "D";
  return (
    <div>
      <div className={cn("group/file flex min-w-0 items-center rounded-md hover:bg-accent", shown && "bg-accent/60")}>
        <button
          type="button"
          onClick={onJump ?? toggle}
          aria-expanded={onJump ? undefined : open}
          className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left text-label focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <Icon className={cn("size-3.5 shrink-0", status === "A" ? "text-ok" : status === "D" ? "text-destructive" : "text-muted-foreground")} aria-hidden />
          {/* narrow panels: the folder shortens first, the file name stays */}
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5" title={onJump ? t("diffs.goTo", { file: path }) : word ? `${path} (${word})` : path}>
            <span className="max-w-full shrink-0 truncate">{name}</span>
            {word && <span className="sr-only">{word}</span>}
            {dir && <span className="min-w-0 truncate text-caption text-muted-foreground">{dir}</span>}
          </span>
          {notes > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-caption text-muted-foreground" title={t("ws.review.count", { n: notes })}>
              <MessageSquareText className="size-3" aria-hidden />
              {notes}
            </span>
          )}
          {worst && (
            <span title={t("dr.badge", { n: found.length })} className="flex shrink-0" data-findings-badge={found.length}>
              <SeverityChip severity={worst} className="tabular-nums">
                <ScanSearch className="size-2.5" aria-hidden />
                {found.length}
              </SeverityChip>
            </span>
          )}
          {status === "U" && <span className="text-caption text-destructive">{t("diffs.conflict")}</span>}
          <span className={cn("flex shrink-0 gap-2 text-caption tabular-nums", (actions || openable) && "group-hover/file:hidden group-has-[[data-row-actions]_:focus-visible]/file:hidden")}>
            {added > 0 && <span className="text-ok">+{added}</span>}
            {removed > 0 && <span className="text-destructive">−{removed}</span>}
          </span>
        </button>
        {/* in the counts' place while the row is pointed at or a button in it has the focus */}
        {(actions || openable) && (
          <span className="flex w-0 shrink-0 items-center gap-0.5 overflow-hidden group-hover/file:w-auto group-hover/file:pr-0.5 has-[:focus-visible]:w-auto has-[:focus-visible]:pr-0.5" data-row-actions>
            {actions}
            {openable && (
              <button type="button" onClick={onOpen} aria-label={t("chat.turn.openInEditor")} title={t("chat.turn.openInEditor")} className={FILE_ROW_BTN}>
                <Code2 />
              </button>
            )}
          </span>
        )}
      </div>
      {shown && (
        <div className="mb-1.5 mt-0.5 px-1.5">
          {diff != null ? (
            diff.trim() ? (
              <DiffView text={diff} review={sessionId ? { sessionId, path: reviewPath ?? path, findings } : undefined} hunkActions={hunkActions} />
            ) : (
              <div className="text-caption text-muted-foreground">{t("chat.turn.binary")}</div>
            )
          ) : err ? (
            <div className="text-caption text-muted-foreground">{t("chat.turn.diffFailed")}</div>
          ) : (
            <div className="text-caption text-muted-foreground">{t("chat.turn.diffLoading")}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** a button on a file's row: 24px, on the row's own hover tone */
export const FILE_ROW_BTN =
  "flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5";

/** confirm (with the files touched since) → revert one turn's file changes */
export async function undoTurnFlow(
  sessionId: string,
  idx: number,
  t: ReturnType<typeof useT>,
  onSession: (s: Session) => void
) {
  try {
    const prev = await api.undoPreview(sessionId, idx);
    let msg = t("chat.turn.undoBody", { n: prev.total ?? prev.files.length });
    if (prev.changed_since.length) {
      msg += "\n\n" + t("chat.turn.undoConflict", { files: prev.changed_since.slice(0, 6).join(", ") });
    }
    // a turn that changed extra folders: the confirmation names every folder
    if (prev.extra?.length) msg = undoMessage(t, prev);
    // what gets deleted, what is left alone, and a check that couldn't be made
    msg += undoNotes(t, prev);
    if (!(await confirmDialog(msg, t("chat.turn.undoTitle"), { yes: "undo" }))) return;
    onSession(await api.undoTurn(sessionId, idx));
    toast.success(t("chat.turn.undoDone"));
  } catch (e) {
    toast.error(t("chat.turn.undoFailed", { error: String(e) }));
    // an undo that stopped half way has put some folders back: show where it got to
    void api.getSession(sessionId).then((s) => s && onSession(s), () => {});
  }
}

/** Under an answer: what the last turn changed (TurnResult), then the row with
 *  the answer's actions and the turn's model, time and tokens. An older
 *  turn's files are on that row; they expand into diff cards read from the
 *  turn's checkpoints. */
export const TurnFooter = memo(function TurnFooter({
  sessionId,
  idx,
  meta,
  ts,
  running,
  onSession,
  onOpenFile,
  session,
  latest,
  onReviewTurn,
  editing,
  actions,
}: {
  sessionId: string;
  idx: number;
  meta: TurnMeta;
  /** the answer's own actions (copy, fork, pin…): first on the row */
  actions?: React.ReactNode;
  /** when the turn ended (epoch s) — prices can change by date */
  ts?: number;
  running: boolean;
  onSession: (s: Session) => void;
  /** a changed file → the editor (absolute path) */
  onOpenFile?: (path: string) => void;
  /** the open session and whether this is its latest turn (the check's chip and output) */
  session?: Session;
  latest?: boolean;
  /** the latest turn's diffs on one page (absent where there is none) */
  onReviewTurn?: () => void;
  /** an older message is being edited (only told to the latest turn) */
  editing?: boolean;
}) {
  const t = useT();
  const ck = useTurnCheck({ session, idx, meta, latest, running });
  // every folder's rows (the session's own first); extra folders are grouped below
  const files = turnAllFiles(meta);
  const grouped = hasExtraFiles(meta);
  // big turns keep only the first rows; the count (and undo) cover all
  const fileCount = turnFileCount(meta);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const tokens = (meta.tokens_in ?? 0) + (meta.tokens_out ?? 0);
  // no usage from the CLI: the reply's length stands in, marked as a guess
  const tokensEst = tokens ? 0 : (meta.tokens_est ?? 0);
  const canUndo = turnCanUndo(meta);
  const added = files.reduce((a, f) => a + f.added, 0);
  const removed = files.reduce((a, f) => a + f.removed, 0);
  // the last turn's changes have a card of their own (TurnResult.tsx); an
  // older one's are on its hover row
  const result = !!latest && !running && files.length > 0;

  const undo = async () => {
    setBusy(true);
    await undoTurnFlow(sessionId, idx, t, onSession);
    setBusy(false);
  };

  // the steps are behind the turn's own line above the answer;
  // a stopped turn's own line says how long it ran
  const parts = [meta.stopped ? "" : fmtDuration(meta.duration_ms, t)].filter(Boolean);
  const effort =
    !meta.effort || meta.effort === "default" ? null : isThinkingOff(meta.effort) ? t("chat.turn.thinkingOff") : effortLabel(meta.effort, t);
  // the row names the model as people say it; its id and level as sent are on hover
  const modelTip = [
    t("chat.turn.modelTitle"),
    [meta.model, meta.effort && t("chat.turn.effort", { e: meta.effort === "default" ? t("chat.effort.default") : effortLabel(meta.effort, t) })].filter(Boolean).join(" · "),
  ].join("\n");
  // the share of the input the provider read from its prompt cache — how
  // well the context carried over from the previous turns
  const cachedPct =
    meta.tokens_in && meta.tokens_cached ? Math.round((meta.tokens_cached / meta.tokens_in) * 100) : 0;
  const cost = turnCostInfo(meta, ts ? ts * 1000 : undefined);
  // just the count on the row (owner, 2026-10-27: the line read as too much);
  // the split, the cache's share and the price are on hover
  const costTip = cost
    ? `≈ ${fmtCost(cost.usd, currentLang())} — ${cost.source === "cli" ? t("ws.cost.tipCli") : t("ws.cost.tip", { date: PRICES_CHECKED })}`
    : null;
  const tokenTip = [
    cachedPct
      ? t("chat.turn.tokensTitleCached", {
          in: fmtTokens(meta.tokens_in ?? 0),
          cached: fmtTokens(meta.tokens_cached ?? 0),
          pct: cachedPct,
          out: fmtTokens(meta.tokens_out ?? 0),
        })
      : t("chat.turn.tokensTitle", { in: fmtTokens(meta.tokens_in ?? 0), out: fmtTokens(meta.tokens_out ?? 0) }),
    costTip,
  ]
    .filter(Boolean)
    .join("\n");
  const tokenPart = tokens ? (
    <span className="inline-flex items-center gap-1 tabular-nums" title={tokenTip} aria-label={`${t("chat.turn.tokens", { n: fmtTokens(tokens) })}. ${tokenTip}`}>
      <Coins className="size-3 shrink-0" aria-hidden />
      {fmtTokens(tokens)}
    </span>
  ) : tokensEst ? (
    <span title={t("chat.tokens.estTitle")}>{t("chat.tokens.est", { n: fmtTokens(tokensEst) })}</span>
  ) : null;
  // where the time went — Renviel's own share vs the CLI + model
  const ms = (n: number) => (n < 1000 ? `${n} ms` : t("chat.turn.sec", { n: dec((n / 1000).toFixed(1)) }));
  const timingTip =
    meta.prep_ms != null
      ? [
          t("ws.turn.timing.prep", { t: ms(meta.prep_ms) }),
          meta.first_ms != null ? t("ws.turn.timing.first", { t: ms(meta.first_ms) }) : null,
          meta.wrap_ms != null ? t("ws.turn.timing.wrap", { t: ms(meta.wrap_ms) }) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined;

  const fileRows = () =>
    grouped ? (
      // the turn changed files in an extra folder: one group per folder, each diff from its own checkpoints
      <TurnFileList
        meta={meta}
        mainDir={meta.workdir}
        row={(f, folder) => {
          const abs = absPath(folder, meta.workdir ?? undefined, f.path);
          return (
            <FileChangeRow
              key={`${folder ?? ""}:${f.path}`}
              loadDiff={() => api.turnDiff(sessionId, idx, f.path, folder)}
              {...f}
              sessionId={sessionId}
              reviewPath={folder ? abs : undefined}
              onOpen={onOpenFile && abs ? () => onOpenFile(abs) : undefined}
            />
          );
        }}
      />
    ) : (
      files.map((f) => (
        <FileChangeRow
          key={f.path}
          loadDiff={() => api.turnDiff(sessionId, idx, f.path)}
          {...f}
          sessionId={sessionId}
          onOpen={onOpenFile && meta.workdir ? () => onOpenFile(`${meta.workdir}/${f.path}`) : undefined}
        />
      ))
    );

  return (
    <div className="mt-1 w-full max-w-[92%] self-start pl-10">
      {/* pictures and pages the turn made, to look at right here */}
      <TurnOutputs sessionId={sessionId} meta={meta} onOpenFile={onOpenFile} />
      {result && (
        <TurnResult
          sessionId={sessionId}
          meta={meta}
          count={fileCount}
          added={added}
          removed={removed}
          open={open}
          onToggle={() => setOpen((o) => !o)}
          badge={ck.badge}
          onReview={onReviewTurn}
          onUndo={canUndo ? undo : undefined}
          busy={busy}
          editing={editing}
        >
          {fileRows()}
        </TurnResult>
      )}
      {result && ck.panel}
      {/* the turn's details only while its message is hovered or focused
          (owner, 2026-10-27: shown under every answer the chat read as crowded);
          open file list, a failed check or a running check keep it shown */}
      <div className="flex flex-wrap items-center gap-x-2.5 text-caption text-muted-foreground">
      {/* always in sight: an answer that was cut short reads as a whole one */}
      {meta.stopped && (
        <span className="flex h-6 items-center gap-1.5" data-testid="turn-stopped">
          <Square className="size-3 shrink-0" aria-hidden />
          {t("chat.turn.stopped", { t: fmtDuration(meta.duration_ms, t) })}
        </span>
      )}
      <div
        className={cn(
          "flex min-h-6 flex-wrap items-center gap-x-2.5 gap-y-1 transition-opacity duration-150",
          result && "mt-1",
          (result || !open) && !ck.panel && "opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100"
        )}
      >
        {actions && <span className="-ml-1 flex items-center gap-0.5">{actions}</span>}
        {/* which model (and reasoning effort) produced this answer */}
        {(meta.model || effort) && (
          <span className="flex items-center gap-1" title={modelTip}>
            <Cpu className="size-3 shrink-0" aria-hidden />
            <span>{[meta.model ? modelName(meta.model) : t("chat.turn.defaultModel"), effort].filter(Boolean).join(" · ")}</span>
          </span>
        )}
        <span title={timingTip} className="flex items-center gap-1 empty:hidden">
          {parts.join(" · ")}
          {tokenPart && (
            <>
              {parts.length > 0 && <span aria-hidden>·</span>}
              {tokenPart}
            </>
          )}
          {/* the price rides on the token count's hover; alone only without one */}
          {cost != null && !tokens && (
            <>
              {parts.length > 0 && <span aria-hidden>·</span>}
              <CostLabel cost={cost} />
            </>
          )}
        </span>
        {!result && files.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className={cn(
              "flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-accent hover:text-foreground",
              meta.reverted && "line-through opacity-70"
            )}
          >
            {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            {fileCount === 1 ? t("chat.turn.file") : t("chat.turn.files", { n: fileCount })}
            <span className="tabular-nums text-ok">+{added}</span>
            <span className="tabular-nums text-destructive">−{removed}</span>
          </button>
        )}
        {!result && meta.reverted && (
          <span className="flex items-center gap-1 text-warn">
            <Undo2 className="size-3" aria-hidden /> {t("chat.turn.undone")}
          </span>
        )}
        {!result && canUndo && (
          <button
            type="button"
            disabled={busy || running}
            onClick={undo}
            className="flex size-6 items-center justify-center rounded-md hover:bg-accent hover:text-foreground disabled:opacity-50"
            title={running ? t("chat.turn.undoBusy") : t("chat.turn.undo")}
            aria-label={t("chat.turn.undo")}
          >
            <RotateCcw className="size-3.5" aria-hidden />
          </button>
        )}
        <UntrackedChip meta={meta} />
        {!(result && ck.badge) && ck.chip}
      </div>
      </div>
      {!result && ck.panel}
      {!result && open && files.length > 0 && <div className="mt-1.5 rounded-lg border border-border bg-muted/20 p-1">{fileRows()}</div>}
    </div>
  );
});

/* ---------------------------------------------------- second opinion */

export { READ_ONLY_PROVIDERS };

/** signed-in profiles offered for switching / second opinions */
export function ProfilePicker({
  profiles,
  currentId,
  title,
  readOnlyOnly = false,
  onPick,
  onClose,
}: {
  profiles: Profile[];
  currentId: string;
  title: string;
  readOnlyOnly?: boolean;
  onPick: (p: Profile) => void;
  onClose: () => void;
}) {
  const t = useT();
  // signed in = a detected account (every profile has a home_dir, so that
  // let an abandoned, never-finished sign-in through)
  const list = profiles.filter(
    (p) => p.id !== currentId && p.account_hint && (!readOnlyOnly || READ_ONLY_PROVIDERS.includes(p.provider))
  );
  const [sel, setSel] = useState(0);
  // the composer keeps focus → keys are caught on window (capture) first
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const k = e.key;
      if (k !== "Escape" && k !== "ArrowDown" && k !== "ArrowUp" && k !== "Enter") return;
      if (k === "Enter" && (e.shiftKey || !list.length)) return;
      e.preventDefault();
      e.stopPropagation();
      if (k === "Escape") onClose();
      else if (k === "ArrowDown") setSel((i) => Math.min(i + 1, list.length - 1));
      else if (k === "ArrowUp") setSel((i) => Math.max(i - 1, 0));
      else onPick(list[Math.min(sel, list.length - 1)]);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [list, sel, onClose, onPick]);
  return (
    <div className="absolute bottom-full left-0 right-0 z-30 mb-1.5 overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-label text-muted-foreground">
        {readOnlyOnly ? <ShieldCheck className="size-3.5" aria-hidden /> : null}
        <span className="flex-1">{title}</span>
        <button type="button" onClick={onClose} aria-label={t("chat.cancel")} className="rounded p-0.5 hover:bg-accent">
          <X className="size-3.5" />
        </button>
      </div>
      {list.length === 0 ? (
        <div className="px-3 py-3 text-label text-muted-foreground">{t("chat.second.none")}</div>
      ) : (
        list.map((p, i) => (
          <button
            key={p.id}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(p);
            }}
            onMouseEnter={() => setSel(i)}
            className={cn("flex w-full items-center gap-2.5 px-3 py-2 text-left text-body", i === sel && "bg-accent")}
          >
            <ProviderLogo provider={p.provider} />
            <span className="font-medium">{providerName(p.provider)}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {accountName(p) !== providerName(p.provider) ? accountName(p) : ""}
            </span>
            {accountDetail(p, list) && <span className="truncate text-caption text-muted-foreground">{accountDetail(p, list)}</span>}
          </button>
        ))
      )}
    </div>
  );
}

/* Duo, the second opinion's own voice (lib/agents.ts DUO), speaks every second
   opinion; its face is the card's only colour (owner, 2026-12-22) */

function SecondHeader({
  provider,
  label,
  extra,
  running,
  says,
}: {
  provider?: Provider | null;
  label?: string | null;
  extra?: React.ReactNode;
  running?: boolean;
  /** what Duo does, when it isn't a plain second opinion ("reviewed the changes") */
  says?: string;
}) {
  const t = useT();
  // thinking while it runs; "done" when it finished in front of the person,
  // a quiet idle on a row from earlier
  const [finishedHere, setFinishedHere] = useState(false);
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running) setFinishedHere(true);
    was.current = running;
  }, [running]);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground">
      <AgentAvatar face={DUO} size={22} state={running ? "think" : finishedHere ? "done" : "idle"} />
      <span title={`${t("chat.second.title")} · ${t("agents.role.second")}`}>
        <b className="font-semibold text-foreground">{DUO.name}</b>{" "}
        {says ?? (running ? t("agents.secondRunning") : t("agents.secondSays"))}
      </span>
      {provider && <ProviderLogo provider={provider} />}
      <span className="truncate">
        {provider ? providerName(provider) : ""}
        {label && (!provider || label !== providerName(provider)) ? ` · ${label}` : ""}
      </span>
      <span className="flex items-center gap-1 rounded-full border border-border px-1.5 py-px text-caption">
        <ShieldCheck className="size-3" aria-hidden /> {t("chat.second.readOnlyBadge")}
      </span>
      <span className="flex-1" />
      {extra}
    </div>
  );
}

/** a stored second opinion — "continue with this account" switches to it.
 *  With `review` it answered a diff review: its findings went onto the diff,
 *  so the card shows the rest of the answer and says what came of them. */
export function SecondOpinionCard({
  m,
  label,
  onContinue,
  review,
  onShowReview,
}: {
  m: ChatMsg;
  /** the account's name as it is shown everywhere; else the stored label */
  label?: string | null;
  onContinue?: () => void;
  review?: ReviewRun | null;
  /** the Changes panel, where the findings are (the main window only) */
  onShowReview?: () => void;
}) {
  const t = useT();
  const text = useMemo(() => {
    // Claude's reviewer stores its findings as JSON: the card says how many
    if (m.detail === CLAUDE_REVIEW) {
      const n = parseClaudeReview(m.text, { workdir: "", extra: [] }).findings.length;
      return n ? t(n === 1 ? "arv.claudeReview.foundOne" : "arv.claudeReview.found", { n }) : t("arv.claudeReview.clean");
    }
    return review?.status === "findings" ? replySummary(m.text, m.detail === CODEX_REVIEW) : m.text;
  }, [review?.status, m.text, m.detail, t]);
  return (
    <div className={cn(ANSWER_W, CARD_SURFACE, "px-4 py-3")}>
      <SecondHeader
        says={review ? t("dr.card.says") : undefined}
        provider={m.provider}
        label={label ?? m.profile_label}
        extra={
          onContinue && (
            <button
              type="button"
              onClick={onContinue}
              className="rounded-md px-1.5 py-0.5 text-caption font-medium text-foreground hover:bg-accent"
            >
              {t("chat.second.continue")}
            </button>
          )
        }
      />
      {text && <div data-answer="" className="msg-body mt-1.5 text-body leading-relaxed" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />}
      {review && <ReviewNote run={review} onShow={onShowReview} />}
    </div>
  );
}

/** the second opinion while it streams. It reads its own stream
 *  (lib/live-store.ts `secondLive`) and draws it like the running answer
 *  (StreamBody: at most every STREAM_MS, part by part, superseded markdown
 *  dropped from the cache); the whole answer went through renderMarkdown on
 *  every piece, and each intermediate pushed the transcript's cached html
 *  out of the cache. The stored reply is rendered once, after `done`. */
export const SecondOpinionLive = memo(function SecondOpinionLive({
  provider,
  label,
  sessionId,
  onStop,
  review,
}: {
  provider: Provider;
  label: string;
  /** whose second opinion: its streamed events */
  sessionId: string;
  onStop: () => void;
  /** it is a diff review (the Changes panel's Review) */
  review?: boolean;
}) {
  const t = useT();
  const events = useSecondEvents(sessionId);
  const text = useMemo(
    () =>
      events
        .filter((e): e is Extract<StreamEvent, { type: "text" }> => e.type === "text")
        .map((e) => e.text)
        .join("\n\n"),
    [events]
  );
  return (
    <div className={cn(ANSWER_W, CARD_SURFACE, "px-4 py-3")}>
      <SecondHeader
        provider={provider}
        label={label}
        running
        says={review ? t("dr.card.running") : undefined}
        extra={
          <button
            type="button"
            onClick={onStop}
            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption hover:bg-accent"
          >
            <Square className="size-2.5 fill-current" aria-hidden /> {t("chat.second.stop")}
          </button>
        }
      />
      {text ? (
        <StreamBody text={text} className="mt-1.5" />
      ) : (
        <div className="mt-1.5 flex items-center gap-2 text-label text-muted-foreground">
          <DotMatrixLoader size={18} label="" />
          {t("chat.second.running", { label })}
        </div>
      )}
    </div>
  );
});

/* ------------------------------------------------------------ queue */

// the queue's cards (edit in place, reorder, remove, send now, steer) are
// QueueCards.tsx; the rules behind them are lib/queue.ts
export { QueueList } from "./QueueCards";
export type { QueuedMsg } from "@/lib/queue";
