import { useCallback, useContext, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CircleDot,
  Ellipsis,
  Rows3,
  GitBranch,
  History,
  Loader2,
  MessageSquare,
  Minus as MinusIcon,
  PictureInPicture2,
  Plus as PlusIcon,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  SquareKanban,
} from "lucide-react";
import RewindDialog from "./RewindDialog";
import { api, GitInfo, Profile, Session } from "../api";
import { useT } from "../i18n";
import { uiLocale } from "@/lib/locale-number";
import { cn } from "@/lib/utils";
import { ICON_BTN, ICON_BTN_SM } from "@/lib/chrome";
import { providerName } from "../providers";
import { stampedAccountName } from "@/lib/account-name";
import { sessionFiles, sessionTurns, undoableTurn, type HistoryTurn } from "@/lib/session-history";
import { absPath, hasExtraFiles, turnAllFiles, turnFileCount } from "@/lib/folders";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ProviderLogo } from "./Sidebar";
import { TurnFileList } from "./FolderGroups";
import { CostLabel, FileChangeRow, fmtDuration, fmtTokens, undoTurnFlow } from "./ChatExtras";
import { turnCostInfo } from "@/lib/pricing";
import { SourceControl } from "./SourceControl";
import { CheckIcon, CheckRow } from "./CheckUi";
import { FindingsAway, FindingsCount, ReviewPicker, ReviewRunning, useReviewBlock } from "./DiffReview";
import { CommitPicker, ScopeList, ScopeMenu, useScopeView, type ScopeFile } from "./ReviewScope";
import { listedAs } from "@/lib/git-stage";
import { StageFileRow, useStageAct } from "./StageGroups";
import { PanelHead, PanelHeadContext } from "./PanelHead";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { checkKey, findCheck } from "@/lib/check";
import { useVerify } from "@/lib/verify-api";
import { ownWords } from "@/lib/quotes";
import { setScopeChoice, useScopeChoice, type ScopeChoice } from "@/lib/review-scope";

// Two dock panels over the open session's transcript (lib/session-history):
// Changes = every file the agent changed in the session, each with its
// whole-session diff; History = the requests, newest first, each with its
// turn summary and what can be done from there (show, files, fork, undo).

const Plus = ({ n }: { n: number }) => <span className="font-mono text-caption text-ok">+{n}</span>;
const Minus = ({ n }: { n: number }) => <span className="font-mono text-caption text-destructive">−{n}</span>;

export function ChangesPanel({
  session,
  running,
  visible = true,
  allDiffs,
  onIssues,
  onLinear,
  onOpenFile,
}: {
  session: Session;
  running: boolean;
  /** the panel's tab is shown (the pull request's checks are re-read by
   *  themselves only then) */
  visible?: boolean;
  /** the "All diffs" page: whether it is on screen, opening and leaving it,
   *  and going to a file on it */
  allDiffs: { open: boolean; toggle: () => void; jump: (id: string) => void };
  /** opens "Start from an issue" (GitHub or GitLab) */
  onIssues?: () => void;
  /** opens "Start from a Linear issue" */
  onLinear?: () => void;
  onOpenFile: (path: string) => void;
}) {
  const t = useT();
  // which changes are listed (lib/review-scope.ts), per session and viewer
  const choice = useScopeChoice(session.id);
  const pick = (c: ScopeChoice) => setScopeChoice(session.id, c);
  const view = useScopeView(session, choice, visible);
  const own = choice.scope === "session";
  // (a list cut at its cap has no sum to show)
  const whole = view.files.length === view.total;
  const added = view.files.reduce((a, f) => a + f.added, 0);
  const removed = view.files.reduce((a, f) => a + f.removed, 0);
  // the session's own repository, as the foot last read it
  const [git, setGit] = useState<GitInfo | null>(null);
  // a stage from the rows here is the foot's news too: its Commit takes every
  // file or only the staged ones by what it knows
  const [written, setWritten] = useState<GitInfo | null>(null);
  const onStaged = useCallback((i: GitInfo) => {
    setGit(i);
    setWritten(i);
  }, []);
  const { act, busy } = useStageAct(session.id, onStaged);
  const { popOut } = useContext(PanelHeadContext);
  const verify = useVerify();
  const reviewBlock = useReviewBlock(session, running);
  const [reviewing, setReviewing] = useState(false);
  // the picker opens once the menu it was chosen in has closed: opened under
  // it, the menu's closing focus closed the picker too
  const then = useRef<(() => void) | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  // a column too narrow for its button has "All diffs" in the menu
  const diffsRef = useRef<HTMLButtonElement>(null);
  const [diffsInMenu, setDiffsInMenu] = useState(false);

  // Unstaged / Staged: a row has the stage buttons once the repository's
  // status names its file (the two lists are read apart)
  const staged = choice.scope === "staged";
  const entries = choice.scope === "unstaged" ? git?.unstaged : staged ? git?.staged : undefined;
  const stageRow = (f: ScopeFile) => {
    const entry = !allDiffs.open && entries && listedAs(entries, f.path);
    return entry ? (
      <StageFileRow
        key={f.id}
        sessionId={session.id}
        file={entry}
        staged={staged}
        disabled={running || busy}
        act={act}
        version={f.key}
        added={f.added}
        removed={f.removed}
        reviewPath={f.reviewPath}
        onOpen={f.abs ? () => onOpenFile(f.abs!) : undefined}
      />
    ) : null;
  };
  const paths = entries?.map((e) => e.path) ?? [];
  const stageAll = () =>
    void (staged
      ? act(t("gs.unstageAll"), (allow) => api.gitUnstage(session.id, paths, allow))
      : act(t("gs.stageAll"), (allow) => api.gitStage(session.id, paths, allow)));

  const forge = git?.repo && git.branch ? (git.gh && git.host === "github" ? "github" : git.glab && git.host === "gitlab" ? "gitlab" : null) : null;
  const canReview = own && view.files.length > 0 && reviewBlock !== undefined;
  const hasCheck = !!verify && !!findCheck(verify.checks, checkKey(session));

  return (
    // the files first (owner, 2026-12-22: the commit box, the pull request and
    // its checks pushed them under the panel's edge), what comes next at the
    // foot, everything rarer in the menu (owner, 2026-12-24)
    <div className="flex min-h-0 flex-1 flex-col [container:changes/size]" data-changes>
      <PanelHead
        lead={
          <>
            <ScopeMenu
              choice={choice}
              onChoice={pick}
              // a new folder is one entry of status, however many files it holds
              hints={{ unstaged: git?.unstaged?.some((e) => e.path.endsWith("/")) ? null : git?.unstaged?.length || null, staged: git?.staged?.length || null, branch: git?.base ?? null }}
              noGit={git && !git.repo ? t("ws.git.notRepo") : undefined}
              note={own ? t("ws.changes.note") : view.base ? `${t("scope.tip.branch")} · ${t("scope.base", { base: view.base })}` : undefined}
            />
            {own && (
              <span className="hidden shrink-0 @[8.5rem]/head:flex">
                <FindingsCount sessionId={session.id} />
              </span>
            )}
            {view.files.length > 0 && (
              // Only what fits whole is shown: the rest wraps to a line that is
              // cut off. The numbers come first in the source, so the file count
              // goes first; the empty `before` lets the numbers wrap too, and
              // each part brings its own space, so nothing is taken when none fits.
              // (a press on it is a press on the header, which moves the window)
              <span
                className="pointer-events-none -ml-2 flex h-5 min-w-0 flex-1 flex-row-reverse flex-wrap content-start justify-end overflow-hidden text-caption text-muted-foreground before:h-5 before:w-0 before:content-['']"
                data-changes-summary
              >
                {whole && added + removed > 0 && (
                  <span className="flex h-5 shrink-0 items-center gap-1.5 pl-2">
                    {added > 0 && <Plus n={added} />}
                    {removed > 0 && <Minus n={removed} />}
                  </span>
                )}
                <span className="flex h-5 shrink-0 items-center whitespace-nowrap pl-2">{view.total === 1 ? t("ws.changes.summaryOne") : t("ws.changes.summary", { n: view.total })}</span>
              </span>
            )}
          </>
        }
        tools={
          <>
            {(view.files.length > 0 || allDiffs.open) && (
              <button
                ref={diffsRef}
                type="button"
                aria-pressed={allDiffs.open}
                aria-label={t("diffs.title")}
                title={t(allDiffs.open ? "diffs.close" : "diffs.open")}
                onClick={allDiffs.toggle}
                className={cn(ICON_BTN, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @max-[12rem]/bar:hidden", allDiffs.open && "bg-accent text-foreground")}
              >
                <Rows3 aria-hidden />
              </button>
            )}
            <ReviewPicker session={session} open={reviewing} onOpenChange={setReviewing} returnFocus={moreRef}>
              <span className="flex">
                <DropdownMenu onOpenChange={(o) => o && setDiffsInMenu(!!diffsRef.current && diffsRef.current.offsetParent === null)}>
                  <DropdownMenuTrigger asChild>
                    <button ref={moreRef} type="button" aria-label={t("chg.more")} title={t("chg.more")} className={cn(ICON_BTN, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent")}>
                      <Ellipsis aria-hidden />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    onCloseAutoFocus={(e) => {
                      const next = then.current;
                      then.current = null;
                      if (!next) return;
                      e.preventDefault();
                      next();
                    }}
                  >
                    {diffsInMenu && (
                      <>
                        <DropdownMenuItem onSelect={allDiffs.toggle}>
                          <Rows3 aria-hidden />
                          {t(allDiffs.open ? "diffs.close" : "diffs.open")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    {entries && entries.length > 0 && (
                      <>
                        <DropdownMenuItem disabled={running || busy} onSelect={stageAll}>
                          {staged ? <MinusIcon aria-hidden /> : <PlusIcon aria-hidden />}
                          {t(staged ? "gs.unstageAll" : "gs.stageAll")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    {/* another account reads the changes, its findings land on the diffs (components/DiffReview.tsx) */}
                    {canReview && (
                      <DropdownMenuItem disabled={!!reviewBlock} title={reviewBlock ?? t("dr.button.tip")} onSelect={() => (then.current = () => setReviewing(true))}>
                        <ScanSearch aria-hidden />
                        {reviewBlock ? (
                          <span className="grid">
                            {t("chg.review")}
                            <span className="text-caption text-muted-foreground">{reviewBlock}</span>
                          </span>
                        ) : (
                          t("chg.review")
                        )}
                      </DropdownMenuItem>
                    )}
                    {verify && (
                      <DropdownMenuItem title={t("check.setupTip")} onSelect={() => (then.current = () => verify.edit(session))}>
                        <ShieldCheck aria-hidden />
                        {t(hasCheck ? "chg.checkEdit" : "check.setup")}
                      </DropdownMenuItem>
                    )}
                    {((onIssues && forge) || onLinear) && (canReview || verify) && <DropdownMenuSeparator />}
                    {onIssues && forge && (
                      <DropdownMenuItem onSelect={() => (then.current = onIssues)}>
                        <CircleDot aria-hidden />
                        {t(forge === "github" ? "chg.issueGithub" : "chg.issueGitlab")}
                      </DropdownMenuItem>
                    )}
                    {onLinear && (
                      <DropdownMenuItem onSelect={() => (then.current = onLinear)}>
                        <SquareKanban aria-hidden />
                        {t("ws.linear.open")}
                      </DropdownMenuItem>
                    )}
                    {popOut && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={popOut}>
                          <PictureInPicture2 aria-hidden />
                          {t("ws.dock.popOut")}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
            </ReviewPicker>
          </>
        }
      />
      <CommitPicker choice={choice} view={view} onChoice={pick} className="shrink-0 px-3 pb-1.5" />
      {own && <ReviewRunning session={session} />}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" data-changes-files>
        <ScopeList session={session} choice={choice} view={view} onOpenFile={onOpenFile} onJump={allDiffs.open ? allDiffs.jump : undefined} rowOf={stageRow} />
        {own && !allDiffs.open && <FindingsAway session={session} files={sessionFiles(session)} />}
      </div>
      {/* a long pull request or commit scrolls here and leaves the files their
          room; in a short panel (the bottom dock) an open box needs most of it,
          and the check waits until it is closed */}
      <div
        className="max-h-[65%] shrink-0 overflow-y-auto [@container_changes_(max-height:20rem)]:max-h-[85%] [@container_changes_(max-height:20rem)]:has-[[data-git-box]]:[&_[data-check-row]]:hidden"
        data-changes-git
      >
        <CheckRow session={session} running={running} />
        <SourceControl session={session} running={running} visible={visible} onOwn={setGit} written={written} staging={busy} />
      </div>
    </div>
  );
}

function when(ts: number): string {
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString(uiLocale(), { day: "numeric", month: "short" })} ${time}`;
}

export function HistoryPanel({
  session,
  profiles,
  running,
  onJump,
  onFork,
  onSession,
  onOpenFile,
}: {
  session: Session;
  /** to name each turn's account as it is shown everywhere */
  profiles?: readonly Profile[];
  running: boolean;
  /** show a message in the chat (switches to the agent view) */
  onJump: (index: number) => void;
  /** a new session with the transcript up to `index` */
  onFork: (index: number) => void;
  onSession: (s: Session) => void;
  onOpenFile: (path: string) => void;
}) {
  const t = useT();
  const turns = useMemo(() => sessionTurns(session), [session]);
  const undoable = useMemo(() => undoableTurn(turns), [turns]);
  // "Rewind to before this request…": the request's message index
  const [rewindAt, setRewindAt] = useState<number | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <RewindDialog session={session} index={rewindAt} running={running} onClose={() => setRewindAt(null)} onSession={onSession} />
      <div className="flex h-8 shrink-0 items-center pl-3 pr-2 text-caption text-muted-foreground">
        {turns.length === 1 ? t("ws.history.countOne") : t("ws.history.count", { n: turns.length })}
      </div>
      <ScrollArea fit className="min-h-0 flex-1 px-1.5">
        {turns.length === 0 ? (
          <p className="px-2 py-6 text-center text-label text-muted-foreground">{t("ws.history.empty")}</p>
        ) : (
          <ol className="pb-3">
            {turns
              .map((turn, i) => ({ turn, last: turns[i + 1] ? turns[i + 1].user - 1 : session.messages.length - 1 }))
              .reverse()
              .map(({ turn, last }, k) => (
                <HistoryRow
                  key={turn.user}
                  turn={turn}
                  lastIndex={last}
                  live={running && k === 0}
                  canUndo={!running && undoable?.user === turn.user}
                  session={session}
                  profiles={profiles}
                  onJump={onJump}
                  onFork={onFork}
                  onRewind={running ? undefined : setRewindAt}
                  onSession={onSession}
                  onOpenFile={onOpenFile}
                />
              ))}
          </ol>
        )}
      </ScrollArea>
    </div>
  );
}

function HistoryRow({
  turn,
  profiles,
  lastIndex,
  live,
  canUndo,
  session,
  onJump,
  onFork,
  onRewind,
  onSession,
  onOpenFile,
}: {
  turn: HistoryTurn;
  /** opens "Rewind to before this request…" (absent while a turn runs) */
  onRewind?: (index: number) => void;
  profiles?: readonly Profile[];
  /** the turn's last message (what a fork from here copies up to) */
  lastIndex: number;
  live: boolean;
  canUndo: boolean;
  session: Session;
  onJump: (index: number) => void;
  onFork: (index: number) => void;
  onSession: (s: Session) => void;
  onOpenFile: (path: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const tm = turn.turn;
  // every folder's rows (the session's own first); extra folders are grouped below
  const files = tm ? turnAllFiles(tm) : [];
  const grouped = !!tm && hasExtraFiles(tm);
  const tokens = (tm?.tokens_in ?? 0) + (tm?.tokens_out ?? 0);
  const cost = turnCostInfo(tm, turn.meta != null ? (session.messages[turn.meta]?.ts ?? 0) * 1000 : undefined);
  const firstLine = ownWords(turn.request).split("\n").find((l) => l.trim()) ?? "";
  const badge = live
    ? { text: t("ws.history.running"), cls: "text-info" }
    : tm?.reverted
      ? { text: t("ws.history.undone"), cls: "text-warn" }
      : turn.outcome === "limit"
        ? { text: t("ws.history.limit"), cls: "text-warn" }
        : turn.outcome === "error"
          ? { text: t("ws.history.error"), cls: "text-destructive" }
          : turn.outcome === "none"
            ? { text: t("ws.history.noReply"), cls: "text-muted-foreground" }
            : null;
  return (
    <li className="group/turn rounded-lg px-1.5 py-2 hover:bg-accent/50">
      <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
        {turn.provider && <ProviderLogo provider={turn.provider} className="size-3.5 shrink-0" />}
        <span className="min-w-0 truncate">
          {turn.provider
            ? (stampedAccountName({ provider: turn.provider, profile_label: turn.label }, profiles) ?? providerName(turn.provider))
            : "—"}
        </span>
        {badge && (
          <span className={cn("flex shrink-0 items-center gap-1", badge.cls)}>
            {live && <Loader2 className="size-3 animate-spin" aria-hidden />}
            {badge.text}
          </span>
        )}
        {turn.check && (
          <span className="flex shrink-0 items-center gap-1" data-check-badge={turn.check}>
            <CheckIcon state={turn.check} />
            {t(`check.history.${turn.check}` as const)}
          </span>
        )}
        <span className="ml-auto shrink-0 tabular-nums">{when(turn.ts)}</span>
      </div>
      <button
        type="button"
        onClick={() => onJump(turn.user)}
        title={t("ws.history.jump")}
        className="mt-1 block w-full text-left text-body leading-snug text-foreground/90 hover:text-foreground"
      >
        <span className="line-clamp-2 break-words">{firstLine}</span>
      </button>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
        {tm && (
          <span className="tabular-nums">
            {fmtDuration(tm.duration_ms, t)}
            {tokens > 0 && ` · ${t("chat.turn.tokens", { n: fmtTokens(tokens) })}`}
            {cost != null && (
              <>
                {" · "}
                <CostLabel cost={cost} />
              </>
            )}
          </span>
        )}
        {files.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className={cn(
              "flex items-center gap-1 rounded-md border border-border px-1.5 py-px hover:bg-accent hover:text-foreground",
              tm?.reverted && "line-through opacity-70"
            )}
          >
            {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            {files.length === 1 ? t("chat.turn.file") : t("chat.turn.files", { n: tm ? turnFileCount(tm) : files.length })}
            <Plus n={files.reduce((a, f) => a + f.added, 0)} />
            <Minus n={files.reduce((a, f) => a + f.removed, 0)} />
          </button>
        )}
        <span className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover/turn:opacity-100 group-has-[:focus-visible]/turn:opacity-100">
          <button type="button" className={ICON_BTN_SM} aria-label={t("ws.history.jump")} title={t("ws.history.jump")} onClick={() => onJump(turn.user)}>
            <MessageSquare />
          </button>
          {!live && (
            <button type="button" className={ICON_BTN_SM} aria-label={t("ws.history.fork")} title={t("ws.history.fork")} onClick={() => onFork(lastIndex)}>
              <GitBranch />
            </button>
          )}
          {onRewind && (
            <button
              type="button"
              className={ICON_BTN_SM}
              aria-label={t("rewind.history")}
              title={t("rewind.history")}
              onClick={() => onRewind(turn.user)}
              data-rewind-row
            >
              <History />
            </button>
          )}
          {canUndo && turn.meta != null && (
            <button
              type="button"
              className={ICON_BTN_SM}
              disabled={busy}
              aria-label={t("ws.history.undo")}
              title={t("ws.history.undo")}
              onClick={async () => {
                setBusy(true);
                await undoTurnFlow(session.id, turn.meta!, t, onSession);
                setBusy(false);
              }}
            >
              <RotateCcw />
            </button>
          )}
        </span>
      </div>
      {open && turn.meta != null && !grouped && (
        <div className="mt-1.5 rounded-lg border border-border bg-background/40 p-1">
          {files.map((f) => (
            <FileChangeRow
              key={f.path}
              loadDiff={() => api.turnDiff(session.id, turn.meta!, f.path)}
              {...f}
              onOpen={tm?.workdir ? () => onOpenFile(`${tm.workdir}/${f.path}`) : undefined}
              sessionId={session.id}
            />
          ))}
        </div>
      )}
      {open && turn.meta != null && grouped && tm && (
        // the turn changed files in an extra folder: one group per folder
        <div className="mt-1.5 rounded-lg border border-border bg-background/40 p-1">
          <TurnFileList
            meta={tm}
            mainDir={tm.workdir}
            row={(f, folder) => {
              const abs = absPath(folder, tm.workdir ?? undefined, f.path);
              return (
                <FileChangeRow
                  key={`${folder ?? ""}:${f.path}`}
                  loadDiff={() => api.turnDiff(session.id, turn.meta!, f.path, folder)}
                  {...f}
                  onOpen={abs ? () => onOpenFile(abs) : undefined}
                  sessionId={session.id}
                  reviewPath={folder ? abs : undefined}
                />
              );
            }}
          />
        </div>
      )}
    </li>
  );
}
