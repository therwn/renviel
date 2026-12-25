// The pull-request inbox (backend pr_inbox.rs): pull requests waiting for the
// person's review, the ones they opened, and the open ones of the session's
// repository; one in none of them opens by its link. The opened one is
// PrInboxView.tsx: its text, checks, review threads and changes, a review
// (sent only after the confirm dialog), and a question about it to an agent.
import { useEffect, useMemo, useRef, useState } from "react";
import { GitPullRequest, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api";
import { tt, useT } from "../i18n";
import { cn } from "@/lib/utils";
import { stripInvisible } from "@/lib/untrusted";
import { ghErrorText } from "@/lib/pr";
import { filterPrs, otherLink, parsePrLink, prKey, type PrRef } from "@/lib/pr-inbox";
import { noteReviews } from "@/lib/pr-seen";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "./Segmented";
import { NoteLine } from "./NoteLine";
import { PILL } from "./AgentCard";
import { NO_DRAFT, PrInboxView, type PrDraft } from "./PrInboxView";
import type { PrHead, PrInboxDetail, PrInboxRow, Profile } from "../api";

type Which = "review" | "mine" | "repo";

export function PrInboxDialog({
  open,
  onOpenChange,
  sessionId,
  account,
  onWork,
  onAsk,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sessionId: string | null;
  /** the open session's: a question goes to it */
  account: Profile | null;
  /** start a session on the pull request's head (a fetched ref) */
  onWork: (head: PrHead, pr: PrInboxDetail) => void;
  /** a question about it in a session of its own; false = it wasn't asked */
  onAsk: (question: string, pr: PrInboxDetail, repo: string, still: () => boolean) => Promise<boolean>;
}) {
  const t = useT();
  const [which, setWhich] = useState<Which>("review");
  const [rows, setRows] = useState<PrInboxRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [pick, setPick] = useState<PrRef | null>(null);
  // what was read, with the pull request (and the session's folder) it was
  // read for: never drawn under another one, not even for one frame
  const [read, setRead] = useState<{ of: string; pr: PrInboxDetail | null; error: string | null; reads: number } | null>(null);
  const [reading, setReading] = useState(false);
  const [again, setAgain] = useState(0);
  // what was typed under each pull request, so none of it reaches another one
  const [drafts, setDrafts] = useState<ReadonlyMap<string, PrDraft>>(new Map());

  useEffect(() => {
    if (!open || !sessionId) return;
    let alive = true;
    setRows(null);
    setErr(null);
    api.prInboxList(sessionId, which).then(
      (r) => {
        // the daily brief's "waiting for your review" (lib/pr-seen.ts): this read, no other
        if (which === "review") noteReviews(sessionId, r);
        if (alive) setRows(r);
      },
      (e) => {
        if (!alive) return;
        setRows([]);
        setErr(ghErrorText(String(e)));
      }
    );
    return () => {
      alive = false;
    };
  }, [open, sessionId, which]);

  const key = pick && prKey(pick);
  const of = key && sessionId ? `${sessionId} ${key}` : null;
  const shownRef = useRef(read);
  shownRef.current = read;
  useEffect(() => {
    if (!open || !pick || !sessionId || !of) return;
    let alive = true;
    setReading(true);
    api
      .prInboxDetail(sessionId, pick.repo, pick.number)
      .then(
        (pr) => alive && setRead((cur) => ({ of, pr, error: null, reads: cur?.of === of ? cur.reads + 1 : 0 })),
        (e) => {
          if (!alive) return;
          const error = ghErrorText(String(e));
          // read before: that stays, and what it couldn't do is said
          setRead((cur) => (cur?.of === of && cur.pr ? cur : { of, pr: null, error, reads: 0 }));
          if (shownRef.current?.of === of && shownRef.current.pr) toast.error(tt("pri.failed", { pr: prKey(pick), error }));
        }
      )
      .finally(() => alive && setReading(false));
    return () => {
      alive = false;
    };
    // (`pick` is a new object for the same one when its row is pressed again)
  }, [open, of, again]);
  const now = read && read.of === of ? read : null;

  const link = useMemo(() => parsePrLink(find), [find]);
  const shown = useMemo(() => (link ? [] : filterPrs(rows ?? [], find)), [rows, find, link]);
  const openRef = (p: PrRef) => {
    setPick(p);
    setFind("");
  };
  const row = "flex w-full flex-col rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[min(780px,calc(100vh-2*var(--dialog-clear)))] content-stretch gap-0 overflow-hidden p-0 sm:max-w-[min(72rem,calc(100%-2rem))]" data-testid="pr-inbox">
        <div className="grid min-h-0 grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <div className="flex min-h-0 flex-col border-r border-border">
            <DialogHeader className="gap-1 px-4 pt-4 pb-2">
              <DialogTitle className="flex items-center gap-2 text-title">
                <GitPullRequest className="size-4" aria-hidden /> {t("pri.title")}
              </DialogTitle>
              <DialogDescription className="text-label">{t("pri.lead")}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2 px-3 pb-2">
              <Input
                value={find}
                onChange={(e) => setFind(e.target.value)}
                onPaste={(e) => {
                  // a pasted link opens at once, over whatever was typed
                  const p = parsePrLink(e.clipboardData.getData("text"));
                  if (!p) return;
                  e.preventDefault();
                  openRef(p);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  if (link) openRef(link);
                  else if (find.trim() && shown[0]) setPick(shown[0]);
                }}
                placeholder={t("pri.find")}
                aria-label={t("pri.find")}
                spellCheck={false}
                autoComplete="off"
                className="text-body"
              />
              <Segmented
                value={which}
                onChange={setWhich}
                label={t("pri.title")}
                size="sm"
                stretch
                options={[
                  { v: "review", l: t("pri.review") },
                  { v: "mine", l: t("pri.mine") },
                  { v: "repo", l: t("pri.repo") },
                ]}
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {link ? (
                <button type="button" onClick={() => openRef(link)} className={row} data-testid="pr-link">
                  <span className="text-body font-medium [overflow-wrap:anywhere]">{t("pri.openLink", { pr: prKey(link) })}</span>
                </button>
              ) : otherLink(find) ? (
                <p className="px-2 py-3 text-label text-muted-foreground">{t("pri.notLink")}</p>
              ) : rows == null ? (
                <p className="px-2 py-3 text-label text-muted-foreground">…</p>
              ) : err ? (
                <NoteLine className="px-2 py-3">{err}</NoteLine>
              ) : shown.length === 0 ? (
                <p className="px-2 py-3 text-label text-muted-foreground">{rows.length ? t("pri.noMatch") : t("pri.empty")}</p>
              ) : (
                shown.map((r) => (
                  <button key={r.url} type="button" onClick={() => setPick(r)} aria-pressed={key === prKey(r)} className={cn(row, key === prKey(r) && "bg-accent")} data-testid="pr-row">
                    <span className="line-clamp-2 text-body font-medium">{stripInvisible(r.title)}</span>
                    <span className="truncate text-caption text-muted-foreground">
                      {r.repo}#{r.number} · {r.author}
                      {r.draft ? ` · ${t("pri.draft")}` : ""}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-col">
            {!pick || !key || !sessionId ? (
              <p className="m-auto text-label text-muted-foreground">{t("pri.pick")}</p>
            ) : now?.error ? (
              <div className="m-auto flex max-w-md flex-col items-center gap-3 px-6">
                <NoteLine tone="bad">{t("pri.failed", { pr: key, error: now.error })}</NoteLine>
                <button type="button" disabled={reading} onClick={() => setAgain((n) => n + 1)} className={PILL.soft}>
                  {t("pri.retry")}
                </button>
              </div>
            ) : !now?.pr ? (
              <Loader2 className="m-auto size-5 animate-spin text-muted-foreground" aria-label={t("pri.loading")} />
            ) : (
              <PrInboxView
                key={key}
                sessionId={sessionId}
                repo={pick.repo}
                pr={now.pr}
                draft={drafts.get(key) ?? NO_DRAFT}
                onDraft={(change) => setDrafts((cur) => new Map(cur).set(key, change(cur.get(key) ?? NO_DRAFT)))}
                account={account}
                onWork={onWork}
                onAsk={onAsk}
                onReload={() => setAgain((n) => n + 1)}
                reading={reading}
                reads={now.reads}
              />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
