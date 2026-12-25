import { useEffect, useRef, useState } from "react";
import { CircleDot, GitBranch, Loader2, MessageSquarePlus, Search } from "lucide-react";
import { toast } from "sonner";
import { api, IssueRow } from "../api";
import { currentLang, useT } from "../i18n";
import { cn } from "@/lib/utils";
import { agoText, forgeName, issuePrompt, issuesForge, queueable } from "@/lib/issues";
import { MAX_QUEUE } from "@/lib/issue-queue";
import { ghErrorText } from "@/lib/pr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";

// "Start from an issue": the open issues of the session's repository (gh
// issue list, or the GitLab project's through glab), searchable, each with two
// ways in — fill the open session's message with it, or start a session on
// its own branch with it as the draft. Nothing is sent: the person reads and
// sends (App owns what happens next, so the palette can open this too). The
// issue queue reads through gh, so a GitLab repository's list has no ticks.

export interface IssueStart {
  number: number;
  title: string;
  /** what the draft of the new session holds */
  prompt: string;
}

export function IssuesDialog({
  open,
  onOpenChange,
  sessionId,
  onFill,
  onBranch,
  onQueue: queueTo,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** the session whose repository is read */
  sessionId: string | null;
  /** the prompt for the open session's composer */
  onFill: (prompt: string, issue: IssueRow) => void;
  /** start a session on its own branch with the prompt as its draft */
  onBranch: (issue: IssueStart) => void | Promise<void>;
  /** the issues ticked in the list, to run one after another (the issue queue); without it there are no ticks */
  onQueue?: (issues: IssueRow[]) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [mine, setMine] = useState(false);
  const [rows, setRows] = useState<IssueRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<{ n: number; what: "fill" | "branch" } | null>(null);
  const seq = useRef(0);
  // issues ticked for a queue: they stay ticked while the search changes
  const [picked, setPicked] = useState<Map<number, IssueRow>>(() => new Map());
  const shown = rows ?? [];
  // the folder's origin (GitInfo.host): the forge even before, or without, any rows
  const [host, setHost] = useState<string | null>(null);
  const forge = issuesForge(rows, host);
  const onQueue = queueable(forge) ? queueTo : undefined;
  const allShown = shown.length > 0 && shown.every((r) => picked.has(r.number));
  const toggle = (r: IssueRow) =>
    setPicked((m) => {
      const next = new Map(m);
      if (next.has(r.number)) next.delete(r.number);
      else if (next.size < MAX_QUEUE) next.set(r.number, r);
      return next;
    });
  const toggleAll = () =>
    setPicked((m) => {
      const next = new Map(m);
      if (allShown) shown.forEach((r) => next.delete(r.number));
      else for (const r of shown) if (next.size < MAX_QUEUE) next.set(r.number, r);
      return next;
    });

  // the list: on open and as the search / filter change (typing waits a moment)
  useEffect(() => {
    if (!open || !sessionId) return;
    const n = ++seq.current;
    setRows(null);
    setError(null);
    const h = setTimeout(
      () => {
        api
          .ghIssueList(sessionId, query, mine)
          .then((r) => n === seq.current && setRows(r))
          .catch((e) => {
            if (n !== seq.current) return;
            setRows([]);
            setError(ghErrorText(e, t));
          });
      },
      query ? 300 : 0
    );
    return () => clearTimeout(h);
    // `t` only changes with the language
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, query, mine]);
  useEffect(() => {
    if (!open || !sessionId) return;
    let alive = true;
    setHost(null);
    api
      .gitStatus(sessionId)
      .then((i) => alive && setHost(i.host))
      // unread: the rows say it
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, sessionId]);
  useEffect(() => {
    if (!open) {
      setQuery("");
      setMine(false);
      setWorking(null);
      setPicked(new Map());
    }
  }, [open]);

  const pick = async (row: IssueRow, what: "fill" | "branch") => {
    if (!sessionId || working) return;
    setWorking({ n: row.number, what });
    try {
      const d = await api.ghIssueView(sessionId, row.number);
      const prompt = issuePrompt(d, t);
      if (what === "fill") onFill(prompt, row);
      else await onBranch({ number: d.number, title: d.title, prompt });
    } catch (e) {
      toast.error(t("ws.issue.failed", { n: row.number, error: ghErrorText(e, t) }));
    } finally {
      setWorking(null);
    }
  };

  const lang = currentLang();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CircleDot className="size-4 opacity-80" aria-hidden />
            {t("ws.issue.title")}
          </DialogTitle>
          <DialogDescription>{t("ws.issue.desc")}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("ws.issue.search")}
              aria-label={t("ws.issue.search")}
              className="h-8 pl-8 text-body md:text-body"
              autoFocus
            />
          </div>
          <button
            type="button"
            aria-pressed={mine}
            onClick={() => setMine((m) => !m)}
            className={cn(
              "h-8 shrink-0 rounded-md border px-2.5 text-label transition-colors",
              mine ? "border-ring bg-accent text-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            {t("ws.issue.mine")}
          </button>
        </div>
        {onQueue && shown.length > 0 && !error && (
          <label className="flex w-fit items-center gap-1.5 text-label text-muted-foreground" data-testid="issue-pick-all">
            <Checkbox checked={allShown} onChange={toggleAll} />
            {t("iq.selectAll")}
          </label>
        )}
        <div className="-mx-1 min-h-[8rem] flex-1 overflow-y-auto px-1" aria-live="polite">
          {rows === null ? (
            <div className="flex items-center justify-center gap-2 py-10 text-label text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden />
            </div>
          ) : error ? (
            <p className="py-8 text-center text-body leading-relaxed text-muted-foreground">{error}</p>
          ) : rows.length === 0 ? (
            <p className="py-8 text-center text-body text-muted-foreground">{query || mine ? t("ws.issue.noMatch") : t("ws.issue.none", { forge: forgeName(forge) })}</p>
          ) : (
            <ul className="flex flex-col gap-2 pb-1">
              {rows.map((r) => {
                const busy = working?.n === r.number;
                const ago = agoText(r.updated_at, lang);
                return (
                  <li key={r.number} className="rounded-lg border border-border px-3 py-2">
                    <div className="flex items-start gap-2">
                      {onQueue && (
                        <Checkbox
                          checked={picked.has(r.number)}
                          onChange={() => toggle(r)}
                          disabled={!picked.has(r.number) && picked.size >= MAX_QUEUE}
                          title={!picked.has(r.number) && picked.size >= MAX_QUEUE ? t("iq.queue.max", { n: MAX_QUEUE }) : undefined}
                          aria-label={t("iq.select", { n: r.number })}
                          className="mt-[3px] shrink-0"
                          data-testid={`issue-pick-${r.number}`}
                        />
                      )}
                      <span className="mt-px shrink-0 font-mono text-label text-muted-foreground">#{r.number}</span>
                      <button
                        type="button"
                        onClick={() => void api.openUrl(r.url).catch(() => {})}
                        title={t(r.forge === "gitlab" ? "ws.issue.openWebGitlab" : "ws.issue.openWeb")}
                        className="min-w-0 flex-1 text-left text-body font-medium leading-snug hover:underline"
                      >
                        {r.title}
                      </button>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                      {r.labels.slice(0, 4).map((l) => (
                        <span key={l} className="rounded-full border border-border px-1.5 py-px text-caption">
                          {l}
                        </span>
                      ))}
                      {r.labels.length > 4 && <span>+{r.labels.length - 4}</span>}
                      <span className="truncate">@{r.author}</span>
                      {ago && <span className="tabular-nums">· {ago}</span>}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Button size="sm" variant="outline" className="h-7 text-label" disabled={!!working} onClick={() => void pick(r, "fill")}>
                        {busy && working?.what === "fill" ? <Loader2 className="size-3.5 animate-spin" /> : <MessageSquarePlus className="size-3.5" />}
                        {t("ws.issue.fill")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-label"
                        disabled={!!working}
                        title={t("ws.issue.branchHint")}
                        onClick={() => void pick(r, "branch")}
                      >
                        {busy && working?.what === "branch" ? <Loader2 className="size-3.5 animate-spin" /> : <GitBranch className="size-3.5" />}
                        {t("ws.issue.branch")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {onQueue && picked.size > 0 && (
          <div className="flex items-center gap-2 border-t border-border pt-3" data-testid="issue-pick-bar">
            <span className="min-w-0 flex-1 text-label text-muted-foreground">
              <span className="font-medium text-foreground">{t("iq.selected", { n: picked.size })}</span>
              <button type="button" className="ml-2 underline-offset-2 hover:text-foreground hover:underline" onClick={() => setPicked(new Map())}>
                {t("iq.clearAll")}
              </button>
              <span className="block text-caption leading-snug">{picked.size >= MAX_QUEUE ? t("iq.queue.max", { n: MAX_QUEUE }) : t("iq.queue.hint")}</span>
            </span>
            <Button size="sm" onClick={() => onQueue([...picked.values()])} data-testid="issue-queue-open">
              {t(picked.size === 1 ? "iq.queue.one" : "iq.queue.many", { n: picked.size })}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
