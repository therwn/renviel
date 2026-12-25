// The review threads of a pull request in the inbox (PrInbox.tsx; backend
// pr_inbox.rs threads / reply / set_resolved). Each thread shows its comments
// as the page does (third-party text: hiding characters stripped, markdown
// rendered like the pull request's own text). Replying, resolving and
// opening a thread again are the person's own clicks, each after the confirm
// dialog naming the repository and number; agents have no tool for them.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Loader2, MessageSquareReply } from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { renderMarkdown } from "@/lib/markdown";
import { codeHandlers } from "@/lib/code-controls";
import { stripInvisible } from "@/lib/untrusted";
import { openCount, replyPending, threadConfirm, threadErrorText, threadPlace } from "@/lib/pr-threads";
import type { PrThread, PrThreadComment, PrThreads } from "../api";

/** a reply's text, at most what the backend keeps */
const REPLY_MAX = 20_000;

export function PrInboxThreads({
  sessionId,
  repo,
  number,
  reads,
}: {
  sessionId: string;
  repo: string;
  number: number;
  /** counts up when the pull request is read again: so are its threads, and
   *  what is shown (a reply being typed) stays meanwhile */
  reads: number;
}) {
  const t = useT();
  const [data, setData] = useState<PrThreads | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setErr(null);
    return api.prInboxThreads(sessionId, repo, number).then(setData, (e) => {
      setData(null);
      setErr(threadErrorText(e));
    });
  }, [sessionId, repo, number]);

  useEffect(() => {
    void load();
  }, [load, reads]);

  if (err) return <p className="text-label text-warn">{t("pri.threads.failed", { error: err })}</p>;
  if (!data) return <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label={t("pri.threads")} />;
  return (
    <section className="space-y-2" data-testid="pr-threads" aria-label={t("pri.threads")}>
      <div className="flex items-baseline gap-2">
        <h3 className="text-label font-semibold">{t("pri.threads")}</h3>
        {data.threads.length > 0 && <span className="text-caption text-muted-foreground">{t("pri.threads.count", { open: openCount(data.threads), all: data.threads.length })}</span>}
      </div>
      {data.threads.length === 0 ? (
        <p className="text-label text-muted-foreground">{t("pri.threads.none")}</p>
      ) : (
        data.threads.map((th) => <Thread key={th.id} thread={th} sessionId={sessionId} repo={repo} number={number} reload={load} />)
      )}
      {data.more && <p className="text-label text-muted-foreground">{t("pri.threads.more")}</p>}
    </section>
  );
}

export function Comment({ c }: { c: PrThreadComment }) {
  const t = useT();
  const html = useMemo(() => renderMarkdown(stripInvisible(c.body)), [c.body]);
  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-1.5">
        <span className="text-caption font-medium text-muted-foreground">{c.author}</span>
        {/* the person's own draft: GitHub lists it, nobody else sees it yet */}
        {c.pending && (
          <span title={t("pri.thread.draftHint")} className="shrink-0 rounded-full bg-secondary px-1.5 text-caption text-muted-foreground">
            {t("pri.thread.draft")}
          </span>
        )}
      </div>
      <div className="msg-body text-body" {...codeHandlers()} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

function Thread({ thread, sessionId, repo, number, reload }: { thread: PrThread; sessionId: string; repo: string; number: number; reload: () => Promise<void> }) {
  const t = useT();
  // a resolved thread starts folded, like on the page
  const [shown, setShown] = useState(!thread.resolved);
  const [replying, setReplying] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const url = thread.comments[0]?.url ?? "";
  const hidden = thread.total - thread.comments.length;

  const reply = async () => {
    const text = body.trim();
    if (!text) return;
    if (!(await confirmDialog(threadConfirm("reply", repo, number), undefined, { yes: "send" }))) return;
    setBusy(true);
    try {
      await api.prInboxReply(sessionId, repo, number, thread.id, text);
      toast.success(t("pri.thread.sent"));
      setBody("");
      setReplying(false);
      await reload();
    } catch (e) {
      if (replyPending(e)) {
        // written, but only into the person's pending review: said so, and
        // the text isn't left in the box to be sent a second time
        toast.warning(threadErrorText(e));
        setBody("");
        setReplying(false);
        await reload();
      } else toast.error(threadErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const resolve = async (on: boolean) => {
    if (!(await confirmDialog(threadConfirm(on ? "resolve" : "unresolve", repo, number), undefined, { yes: on ? "resolve" : "reopen" }))) return;
    setBusy(true);
    try {
      await api.prInboxResolve(sessionId, repo, number, thread.id, on);
      toast.success(t(on ? "pri.thread.resolvedNow" : "pri.thread.unresolvedNow"));
      await reload();
    } catch (e) {
      toast.error(threadErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn("rounded-lg border border-border px-3 py-2", thread.resolved && "bg-muted/40")} data-testid="pr-thread">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate font-mono text-caption" title={threadPlace(thread)}>
          {threadPlace(thread)}
        </span>
        {thread.resolved && <span className="shrink-0 rounded-full bg-secondary px-1.5 text-caption text-muted-foreground">{t("pri.thread.resolved")}</span>}
        {thread.outdated && <span className="shrink-0 rounded-full bg-secondary px-1.5 text-caption text-muted-foreground">{t("pri.thread.outdated")}</span>}
        <span className="flex-1" />
        {thread.resolved && (
          <button type="button" onClick={() => setShown((s) => !s)} aria-expanded={shown} className="shrink-0 text-caption text-muted-foreground hover:text-foreground">
            {shown ? t("pri.thread.hide") : t("pri.thread.show")}
          </button>
        )}
        {url && (
          <button type="button" onClick={() => void api.openUrl(url)} aria-label={t("pri.thread.open")} title={t("pri.thread.open")} className="shrink-0 text-muted-foreground hover:text-foreground">
            <ExternalLink className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
      {shown && (
        <div className="mt-2 space-y-2">
          {thread.comments.map((c, i) => (
            <Comment key={c.url || i} c={c} />
          ))}
          {hidden > 0 && <p className="text-caption text-muted-foreground">{t("pri.thread.moreComments", { n: hidden })}</p>}
          {replying ? (
            <div className="space-y-1.5">
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={2}
                maxLength={REPLY_MAX}
                autoFocus
                placeholder={t("pri.thread.replyBody")}
                aria-label={t("pri.thread.replyBody")}
                className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-body outline-none kbd:focus:border-foreground/30"
              />
              <div className="flex justify-end gap-1.5">
                <button type="button" disabled={busy} onClick={() => setReplying(false)} className="h-7 rounded-full px-3 text-label hover:bg-accent disabled:opacity-50">
                  {t("pri.thread.cancel")}
                </button>
                <button type="button" disabled={busy || !body.trim()} onClick={() => void reply()} className="h-7 rounded-full bg-foreground px-3 text-label font-medium text-background disabled:bg-secondary disabled:text-muted-foreground">
                  {t("pri.thread.send")}
                </button>
              </div>
            </div>
          ) : (
            (thread.can_reply || thread.can_resolve || thread.can_unresolve) && (
              <div className="flex flex-wrap gap-1.5">
                {thread.can_reply && (
                  <button type="button" disabled={busy} onClick={() => setReplying(true)} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-secondary px-3 text-label hover:bg-accent disabled:opacity-50">
                    <MessageSquareReply className="size-3.5" aria-hidden /> {t("pri.thread.reply")}
                  </button>
                )}
                {!thread.resolved && thread.can_resolve && (
                  <button type="button" disabled={busy} onClick={() => void resolve(true)} className="h-7 rounded-full bg-secondary px-3 text-label hover:bg-accent disabled:opacity-50">
                    {t("pri.thread.resolve")}
                  </button>
                )}
                {thread.resolved && thread.can_unresolve && (
                  <button type="button" disabled={busy} onClick={() => void resolve(false)} className="h-7 rounded-full bg-secondary px-3 text-label hover:bg-accent disabled:opacity-50">
                    {t("pri.thread.unresolve")}
                  </button>
                )}
                {busy && <Loader2 className="size-3.5 animate-spin self-center text-muted-foreground" aria-hidden />}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
