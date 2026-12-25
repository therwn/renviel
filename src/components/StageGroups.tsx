import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, Minus, Plus, Undo2, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog, GitFile, GitInfo, HunkAction, StageDiff } from "../api";
import { withGitConsent } from "@/lib/git-consent";
import { bumpGitWrites, gitRefusal, hunkActionsFor, isIntentToAdd, pathParts } from "@/lib/git-stage";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { DiffView, FILE_ROW_BTN, FileChangeRow } from "./ChatExtras";

// Source Control's Staged and Changes groups (git_stage.rs): per file Stage,
// Unstage and Discard, per hunk Stage / Unstage / Revert on the file's diff.
// The webview never sends a patch: a hunk button names the file, the hunk's
// number and the fingerprint of the diff it showed, and the backend reads the
// diff again (a file that moved on is refused with `git:stale`, the diff is
// then read anew). Every write asks the commit consent the first time
// (withGitConsent) and is refused while a turn runs; Discard and Revert hunk
// throw work away, so the window asks first.

const STATUS_FG: Record<string, string> = {
  A: "text-ok",
  "?": "text-ok",
  D: "text-destructive",
  M: "text-warn",
  R: "text-info",
  U: "text-destructive",
};

/** a row's icon button: 20px, so a file row stays one line of the list */
const ROW_BTN =
  "flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-background hover:text-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3";

type Act = (label: string, run: (allow?: string) => Promise<GitInfo>, file?: string) => Promise<void>;

/** Runs one write to the index or the work tree: the consent, the words of a
 *  failure, and the panel's git scopes read again after it. `onBusy` hears a
 *  write begin and end, also once the list itself is gone. */
export function useStageAct(sessionId: string, onInfo: (i: GitInfo) => void, onBusy?: (b: boolean) => void): { busy: boolean; version: number; act: Act } {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  // an answer for the session left behind isn't this one's status
  const shown = useRef(sessionId);
  shown.current = sessionId;
  const act: Act = useCallback(
    async (label, run, file) => {
      setBusy(true);
      onBusy?.(true);
      try {
        const next = await withGitConsent(run, confirmDialog);
        if (next && shown.current === sessionId) onInfo(next);
      } catch (e) {
        const refused = gitRefusal(e, t);
        if (refused) toast.error(refused);
        else if (String(e).includes("git:stale")) toast.error(t("gs.stale", { file: file ?? "" }));
        else if (String(e).includes("git:new-file")) toast.error(t("gs.newFileRevert", { file: file ?? "" }));
        else toast.error(t("ws.git.failed", { what: label, error: String(e) }));
      } finally {
        setBusy(false);
        onBusy?.(false);
        setVersion((v) => v + 1);
        // the Changes panel's unstaged / staged scopes read themselves again
        bumpGitWrites(sessionId);
      }
    },
    [onInfo, onBusy, t, sessionId],
  );
  return { busy, version, act };
}

/** What one listed file offers: stage or unstage it, discard it, a hunk. */
function useFileActs({ sessionId, folder, file, staged, act }: { sessionId: string; folder?: string; file: GitFile; staged: boolean; act: Act }) {
  const t = useT();
  const untracked = file.status === "?";
  // `git add -N`: in Changes, "A" means only that (git keeps no copy of it),
  // and "R" a tracked file moved to a path marked that way
  const marked = !staged && isIntentToAdd(file);
  const movedFrom = marked && file.status === "R" ? file.from : undefined;
  const discard = async () => {
    const body = untracked
      ? t("gs.discard.bodyNew", { file: file.path })
      : movedFrom
        ? t("gs.discard.bodyMoved", { file: file.path, from: movedFrom })
        : marked
          ? t("gs.discard.bodyMarked", { file: file.path })
          : t("gs.discard.body", { file: file.path });
    if (!(await confirmDialog(body, t("gs.discard.title"), { yes: "discard" }))) return;
    await act(t("gs.discard"), (allow) => api.gitDiscard(sessionId, [file.path], allow, folder));
  };
  const stage = () =>
    void (staged
      ? act(t("gs.unstage"), (allow) => api.gitUnstage(sessionId, [file.path], allow, folder))
      : act(t("gs.stage"), (allow) => api.gitStage(sessionId, [file.path], allow, folder)));
  const onHunk = async (diff: StageDiff | null, action: HunkAction, hunk: number) => {
    if (!diff?.fingerprint) return;
    if (action === "revert" && !(await confirmDialog(t("gs.revert.body", { file: file.path }), t("gs.revert.title"), { yes: "undo" }))) return;
    const label = t(action === "stage" ? "gs.stageHunk" : action === "unstage" ? "gs.unstageHunk" : "gs.revertHunk");
    const fp = diff.fingerprint;
    const call = (allow?: string) => api.gitApplyHunk(sessionId, file.path, action, hunk, fp, allow, folder);
    await act(label, call, file.path);
  };
  return { untracked, marked, movedFrom, discard, stage, onHunk };
}

/** A file of the panel's Unstaged or Staged view: the usual row (its lines take
 *  review comments) with the stage buttons on it and on its hunks. */
export function StageFileRow({
  sessionId,
  file,
  staged,
  disabled,
  act,
  version,
  added,
  removed,
  reviewPath,
  onOpen,
}: {
  sessionId: string;
  file: GitFile;
  staged: boolean;
  disabled: boolean;
  act: Act;
  version: string;
  added: number;
  removed: number;
  reviewPath?: string;
  onOpen?: () => void;
}) {
  const t = useT();
  const [diff, setDiff] = useState<StageDiff | null>(null);
  const { discard, stage, onHunk } = useFileActs({ sessionId, file, staged, act });
  return (
    <FileChangeRow
      loadDiff={async () => {
        const d = await api.gitStageDiff(sessionId, file.path, staged, undefined);
        setDiff(d);
        return d.text;
      }}
      version={version}
      path={file.path}
      status={file.status === "?" ? "A" : file.status}
      added={added}
      removed={removed}
      sessionId={sessionId}
      reviewPath={reviewPath}
      onOpen={onOpen}
      hunkActions={diff?.fingerprint ? { actions: hunkActionsFor(file, staged), busy: disabled, onAction: (a, n) => void onHunk(diff, a, n) } : undefined}
      actions={
        <>
          {/* git can't put back a file in conflict, and a folder listed here is a repository of its own */}
          {!staged && file.status !== "U" && !file.path.endsWith("/") && (
            <button type="button" disabled={disabled} onClick={() => void discard()} aria-label={t("gs.discard")} title={t("gs.discard")} className={FILE_ROW_BTN}>
              <Undo2 />
            </button>
          )}
          <button type="button" disabled={disabled} onClick={stage} aria-label={t(staged ? "gs.unstage" : "gs.stage")} title={t(staged ? "gs.unstage" : "gs.stage")} className={FILE_ROW_BTN}>
            {staged ? <Minus /> : <Plus />}
          </button>
        </>
      }
    />
  );
}

export function StageGroups({
  sessionId,
  folder,
  info,
  running,
  onInfo,
  onBusy,
}: {
  sessionId: string;
  folder?: string;
  info: GitInfo;
  running: boolean;
  /** what a write answered: the block's status, read again */
  onInfo: (i: GitInfo) => void;
  onBusy?: (b: boolean) => void;
}) {
  const t = useT();
  // `version` moves on every write, so open diffs read themselves again
  const { busy, version, act } = useStageAct(sessionId, onInfo, onBusy);
  const staged = info.staged ?? [];
  const unstaged = info.unstaged ?? [];

  const off = busy || running;
  return (
    <div className="mt-1 space-y-1.5" data-stage-groups>
      {staged.length > 0 && (
        <Group
          title={t("gs.staged")}
          files={staged}
          all={{
            label: t("gs.unstageAll"),
            icon: Minus,
            run: () => act(t("gs.unstageAll"), (allow) => api.gitUnstage(sessionId, staged.map((f) => f.path), allow, folder)),
          }}
          disabled={off}
          row={(f) => (
            <FileRow
              key={`s:${f.path}`}
              sessionId={sessionId}
              folder={folder}
              file={f}
              staged
              version={version}
              disabled={off}
              act={act}
            />
          )}
        />
      )}
      {unstaged.length > 0 && (
        <Group
          title={t("gs.changes")}
          files={unstaged}
          all={{
            label: t("gs.stageAll"),
            icon: Plus,
            run: () => act(t("gs.stageAll"), (allow) => api.gitStage(sessionId, unstaged.map((f) => f.path), allow, folder)),
          }}
          disabled={off}
          row={(f) => (
            <FileRow
              key={`u:${f.path}`}
              sessionId={sessionId}
              folder={folder}
              file={f}
              staged={false}
              version={version}
              disabled={off}
              act={act}
            />
          )}
        />
      )}
    </div>
  );
}

function Group({
  title,
  files,
  all,
  disabled,
  row,
}: {
  title: string;
  files: GitFile[];
  all: { label: string; icon: LucideIcon; run: () => void };
  disabled: boolean;
  row: (f: GitFile) => ReactNode;
}) {
  const Icon = all.icon;
  return (
    <section className="rounded-md border border-border" aria-label={title}>
      <div className="group/grp flex h-7 items-center gap-1 pl-2 pr-1 text-caption text-muted-foreground">
        <span className="font-medium text-foreground/80">{title}</span>
        <span className="tabular-nums">{files.length}</span>
        <span className="flex-1" />
        <button
          type="button"
          disabled={disabled}
          onClick={all.run}
          aria-label={all.label}
          title={all.label}
          className={cn(ROW_BTN, "opacity-0 focus-visible:opacity-100 group-hover/grp:opacity-100 disabled:opacity-0")}
        >
          <Icon />
        </button>
      </div>
      <ul className="max-h-[min(18rem,35cqh)] overflow-auto px-0.5 pb-1 text-label">{files.map(row)}</ul>
    </section>
  );
}

function FileRow({
  sessionId,
  folder,
  file,
  staged,
  version,
  disabled,
  act,
}: {
  sessionId: string;
  folder?: string;
  file: GitFile;
  staged: boolean;
  version: number;
  disabled: boolean;
  act: Act;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<StageDiff | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);
  const { untracked, marked, movedFrom, discard, stage, onHunk } = useFileActs({ sessionId, folder, file, staged, act });

  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const d = await api.gitStageDiff(sessionId, file.path, staged, folder);
      if (n !== seq.current) return;
      setDiff(d);
      setErr(null);
    } catch (e) {
      if (n === seq.current) setErr(String(e));
    }
  }, [sessionId, file.path, staged, folder]);

  // an open diff follows every write (its hunks moved)
  useEffect(() => {
    if (open) void load();
  }, [open, load, version]);

  const letter = untracked ? "A" : file.status;
  const { name, dir } = pathParts(file.path);
  const tip = untracked
    ? t("gs.untracked")
    : movedFrom
      ? t("gs.movedMarked", { from: movedFrom })
      : marked
        ? t("gs.intentToAdd")
        : file.status === "U"
          ? t("gs.conflict")
          : file.from
            ? t("gs.renamed", { from: file.from })
            : undefined;

  return (
    <li data-stage-file={file.path} data-staged={staged || undefined}>
      <div className="group/sf flex min-w-0 items-center gap-1 rounded px-1 hover:bg-accent/60">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className={cn("w-3 shrink-0 text-center text-caption font-medium", STATUS_FG[file.status])} title={tip}>
            {letter}
          </span>
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5" title={file.path}>
            <span className="max-w-full shrink-0 truncate">{name}</span>
            {dir && <span className="min-w-0 truncate text-caption text-muted-foreground">{dir}</span>}
          </span>
        </button>
        <span className="flex shrink-0 items-center opacity-0 group-hover/sf:opacity-100 group-has-[:focus-visible]/sf:opacity-100">
          {!staged && file.status !== "U" && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => void discard()}
              aria-label={t("gs.discard")}
              title={t("gs.discard")}
              className={ROW_BTN}
            >
              <Undo2 />
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={stage}
            aria-label={staged ? t("gs.unstage") : t("gs.stage")}
            title={staged ? t("gs.unstage") : t("gs.stage")}
            className={ROW_BTN}
          >
            {staged ? <Minus /> : <Plus />}
          </button>
        </span>
      </div>
      {open && (
        <div className="mx-1 mb-1 mt-0.5">
          {diff ? (
            diff.text.trim() ? (
              <DiffView
                text={diff.text}
                hunkActions={
                  diff.fingerprint
                    ? { actions: hunkActionsFor(file, staged), busy: disabled, onAction: (a, n) => void onHunk(diff, a, n) }
                    : undefined
                }
              />
            ) : (
              <div className="text-caption text-muted-foreground">{t("gs.noDiff")}</div>
            )
          ) : err ? (
            <div className="text-caption text-muted-foreground">{t("chat.turn.diffFailed")}</div>
          ) : (
            <div className="flex items-center gap-1 text-caption text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              {t("chat.turn.diffLoading")}
            </div>
          )}
        </div>
      )}
    </li>
  );
}
