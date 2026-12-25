import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  CircleX,
  ExternalLink,
  Eye,
  GitMerge,
  GitMergeConflict,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Loader2,
  MessageSquareText,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { api, CheckRun, confirmDialog, GitInfo, MergeMethod, PrDetail, PrPanelData, Session } from "../api";
import { withGitConsent } from "@/lib/git-consent";
import { useT, type I18nKey } from "../i18n";
import { prBehind } from "@/lib/next-step";
import { cn } from "@/lib/utils";
import { ICON_BTN_SM } from "@/lib/chrome";
import { addToDraft } from "@/lib/drafts";
import { inRepository } from "@/lib/multi-repo";
import { isWatched, onWatchChange, setWatched, snapOf } from "@/lib/pr-watch";
import {
  failingChecksPrompt,
  ghErrorText,
  groupChecks,
  mergeBadge,
  mergeBlock,
  mergeWarnings,
  panelHint,
  POLL_MS,
  prStateBadge,
  prSummary,
  reviewBadge,
  reviewFeedbackPrompt,
  SETTLE_POLL_MS,
  shouldPoll,
  unstable,
  type Tone,
} from "@/lib/pr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox, Radio } from "@/components/ui/checkbox";
import { NoteLine } from "./NoteLine";
import { CheckList } from "./PrChecks";

// The pull-request part of Source Control (over github.rs): the branch's PR
// as one line of the panel's foot with what comes next, and opened its review
// state, the checks grouped fail / pending / pass, the two "send to the agent"
// actions (they only fill the composer: the person sends) and Merge….

const DOT: Record<Tone, string> = { ok: "bg-ok", bad: "bg-destructive", warn: "bg-warn", muted: "bg-muted-foreground" };

/** one run of a check: run again it has another address */
const checkId = (c: { link: string; workflow: string; name: string }) => c.link || `${c.workflow}\t${c.name}`;

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
/** the summary that says the same as the merge state */
const MERGE_SAID: Partial<Record<string, string>> = {
  "ws.pr.sum.conflicts": "ws.pr.mergeable.conflicts",
  "ws.pr.sum.behind": "ws.pr.mergeable.behind",
  "ws.pr.sum.blocked": "ws.pr.mergeable.blocked",
  "ws.pr.sum.unstable": "ws.pr.mergeable.unstable",
};

/** beside the pull request's number and its red mark, a narrow line says it shorter */
const SHORT: Partial<Record<string, I18nKey>> = {
  "ws.pr.sum.fail": "ws.pr.sum.short.fail",
  "ws.pr.sum.failOne": "ws.pr.sum.short.failOne",
};

/** one thing that is so: words, never a shape that looks like a button */
function Fact({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])} aria-hidden />
      {children}
    </span>
  );
}

/** what stands in the way, told apart without the words (a narrow line has
 *  no room for them) and without the colour */
function SumMark({ sum }: { sum: ReturnType<typeof prSummary> }) {
  if (sum.busy) return <Loader2 className="size-3 shrink-0 animate-spin text-warn" aria-hidden />;
  const Mark = sum.key.startsWith("ws.pr.sum.fail") ? CircleX : sum.key === "ws.pr.sum.conflicts" ? GitMergeConflict : sum.key === "ws.pr.sum.changes" ? MessageSquareText : null;
  if (Mark) return <Mark className="size-3.5 shrink-0 text-destructive" aria-hidden />;
  return <span className={cn("size-1.5 shrink-0 rounded-full", DOT[sum.tone])} aria-hidden />;
}

const METHOD_KEY: Record<MergeMethod, { label: "ws.pr.merge.squash" | "ws.pr.merge.merge" | "ws.pr.merge.rebase"; desc: "ws.pr.merge.squash.desc" | "ws.pr.merge.merge.desc" | "ws.pr.merge.rebase.desc" }> = {
  squash: { label: "ws.pr.merge.squash", desc: "ws.pr.merge.squash.desc" },
  merge: { label: "ws.pr.merge.merge", desc: "ws.pr.merge.merge.desc" },
  rebase: { label: "ws.pr.merge.rebase", desc: "ws.pr.merge.rebase.desc" },
};

const METHOD_STORE = "renviel-merge-method";
function savedMethod(): MergeMethod {
  try {
    const m = localStorage.getItem(METHOD_STORE);
    if (m === "squash" || m === "merge" || m === "rebase") return m;
  } catch {
    /* not remembered */
  }
  return "squash";
}

/** Method + "delete the branch", the warnings GitHub's state gives, then
 *  `gh pr merge` (never --admin: a merge the branch rules refuse comes back
 *  as an error, and nothing is forced). */
function MergeDialog({
  open,
  onOpenChange,
  session,
  folder,
  worktree,
  pr,
  checks,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  session: Session;
  /** the extra folder whose repository this is (undefined = the session's own) */
  folder?: string;
  /** the checkout is a branch folder: gh leaves the local branch alone there */
  worktree: boolean;
  pr: PrDetail;
  checks: CheckRun[];
  onDone: () => void;
}) {
  const t = useT();
  const [method, setMethod] = useState<MergeMethod>(savedMethod);
  // a branch Renviel made is throwaway: the usual wish
  const [del, setDel] = useState(pr.head.startsWith("renviel/"));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setDel(pr.head.startsWith("renviel/") && !pr.cross_repo);
  }, [open, pr.head, pr.cross_repo]);
  const warnings = mergeWarnings(pr, checks);

  const merge = async () => {
    setBusy(true);
    try {
      try {
        localStorage.setItem(METHOD_STORE, method);
      } catch {
        /* not remembered */
      }
      // the commit this dialog describes is the one that merges; deleting the
      // branch runs git in the repository, so its push consent is asked first
      const r = await withGitConsent(
        (allow) => api.gitPrMerge(session.id, pr.number, method, del && !pr.cross_repo, pr.head_oid, allow, folder),
        confirmDialog,
      );
      if (!r) return;
      if (r.merged) {
        toast.success(t("ws.pr.merge.done", { n: pr.number }), { description: r.note ? t("ws.pr.merge.note", { note: r.note }) : undefined });
      } else {
        toast.info(t("ws.pr.merge.queued", { note: r.note ?? "" }));
      }
      onOpenChange(false);
      onDone();
    } catch (e) {
      toast.error(t("ws.pr.merge.failed", { error: ghErrorText(e, t) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("ws.pr.merge.title", { n: pr.number })}</DialogTitle>
          <DialogDescription className="truncate" title={pr.title}>
            {pr.title}
          </DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-1.5" disabled={busy}>
          <legend className="mb-1 text-label font-medium">{t("ws.pr.merge.method")}</legend>
          {(["squash", "merge", "rebase"] as const).map((m) => (
            <label
              key={m}
              className={cn(
                "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-body transition-colors hover:bg-accent/50",
                method === m ? "border-ring bg-accent/40" : "border-border"
              )}
            >
              <Radio name="merge-method" className="mt-0.5" checked={method === m} onChange={() => setMethod(m)} />
              <span>
                <span className="block font-medium">{t(METHOD_KEY[m].label)}</span>
                <span className="block text-label text-muted-foreground">{t(METHOD_KEY[m].desc, { base: pr.base })}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label className={cn("flex items-start gap-2 text-body", pr.cross_repo && "opacity-50")}>
          <Checkbox className="mt-0.5" checked={del && !pr.cross_repo} disabled={busy || pr.cross_repo} onChange={(e) => setDel(e.target.checked)} />
          <span>
            {t("ws.pr.merge.deleteBranch")}
            <span className="block text-label text-muted-foreground">
              {worktree ? t("ws.pr.merge.deleteBranch.hintWorktree") : t("ws.pr.merge.deleteBranch.hintRepo", { base: pr.base })}
            </span>
          </span>
        </label>
        {warnings.length > 0 && (
          <ul className="flex flex-col gap-1">
            {warnings.map((w) => (
              <li key={w.key}>
                <NoteLine>{t(w.key, w.vars)}</NoteLine>
              </li>
            ))}
          </ul>
        )}
        <p className="text-label text-muted-foreground">{t("ws.pr.merge.rules")}</p>
        <DialogFooter>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("ws.common.cancel")}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void merge()}>
            {busy ? <Loader2 className="animate-spin" /> : <GitMerge />}
            {busy ? t("ws.pr.merge.merging") : t("ws.pr.merge.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What the pull request waits for next, as the foot's button. */
export interface PrNext {
  kind: "checks" | "review" | "merge";
  label: string;
  title?: string;
  busy: boolean;
  disabled: boolean;
  /** done once already for this state of the pull request */
  quiet: boolean;
  run: () => void;
}

/** The branch's pull request for a repository's foot (SourceControl.tsx):
 *  `line` = its number and state in one button that opens `detail` (`full` =
 *  with the state in words); `next` = what comes next; `hint` = why there is
 *  none to show. `panel` = what `git_pr_panel` last said (null = not read
 *  yet); `onRefresh` reads it again; `visible` = the panel's tab is shown
 *  (the checks are re-read by themselves only then, and only while one is
 *  still running). `folder` = the extra folder whose repository it is
 *  (multi_repo.rs): every call names it, and the prompts say which one. */
export function usePullRequest({
  session,
  folder,
  worktree = !!session.worktree,
  info,
  panel,
  loading,
  loadedAt,
  running,
  visible,
  settling,
  onlyNext,
  onRefresh,
  onMerged,
}: {
  session: Session;
  folder?: string;
  /** a branch folder (the session's own branch, or a linked worktree) */
  worktree?: boolean;
  info: GitInfo | null;
  panel: PrPanelData | null;
  loading: boolean;
  /** when `panel` was read (ms) */
  loadedAt: number;
  running: boolean;
  visible: boolean;
  /** something was just pushed: checks may be on their way */
  settling: boolean;
  /** the foot shows `next` now (else it asks for a commit or a push, and
   *  `detail` has every action) */
  onlyNext: boolean;
  onRefresh: () => void;
  /** the pull request was merged — the branch state changed too */
  onMerged: () => void;
}): { hint: string | null; line: ((full: boolean) => ReactNode) | null; next: PrNext | null; detail: ReactNode; dialog: ReactNode } {
  const t = useT();
  const sid = session.id;
  const [busy, setBusy] = useState<null | "checks" | "review">(null);
  // the pull request, at its commit, the merge dialog was opened for: another
  // one that comes to stand here never opens it
  const [mergeFor, setMergeFor] = useState<string | null>(null);
  // what was put in the message already: its button is no longer what is next.
  // Checks by what was added: one that fails later is news
  const [addedReview, setAddedReview] = useState<string | null>(null);
  const [addedChecks, setAddedChecks] = useState<ReadonlySet<string>>(new Set());
  // changes were asked for, and no comment is left to add: the reviewer's turn
  const [noReview, setNoReview] = useState<string | null>(null);
  const [showChecks, setShowChecks] = useState<boolean | null>(null);
  // folded to one line until it is opened; another session's starts folded
  const [openOf, setOpenOf] = useState<string | null>(null);
  const unfolded = openOf === sid;
  const [windowVisible, setWindowVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const h = () => setWindowVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, []);

  // "Watch" (lib/pr-watch.ts): only the session's own repository's pull request
  const watched = useSyncExternalStore(onWatchChange, () => isWatched(sid));

  const checks = panel?.checks ?? [];
  const g = useMemo(() => groupChecks(checks), [checks]);
  const pending = g.pending.length;

  const prKey = panel?.pr ? `${panel.pr.number} ${panel.pr.head_oid}` : null;
  useEffect(() => {
    if (mergeFor !== null && mergeFor !== prKey) setMergeFor(null);
  }, [mergeFor, prKey]);

  // checks not listed yet, or still running: read again, only while it is on screen
  const isOpen = panel?.pr?.state === "OPEN";
  // just pushed: what was read of it is still about the commit before
  const stale = isOpen && !!info && prBehind(info, panel!.pr!);
  const behind = settling && stale;
  const awaited = behind || (settling && isOpen && !checks.length);
  const unread = isOpen && panel?.message != null;
  useEffect(() => {
    if (!shouldPoll({ visible, windowVisible, pending, loading, settling: awaited, unread })) return;
    const id = setInterval(onRefresh, awaited ? SETTLE_POLL_MS : POLL_MS);
    return () => clearInterval(id);
  }, [visible, windowVisible, pending, loading, awaited, unread, onRefresh]);
  // back on screen after a while: what ran meanwhile may have finished
  useEffect(() => {
    if (visible && windowVisible && (pending > 0 || stale) && Date.now() - loadedAt > POLL_MS) onRefresh();
    // only when the panel / window comes back
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, windowVisible]);

  const none = { line: null, next: null, detail: null, dialog: null };
  if (!panel) return { ...none, hint: null };
  if (!panel.pr) {
    const hint = panelHint(panel.status, panel.message, panel.forge);
    return { ...none, hint: hint ? t(hint.key, hint.vars) : null };
  }

  const pr = panel.pr;
  const state = prStateBadge(pr);
  // a merged or closed pull request has no decision left to wait for
  const review = pr.state === "OPEN" ? reviewBadge(pr) : null;
  const merge = mergeBadge(pr);
  const block = mergeBlock(pr, running, t);
  const Icon = pr.state === "MERGED" ? GitMerge : pr.state === "CLOSED" ? GitPullRequestClosed : pr.draft ? GitPullRequestDraft : GitPullRequest;
  const open = pr.state === "OPEN";
  const expanded = showChecks ?? (g.fail.length > 0 || pending > 0);
  const failedFirst = g.fail.length > 0;

  const run = async (what: "checks" | "review") => {
    setBusy(what);
    try {
      if (what === "checks") {
        const failed = await api.gitPrFailingLogs(sid, folder);
        if (!failed.length) {
          toast.info(t("ws.pr.noFailing"));
          // they pass by now: the line says so
          onRefresh();
          return;
        }
        addToDraft(sid, inRepository(failingChecksPrompt(pr, failed, t), folder, t), [], undefined, true);
        setAddedChecks((was) => new Set([...was, ...failed.map(checkId)]));
      } else {
        const fb = await api.gitPrReviewFeedback(sid, folder);
        if (!fb.threads.length && !fb.reviews.length) {
          toast.info(t("ws.pr.noReview"));
          setNoReview(prKey);
          onRefresh();
          return;
        }
        const where = { root: info?.root ?? null, workdir: folder ?? session.workdir, outside: !!folder };
        addToDraft(sid, inRepository(reviewFeedbackPrompt(pr, fb, where, t), folder, t), [], undefined, true);
        setAddedReview(prKey);
      }
      toast.success(t("ws.pr.added"));
    } catch (e) {
      toast.error(t("ws.git.failed", { what: t(what === "checks" ? "ws.pr.sendChecks" : "ws.pr.sendReview"), error: ghErrorText(e, t) }));
    } finally {
      setBusy(null);
    }
  };

  const said = prSummary(pr, checks);
  // (nothing listed yet is not "nothing to wait for")
  const sum: typeof said = behind || (awaited && said.key === "ws.pr.state.open") ? { key: "ws.pr.sum.settling", tone: "warn", busy: true } : said;
  // the one thing the pull request waits for from the person; nothing while
  // its checks run or somebody else is to act
  const kind: PrNext["kind"] | null = !open || behind ? null : failedFirst ? "checks" : pr.review_decision === "CHANGES_REQUESTED" ? (noReview === prKey ? null : "review") : sum.tone === "ok" && !pr.auto_merge && !unread ? "merge" : null;
  const step = (k: PrNext["kind"]): PrNext =>
    k === "merge"
      ? { kind: k, label: t("ws.pr.mergeBtn"), title: block ?? undefined, busy: false, disabled: !!block, quiet: false, run: () => setMergeFor(prKey) }
      : { kind: k, label: t(k === "checks" ? "chg.addChecks" : "chg.addReview"), title: t(k === "checks" ? "ws.pr.sendChecks" : "ws.pr.sendReview"), busy: busy === k, disabled: busy !== null, quiet: k === "checks" ? g.fail.every((c) => addedChecks.has(checkId(c))) : addedReview === prKey, run: () => void run(k) };

  const line = (full: boolean) => (
    <button
      type="button"
      aria-expanded={unfolded}
      aria-label={[`#${pr.number}`, t(sum.key, sum.vars), watched && !folder ? t("arv.watch") : ""].filter(Boolean).join(", ")}
      title={`${pr.title} · ${t(sum.key, sum.vars)}`}
      onClick={() => setOpenOf(unfolded ? null : sid)}
      data-pr-line
      className="flex h-7 min-w-0 first:-ml-1.5 peer-first/named:@max-[16rem]/foot:-ml-1.5 peer-first/bare:@max-[20rem]/foot:-ml-1.5 items-center gap-1.5 overflow-hidden rounded-md px-1.5 text-left text-label hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon className={cn("size-3.5 shrink-0", state.tone === "ok" ? "text-ok" : "text-muted-foreground")} aria-hidden />
      <span className="shrink-0 font-medium tabular-nums">#{pr.number}</span>
      {watched && !folder && <Eye className="size-3 shrink-0 text-muted-foreground" aria-hidden />}
      <SumMark sum={sum} />
      <span className={cn("min-w-0 truncate text-muted-foreground", !full && "hidden @[26rem]/foot:inline")}>{t(SHORT[sum.key] ?? sum.key, sum.vars)}</span>
      <ChevronDown className={cn("size-3 shrink-0 text-muted-foreground transition-transform", !unfolded && "rotate-180")} aria-hidden />
    </button>
  );
  const act = "flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-label hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
  // only what the line below and the checks don't say already
  const facts: { tone: Tone; text: string }[] = [];
  if ((!open || pr.draft) && !(onlyNext && sum.key === state.key)) facts.push({ tone: state.tone, text: t(state.key) });
  if (review && !(onlyNext && (sum.key === "ws.pr.sum.changes" || sum.key === "ws.pr.sum.review"))) facts.push({ tone: review.tone, text: t(review.key) });
  if (merge && (merge.key !== "ws.pr.mergeable.unstable" || unstable(pr, checks)) && !(onlyNext && MERGE_SAID[sum.key] === merge.key)) facts.push({ tone: merge.tone, text: t(merge.key, { base: pr.base }) });
  if (pr.auto_merge) facts.push({ tone: "muted", text: t("ws.pr.autoMerge") });
  const detail = unfolded ? (
    <div className="border-t border-border px-3.5 pb-1 pt-2.5" data-pr-open>
      <div className="flex items-start gap-0.5">
        <p className="min-w-0 flex-1 py-0.5 pr-1.5 text-label font-medium leading-snug [overflow-wrap:anywhere]">{pr.title}</p>
        {open && !folder && (
          <button
            type="button"
            aria-pressed={watched}
            aria-label={t("arv.watch")}
            title={`${t("arv.watch")}: ${t("arv.watch.tip")}`}
            data-pr-watch={watched ? "on" : "off"}
            onClick={() => {
              // starts from what is there now: only what comes later is news
              setWatched(sid, !watched, watched ? null : snapOf(panel, null));
              toast.info(t(watched ? "arv.watch.off" : "arv.watch.on", { n: pr.number }));
            }}
            className={cn(ICON_BTN_SM, FOCUS, watched && "bg-accent text-foreground")}
          >
            <Eye aria-hidden />
          </button>
        )}
        <button type="button" className={cn(ICON_BTN_SM, FOCUS)} aria-label={t("ws.pr.refresh")} title={t("ws.pr.refresh")} aria-busy={loading} onClick={onRefresh}>
          <RefreshCw className={cn(loading && "animate-[spin_600ms_linear_infinite]")} />
        </button>
        <button type="button" className={cn(ICON_BTN_SM, "-mr-1", FOCUS)} aria-label={t("ws.pr.open")} title={t("ws.pr.open")} onClick={() => void api.openUrl(pr.url).catch(() => {})}>
          <ExternalLink aria-hidden />
        </button>
      </div>
      {facts.length > 0 && (
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-muted-foreground" data-pr-facts>
          {facts.map((f) => (
            <Fact key={f.text} tone={f.tone}>
              {f.text}
            </Fact>
          ))}
        </p>
      )}
      {panel.message && <p className="mt-1.5 text-caption leading-snug text-muted-foreground">{t("ws.pr.hint.error", { error: panel.message })}</p>}

      {open && (
        <>
          <button
            type="button"
            aria-expanded={expanded}
            disabled={checks.length === 0}
            onClick={() => setShowChecks(!expanded)}
            className="mt-2 flex w-full items-center gap-1.5 text-caption text-muted-foreground enabled:hover:text-foreground"
          >
            {checks.length > 0 && (expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />)}
            <span className="font-medium text-foreground/80">{t("ws.pr.checks")}</span>
            {checks.length === 0 ? (
              <span>{t("ws.pr.checks.none")}</span>
            ) : expanded ? null : (
              <span className="flex flex-wrap items-center gap-x-2">
                {g.fail.length > 0 && <span className="text-destructive">{t("ws.pr.checks.fail", { n: g.fail.length })}</span>}
                {pending > 0 && (
                  <span className="inline-flex items-center gap-1 text-warn">
                    <Loader2 className="size-3 animate-spin" aria-hidden />
                    {t("ws.pr.checks.pending", { n: pending })}
                  </span>
                )}
                {g.pass.length > 0 && <span className="text-ok">{t("ws.pr.checks.pass", { n: g.pass.length })}</span>}
                {g.other.length > 0 && <span>{t("ws.pr.checks.other", { n: g.other.length })}</span>}
              </span>
            )}
          </button>
          {expanded && checks.length > 0 && <CheckList checks={checks} className="-mx-2" />}
        </>
      )}

      {/* the foot's button is one of these: it isn't said twice */}
      {open && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 pb-1">
          {failedFirst && (!onlyNext || kind !== "checks") && (
            <button type="button" disabled={busy !== null} onClick={() => void run("checks")} className={act}>
              {busy === "checks" ? <Loader2 className="size-3 animate-spin" /> : <CircleX className="size-3.5 text-destructive" />}
              {t("ws.pr.sendChecks")}
            </button>
          )}
          {(!onlyNext || kind !== "review") && (
            <button type="button" disabled={busy !== null} onClick={() => void run("review")} className={act}>
              {busy === "review" ? <Loader2 className="size-3 animate-spin" /> : <MessageSquareText className="size-3.5" />}
              {t("ws.pr.sendReview")}
            </button>
          )}
          {(!onlyNext || kind !== "merge") && (
            <button type="button" disabled={!!block} title={block ?? undefined} onClick={() => setMergeFor(prKey)} className={act}>
              <GitMerge className="size-3.5" />
              {t("ws.pr.mergeBtn")}
            </button>
          )}
        </div>
      )}
    </div>
  ) : null;

  return {
    hint: null,
    line,
    next: kind && step(kind),
    detail,
    dialog: (
      <MergeDialog
        open={mergeFor !== null && mergeFor === prKey}
        onOpenChange={(o) => !o && setMergeFor(null)}
        session={session}
        folder={folder}
        worktree={worktree}
        pr={pr}
        checks={checks}
        onDone={() => {
          onRefresh();
          onMerged();
        }}
      />
    ),
  };
}
