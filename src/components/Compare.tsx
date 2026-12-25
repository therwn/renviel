import { useEffect, useMemo, useRef, useState } from "react";
import { useRunningTurns } from "@/lib/running-turns";
import { stepLabel } from "@/lib/tool-label";
import { Columns2, ExternalLink, Flag, GitBranch, Loader2, Plus, Trophy, X } from "lucide-react";
import { api, Profile, RunningTurn, Session } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { renderMarkdown } from "@/lib/markdown";
import { highlightIn } from "@/lib/highlight";
import { codeClick, codeKey } from "@/lib/code-controls";
import { toastError } from "@/lib/error-text";
import { VisualCard } from "./VisualCard";
import { MAX_SIDES, compareCandidates, compareSidesProblem, lastReply, sideStatus } from "@/lib/compare";
import { sessionFiles, sessionTurns } from "@/lib/session-history";
import { interactiveOnly, providerName } from "../providers";
import { TopBar } from "./TopBar";
import { ProviderLogo } from "./Sidebar";
import { CostLabel, FileChangeRow, fmtDuration, fmtTokens } from "./ChatExtras";
import { turnCostInfo } from "@/lib/pricing";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { accountDetail, accountName } from "@/lib/account-name";
import { useLast } from "@/lib/use-last";
import { NoteLine } from "./NoteLine";

// Compare (lib/compare.ts): the same task on two to four providers, each on
// its own branch in its own worktree; this page shows them side by side and
// keeps the best one (the others' worktrees and branches go).

export function CompareDialog({
  open,
  onOpenChange,
  profiles,
  current,
  initialTask,
  onStart,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  profiles: Profile[];
  /** the open session's account — the first side by default */
  current: Profile | null;
  initialTask: string;
  onStart: (sides: Profile[], task: string) => void;
}) {
  const t = useT();
  const signedIn = profiles.filter((p) => p.account_hint && !interactiveOnly(p));
  const [task, setTask] = useState(initialTask);
  // one account id per side, two to MAX_SIDES ("" = not picked)
  const [ids, setIds] = useState<string[]>(["", ""]);
  useEffect(() => {
    if (!open) return;
    setTask(initialTask);
    const a = current && signedIn.some((p) => p.id === current.id) ? current : (signedIn[0] ?? null);
    setIds([a?.id ?? "", compareCandidates(profiles, a)[0]?.id ?? ""]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const byId = (id: string) => profiles.find((p) => p.id === id) ?? null;
  const sides = ids.map(byId);
  const found = compareSidesProblem(sides, task);
  // what side `i` may pick: the first any account, the others a provider no other side has
  const choices = (i: number) => (i === 0 ? signedIn : compareCandidates(profiles, sides.filter((_, j) => j !== i)));
  // nothing left to pick for a side, though accounts are signed in: they are of a provider already there
  const stuck = found === "ws.compare.err.pick" && sides.some((s, i) => !s && choices(i).length === 0 && signedIn.length > sides.filter(Boolean).length);
  const problem = stuck ? "ws.compare.err.sameProvider" : found;
  const setSide = (i: number, id: string) =>
    setIds((cur) => {
      const next = cur.map((x, j) => (j === i ? id : x));
      // a later side that now shares a provider with an earlier one is cleared
      return next.map((x, j) => (j > i && x && !compareCandidates(profiles, next.slice(0, j).map(byId)).some((p) => p.id === x) ? "" : x));
    });
  const addable = ids.length < MAX_SIDES && compareCandidates(profiles, sides).length > 0;
  const pick = (i: number) => {
    const label = t("ws.compare.sideN", { n: i + 1 });
    return (
      <div key={i} className="flex items-center gap-2">
        <Select value={ids[i]} onValueChange={(v) => setSide(i, v)}>
          <SelectTrigger className="h-8 w-full" aria-label={label}>
            <SelectValue placeholder={label} />
          </SelectTrigger>
          <SelectContent>
            {choices(i).map((p) => (
              <SelectItem key={p.id} value={p.id}>
                <ProviderLogo provider={p.provider} />
                {accountName(p)}
                {accountDetail(p, profiles) && <span className="text-muted-foreground">· {accountDetail(p, profiles)}</span>}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {i >= 2 && (
          <button
            type="button"
            title={t("ws.compare.removeSide")}
            aria-label={t("ws.compare.removeSide")}
            onClick={() => setIds((cur) => cur.filter((_, j) => j !== i))}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    );
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Columns2 className="size-4" /> {t("ws.compare.title")}
          </DialogTitle>
          <DialogDescription>{t("ws.compare.desc")}</DialogDescription>
        </DialogHeader>
        <textarea
          autoFocus
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder={t("ws.compare.taskPlaceholder")}
          rows={4}
          className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-body outline-none kbd:focus:border-ring"
        />
        <div className="space-y-2">
          {ids.map((_, i) => pick(i))}
          {addable && (
            <button
              type="button"
              onClick={() => setIds((cur) => [...cur, compareCandidates(profiles, sides)[0]?.id ?? ""])}
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-label text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Plus className="size-3.5" /> {t("ws.compare.addSide")}
            </button>
          )}
        </div>
        {problem && problem !== "ws.compare.err.task" && <NoteLine>{t(problem)}</NoteLine>}
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            {t("ws.common.cancel")}
          </Button>
          <Button size="sm" disabled={!!problem} onClick={() => !problem && onStart(sides as Profile[], task.trim())}>
            <GitBranch className="size-3.5" /> {t("ws.compare.start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ComparePage({
  sides,
  profiles,
  runningIds,
  onOpen,
  onKeep,
  onClose,
  onOpenFile,
}: {
  sides: Session[];
  profiles: Profile[];
  runningIds: ReadonlySet<string>;
  onOpen: (s: Session) => void;
  onKeep: (s: Session) => void;
  onClose: () => void;
  onOpenFile: (s: Session, path: string) => void;
}) {
  const t = useT();
  const anyRunning = sides.some((s) => runningIds.has(s.id));
  // the running sides' current step and elapsed time
  // (the window's one shared poll: lib/running-turns.ts)
  const turns = useRunningTurns(anyRunning, 1000);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!anyRunning) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(h);
    };
  }, [anyRunning]);
  const task = useMemo(() => sessionTurns(sides[0] ?? ({ messages: [] } as unknown as Session)).at(0)?.request ?? "", [sides]);
  // the side whose answer came in first, once two or more have finished
  const firstId = useMemo(() => firstFinished(sides, runningIds), [sides, runningIds]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar className="flex items-center gap-3 pl-6 pr-4">
        <span className="flex items-center gap-1.5 text-body font-semibold" data-tauri-drag-region>
          <Columns2 className="size-4 opacity-80" /> {t("ws.compare.title")}
        </span>
        <span className="min-w-0 truncate text-label text-muted-foreground" data-tauri-drag-region title={task}>
          {task.split("\n")[0]}
        </span>
      </TopBar>
      {sides.length === 0 ? (
        <p className="p-8 text-center text-body text-muted-foreground">{t("ws.compare.gone")}</p>
      ) : (
        <div
          className="grid min-h-0 flex-1 gap-3 p-3"
          style={{ gridTemplateColumns: `repeat(${sides.length}, minmax(0, 1fr))` }}
        >
          {sides.map((s, i) => (
            <Side
              key={s.id}
              letter={String.fromCharCode(65 + i)}
              first={firstId === s.id}
              s={s}
              profile={profiles.find((p) => p.id === s.profile_id) ?? null}
              running={runningIds.has(s.id)}
              live={turns.find((r) => r.session_id === s.id) ?? null}
              now={now}
              canKeep={!anyRunning && sides.length > 1}
              onOpen={() => onOpen(s)}
              onKeep={() => onKeep(s)}
              onOpenFile={(path) => onOpenFile(s, path)}
            />
          ))}
        </div>
      )}
      <p className="shrink-0 px-4 pb-3 text-center text-caption text-muted-foreground">{t("ws.compare.footer")}</p>
    </div>
  );
}

/** The side that finished first: the earliest last reply among the sides
 *  that are done, when at least two are (one alone isn't a race). */
export function firstFinished(sides: Session[], running: ReadonlySet<string>): string | null {
  const ends = sides
    .filter((s) => !running.has(s.id) && sideStatus(s, false) === "done")
    .map((s) => ({ id: s.id, ts: [...s.messages].reverse().find((m) => m.role === "agent")?.ts ?? Infinity }));
  if (ends.length < 2) return null;
  ends.sort((a, b) => a.ts - b.ts);
  return ends[0].ts < ends[1].ts ? ends[0].id : null;
}

function Side({
  letter,
  first,
  s,
  profile,
  running,
  live,
  now,
  canKeep,
  onOpen,
  onKeep,
  onOpenFile,
}: {
  /** A, B, C, D: the side's place on the page */
  letter: string;
  /** its answer came in first */
  first: boolean;
  s: Session;
  profile: Profile | null;
  running: boolean;
  live: RunningTurn | null;
  now: number;
  canKeep: boolean;
  onOpen: () => void;
  onKeep: () => void;
  onOpenFile: (path: string) => void;
}) {
  const t = useT();
  const status = sideStatus(s, running);
  // a side's own branch only: its extra folders are plain folders, not part of the comparison
  const files = useMemo(() => sessionFiles(s).filter((f) => !f.folder), [s]);
  const reply = lastReply(s);
  const last = sessionTurns(s).at(-1);
  const tm = last?.turn ?? null;
  const cost = turnCostInfo(tm, last?.meta != null ? (s.messages[last.meta]?.ts ?? 0) * 1000 : undefined);
  const tokens = (tm?.tokens_in ?? 0) + (tm?.tokens_out ?? 0);
  const provider = profile?.provider ?? s.messages.find((m) => m.provider)?.provider ?? null;
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-panel">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <span
          className="grid size-5 shrink-0 place-items-center rounded-md border border-border text-caption font-semibold text-muted-foreground"
          aria-label={t("ws.compare.side", { l: letter })}
        >
          {letter}
        </span>
        {provider && <ProviderLogo provider={provider} className="size-4" />}
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-semibold">
            {provider ? providerName(provider) : "—"}
            {profile && accountName(profile) !== providerName(profile.provider) && (
              <span className="font-normal text-muted-foreground"> · {accountName(profile)}</span>
            )}
          </div>
          {s.worktree && (
            <div className="flex items-center gap-1 truncate font-mono text-caption text-muted-foreground">
              <GitBranch className="size-3 shrink-0" />
              {s.worktree.branch}
            </div>
          )}
        </div>
        {first && (
          <span className="flex shrink-0 items-center gap-1 text-caption text-muted-foreground">
            <Flag className="size-3" aria-hidden /> {t("ws.compare.first")}
          </span>
        )}
        <StatusChip status={status} />
      </header>
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-caption text-muted-foreground tabular-nums">
        {running ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            <span className="min-w-0 truncate">{live?.step ? stepLabel(live.step, t) : t("chat.stage.thinking")}</span>
            {live && <span className="ml-auto shrink-0">{fmtDuration(now - live.started * 1000, t)}</span>}
          </>
        ) : tm ? (
          <>
            {files.length > 0 && (
              <span className="ml-auto flex shrink-0 items-center gap-1">
                {files.length === 1 ? t("chat.turn.file") : t("chat.turn.files", { n: files.length })}
                <span className="font-mono text-ok">+{added}</span>
                <span className="font-mono text-destructive">−{removed}</span>
              </span>
            )}
          </>
        ) : (
          <span>{t("ws.compare.waiting")}</span>
        )}
      </div>
      <ScrollArea fit className="min-h-0 flex-1">
        <div className="px-3 py-2.5">
          {reply ? (
            <SideReply text={reply} sessionId={s.id} />
          ) : (
            <p className="text-label text-muted-foreground">{running ? t("ws.compare.working") : t("ws.compare.noReply")}</p>
          )}
          {files.length > 0 && (
            <div className="mt-3 rounded-lg border border-border bg-background/40 p-1">
              {files.map((f) => (
                <FileChangeRow
                  key={`${f.path}:${f.turns}:${f.added}`}
                  loadDiff={() => api.sessionDiff(s.id, f.path)}
                  path={f.path}
                  status={f.status}
                  added={f.added}
                  removed={f.removed}
                  onOpen={f.status === "D" ? undefined : () => onOpenFile(`${s.workdir}/${f.path}`)}
                  sessionId={s.id}
                />
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
      {/* the run in numbers, tabular so the sides line up */}
      {tm && !running && (
        <dl className="grid shrink-0 grid-cols-3 gap-2 border-t border-border px-3 py-2 text-caption">
          <div>
            <dt className="text-caption text-muted-foreground">{t("ws.compare.m.time")}</dt>
            <dd className="tabular-nums">{fmtDuration(tm.duration_ms, t)}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">{t("ws.compare.m.tokens")}</dt>
            <dd className="tabular-nums">{tokens > 0 ? fmtTokens(tokens) : "—"}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">{t("ws.compare.m.cost")}</dt>
            <dd className="tabular-nums">{cost != null ? <CostLabel cost={cost} /> : "—"}</dd>
          </div>
        </dl>
      )}
      <footer className="flex items-center gap-2 border-t border-border px-3 py-2">
        <Button variant="ghost" size="sm" className="h-7 text-label" onClick={onOpen}>
          <ExternalLink className="size-3.5" /> {t("ws.compare.open")}
        </Button>
        <Button size="sm" className="ml-auto h-7 text-label" disabled={!canKeep} onClick={onKeep}>
          <Trophy className="size-3.5" /> {t("ws.compare.keep")}
        </Button>
      </footer>
    </section>
  );
}

/** A side's latest reply: sanitized markdown whose code blocks work like the
 *  chat's (copy, wrap, "Show all", highlighting) and whose links open
 *  outside, http(s) only — agent markdown is untrusted. "Show here" on an
 *  html/svg block draws it in a visual's sandboxed frame, as in the chat. */
function SideReply({ text, sessionId }: { text: string; sessionId: string }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const html = renderMarkdown(text);
  const [visual, setVisual] = useState<string | null>(null);
  // the dialog draws the last one while it fades out (lib/use-last.ts)
  const shownVisual = useLast(visual);
  useEffect(() => {
    if (ref.current) void highlightIn(ref.current);
  }, [html]);
  const openLink = (href: string) => {
    if (/^https?:\/\//i.test(href)) void api.openUrl(href);
  };
  const onShow = (code: string) => {
    void api.visualFromBlock(sessionId, code).then(setVisual, (e) => toastError(e));
  };
  return (
    <>
      <div
        ref={ref}
        className="msg-body text-body leading-relaxed"
        data-code-show=""
        onClick={(e) => {
          if (codeClick(e, { onShow })) return;
          const a = (e.target as Element).closest("a");
          if (!a) return;
          e.preventDefault();
          openLink(a.getAttribute("href") ?? "");
        }}
        onKeyDown={(e) => {
          codeKey(e, { onShow });
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <Dialog open={!!visual} onOpenChange={(o) => !o && setVisual(null)}>
        <DialogContent className="max-w-3xl">
          <DialogTitle>{t("code.showHere")}</DialogTitle>
          {shownVisual && <VisualCard session={sessionId} id={shownVisual} title={t("code.blockVisual")} onOpenLink={openLink} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

const SIDE_TONE = { running: "neutral", done: "green", error: "red", limit: "amber", waiting: "neutral" } as const;

function StatusChip({ status }: { status: ReturnType<typeof sideStatus> }) {
  const t = useT();
  return (
    <StatusBadge tone={SIDE_TONE[status]} busy={status === "running"}>
      <span className={cn(status === "running" && "working-shimmer")}>{t(`ws.compare.status.${status}` as const)}</span>
    </StatusBadge>
  );
}
