// One pull request in the inbox (PrInbox.tsx). "Overview" has whether it
// merges, its checks by name, its text and its review threads; "Changes" its
// files, each a diff that folds and can be ticked "Seen" (DiffList.tsx). The
// box under both either asks an agent (a session of its own, the pull request
// along as a file: lib/pr-inbox.ts) or writes a review, which is sent only
// after the confirm dialog.
import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, GitBranch, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog } from "../api";
import { useT } from "../i18n";
import { readOnlyPermOf } from "../providers";
import { cn } from "@/lib/utils";
import { accountName } from "@/lib/account-name";
import { stepKey } from "@/lib/all-diffs";
import { useAutoGrow } from "@/lib/auto-grow";
import { ICON_BTN_SM } from "@/lib/chrome";
import { codeHandlers } from "@/lib/code-controls";
import { useSeen } from "@/lib/diff-seen";
import { withGitConsent } from "@/lib/git-consent";
import { renderMarkdown } from "@/lib/markdown";
import { isMod, modKey } from "@/lib/platform";
import { ghErrorText, mergeBadge, prSummary, reviewBadge, type Tone } from "@/lib/pr";
import { prFiles, prKey } from "@/lib/pr-inbox";
import { noteReviewed } from "@/lib/pr-seen";
import { showHidden, stripInvisible } from "@/lib/untrusted";
import { PILL, StatusBadge } from "./AgentCard";
import { DiffList, DiffTools, readOf, seenCount, type DiffListHandle, type Texts } from "./DiffList";
import { NoteLine } from "./NoteLine";
import { CheckList } from "./PrChecks";
import { PrInboxThreads } from "./PrInboxThreads";
import { Segmented } from "./Segmented";
import type { PrHead, PrInboxDetail, Profile } from "../api";

type ReviewKind = "approve" | "request-changes" | "comment";
/** what the box is set to and what was typed for each side: a question never
 *  turns into a review by a click on another option */
export type PrDraft = { to: "ask" | ReviewKind; ask: string; review: string };
export const NO_DRAFT: PrDraft = { to: "ask", ask: "", review: "" };

const DOT: Record<Tone, "green" | "red" | "amber" | "neutral"> = { ok: "green", bad: "red", warn: "amber", muted: "neutral" };

export function PrInboxView({
  sessionId,
  repo,
  pr,
  draft,
  onDraft,
  account,
  onWork,
  onAsk,
  onReload,
  reading,
  reads,
}: {
  sessionId: string;
  repo: string;
  pr: PrInboxDetail;
  draft: PrDraft;
  /** changes the draft as it is by then: a send takes seconds, and the box
   *  can be typed in meanwhile */
  onDraft: (change: (d: PrDraft) => PrDraft) => void;
  account: Profile | null;
  onWork: (head: PrHead, pr: PrInboxDetail) => void;
  /** `still` = this page is what the person looks at */
  onAsk: (question: string, pr: PrInboxDetail, repo: string, still: () => boolean) => Promise<boolean>;
  /** reads the pull request again; what is shown stays until then */
  onReload: () => void;
  /** it is being read again */
  reading: boolean;
  /** how many times it was read: its threads are read along */
  reads: number;
}) {
  const t = useT();
  const number = pr.number;
  const [tab, setTab] = useState<"overview" | "files">("overview");
  // the changes are drawn once asked for, then kept with their place
  const [filesOpened, setFilesOpened] = useState(false);
  const [busy, setBusy] = useState<"ask" | "review" | "work" | null>(null);
  const diffs = useRef<DiffListHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => void (shown.current = false);
  }, []);

  const html = useMemo(() => (pr.body ? renderMarkdown(stripInvisible(pr.body)) : ""), [pr.body]);
  const files = useMemo(() => prFiles(pr.diff), [pr.diff]);
  const texts = useMemo<Texts>(
    () => new Map(files.map((f, i) => [f.id, readOf(f.id, f.text, pr.head_oid, pr.diff_cut && i === files.length - 1)])),
    [files, pr.diff_cut, pr.head_oid]
  );
  const seenKey = `pr:${prKey({ repo, number })}`;
  const seen = seenCount(files, texts, useSeen(seenKey));
  const sum = prSummary(pr, pr.checks);
  const merge = mergeBadge(pr);
  const review = pr.state === "OPEN" ? reviewBadge(pr) : null;
  const asks = draft.to === "ask";
  const text = asks ? draft.ask : draft.review;
  useAutoGrow(box, text);
  const canSend = !busy && (draft.to === "approve" || !!text.trim());

  const send = async (kind: ReviewKind) => {
    const what = t(`pri.kind.${kind}` as const);
    if (!(await confirmDialog(t("pri.confirm", { what, repo, n: number }), undefined, { yes: "send" }))) return;
    setBusy("review");
    try {
      // what was read is what gets the review: refused once it has newer commits
      await api.prInboxReview(sessionId, repo, number, kind, draft.review, pr.head_oid);
      // reviewed: the daily brief stops asking for it (a comment leaves it waiting)
      if (kind !== "comment") noteReviewed(repo, number);
      toast.success(t("pri.sent"));
      onDraft((d) => (d.review === draft.review ? { ...d, review: "" } : d));
      onReload();
    } catch (e) {
      const moved = String(e).includes("pr:head-moved");
      toast.error(moved ? t("pri.headMoved", { pr: prKey({ repo, number }) }) : ghErrorText(String(e)));
      if (moved) onReload();
    } finally {
      setBusy(null);
    }
  };

  const ask = async () => {
    setBusy("ask");
    const asked = await onAsk(draft.ask, pr, repo, () => shown.current);
    setBusy(null);
    if (asked) onDraft((d) => (d.ask === draft.ask ? { ...d, ask: "" } : d));
  };
  const submit = () => {
    if (!canSend) return;
    void (draft.to === "ask" ? ask() : send(draft.to));
  };

  const work = async () => {
    setBusy("work");
    try {
      // the repository's own programs run with the fetch: asked first
      const head = await withGitConsent((allow) => api.prInboxFetch(sessionId, repo, number, allow), confirmDialog);
      if (head == null) return;
      onWork(head, pr);
    } catch (e) {
      const s = String(e);
      toast.error(s.includes("pr:other-repo") ? t("pri.otherRepo", { repo }) : s.includes("pr:head-mismatch") ? t("pri.headMismatch") : ghErrorText(s));
    } finally {
      setBusy(null);
    }
  };

  // J and K anywhere in the window while the changes show: a click on plain
  // text leaves the keyboard with the window itself, not with this page
  useEffect(() => {
    const host = root.current?.closest('[role="dialog"]');
    if (tab !== "files" || !host) return;
    const onKey = (e: Event) => {
      const by = stepKey(e as KeyboardEvent, true);
      if (!by) return;
      e.preventDefault();
      diffs.current?.step(by);
    };
    host.addEventListener("keydown", onKey);
    return () => host.removeEventListener("keydown", onKey);
  }, [tab]);

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col" data-pr-view={tab}>
      <div className="flex flex-col gap-1 border-b border-border px-4 pb-3 pt-4">
        <h2 className="mr-8 line-clamp-2 text-body font-semibold" title={stripInvisible(pr.title)}>
          {stripInvisible(pr.title)}
        </h2>
        <span className="line-clamp-2 text-label text-muted-foreground [overflow-wrap:anywhere]" title={`${showHidden(pr.head)} → ${showHidden(pr.base)}`}>
          {repo}#{number} · {pr.author} · {showHidden(pr.head)} → {showHidden(pr.base)}
        </span>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Segmented
            value={tab}
            onChange={(v) => {
              setTab(v);
              if (v === "files") setFilesOpened(true);
            }}
            label={t("pri.parts")}
            size="sm"
            options={[
              { v: "overview", l: t("pri.overview") },
              { v: "files", l: t("pri.changes"), n: pr.changed_files },
            ]}
          />
          <StatusBadge tone={DOT[sum.tone]} busy={sum.busy}>
            {t(sum.key, sum.vars)}
          </StatusBadge>
          <button type="button" className={ICON_BTN_SM} aria-label={t("pri.refresh")} title={t("pri.refresh")} aria-busy={reading} onClick={() => !reading && onReload()}>
            <RefreshCw className={cn(reading && "animate-[spin_600ms_linear_infinite]")} />
          </button>
          <span className="flex-1" />
          <span className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => void api.openUrl(pr.url)} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-secondary px-3 text-label hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ExternalLink className="size-3.5" aria-hidden /> {t("pri.open")}
            </button>
            <button type="button" disabled={!!busy} onClick={() => void work()} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-secondary px-3 text-label hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
              {busy === "work" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <GitBranch className="size-3.5" aria-hidden />} {t("pri.work")}
            </button>
          </span>
        </div>
      </div>

      <div hidden={tab !== "overview"} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {pr.state === "OPEN" && (
          <section aria-label={t("pri.state")} data-pr-state>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <StatusBadge tone={merge ? DOT[merge.tone] : "neutral"}>{merge ? t(merge.key, { base: pr.base }) : t("pri.mergeUnknown")}</StatusBadge>
              {review && <StatusBadge tone={DOT[review.tone]}>{t(review.key)}</StatusBadge>}
              {!pr.checks.length && !pr.checks_error && <StatusBadge tone="neutral">{t("ws.pr.checks.none")}</StatusBadge>}
            </div>
            {pr.checks.length > 0 && <CheckList checks={pr.checks} />}
            {pr.checks_error && <NoteLine className="mt-1.5">{t("pri.checksFailed", { error: pr.checks_error })}</NoteLine>}
          </section>
        )}
        {html ? <div className="msg-body text-body" {...codeHandlers()} dangerouslySetInnerHTML={{ __html: html }} /> : <p className="text-label text-muted-foreground">{t("pri.noBody")}</p>}
        <PrInboxThreads sessionId={sessionId} repo={repo} number={number} reads={reads} />
      </div>

      {filesOpened && (
        <div hidden={tab !== "files"} className={cn("min-h-0 flex-1 flex-col", tab === "files" && "flex")}>
          {files.length > 0 && (
            <div className="flex shrink-0 items-center gap-2 border-b border-border py-1 pl-4 pr-3 text-caption text-muted-foreground">
              <span>{pr.changed_files === 1 ? t("ws.changes.summaryOne") : t("ws.changes.summary", { n: pr.changed_files })}</span>
              <span className="font-mono text-ok">+{pr.additions}</span>
              <span className="font-mono text-destructive">−{pr.deletions}</span>
              <span className="flex-1" />
              <span role="status" className="text-label tabular-nums" data-diffs-seen={seen}>
                {t("diffs.seenOf", { n: seen, all: pr.changed_files })}
              </span>
              <DiffTools disabled={!files.length} onStep={(by) => diffs.current?.step(by)} />
            </div>
          )}
          <DiffList ref={diffs} of={seenKey} files={files} texts={texts} seenKey={seenKey} sessionId={null}>
            {!pr.diff ? (
              pr.diff_error ? (
                <div className="flex flex-col items-start gap-3 py-2">
                  <NoteLine>{t("pri.noDiff", { error: pr.diff_error })}</NoteLine>
                  <button type="button" disabled={reading} onClick={onReload} className={PILL.soft}>
                    {t("pri.retry")}
                  </button>
                </div>
              ) : (
                <p className="py-2 text-label text-muted-foreground">{t("pri.noChanges")}</p>
              )
            ) : (
              pr.diff_cut && <p className="pt-3 text-label text-muted-foreground">{t("pri.diffCut")}</p>
            )}
          </DiffList>
        </div>
      )}

      <div ref={box} className="flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3">
        <Segmented
          value={draft.to}
          onChange={(to) => onDraft((d) => ({ ...d, to }))}
          label={t("pri.reviewAs")}
          size="sm"
          className="self-start"
          options={[
            { v: "ask", l: t("pri.ask") },
            { v: "comment", l: t("pri.kind.comment") },
            { v: "approve", l: t("pri.kind.approve") },
            { v: "request-changes", l: t("pri.kind.request-changes") },
          ]}
        />
        {/* one line until there is more: a small window keeps its room for the
            pull request */}
        <textarea
          value={text}
          onChange={(e) => {
            const typed = e.target.value;
            onDraft((d) => (asks ? { ...d, ask: typed } : { ...d, review: typed }));
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !isMod(e) || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
          rows={1}
          aria-label={asks ? t("pri.ask.body") : t("pri.body")}
          placeholder={asks ? t("pri.ask.body") : draft.to === "approve" ? t("pri.bodyOptional") : t("pri.body")}
          className="max-h-40 min-h-9 w-full resize-none rounded-md border border-border bg-background px-2.5 py-2 text-body leading-snug outline-none [field-sizing:content] kbd:focus:border-foreground/30"
        />
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-caption text-muted-foreground">
            {asks
              ? `${t(account && readOnlyPermOf(account.provider) ? "pri.ask.reads" : "pri.ask.acts", { account: account ? accountName(account) : "" })} ${t(pr.diff ? "pri.ask.along" : "pri.ask.alongNoDiff")}`
              : t("pri.review.hint")}
          </p>
          <button type="button" disabled={!canSend} title={modKey("Enter")} onClick={submit} className={cn(PILL.primary, "shrink-0")}>
            {(busy === "ask" || busy === "review") && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            {asks ? t("pri.ask.send") : t("pri.send")}
          </button>
        </div>
      </div>
    </div>
  );
}
