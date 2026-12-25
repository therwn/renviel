import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { api, CommitRow, FileStat, ScopeFiles, Session, TurnMeta } from "../api";
import { useT } from "../i18n";
import { absPath, hasExtraFiles, turnParts } from "@/lib/folders";
import { fileStamps, sessionFiles, type FileChange } from "@/lib/session-history";
import { useGitWrites } from "@/lib/git-stage";
import { codeText, GIT_MISSING } from "@/lib/backend-codes";
import { cn } from "@/lib/utils";
import { isGitScope, lastTurn, scopeReviewPath, SCOPES, type ScopeChoice, type ReviewScope } from "@/lib/review-scope";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Segmented } from "./Segmented";
import { FileChangeRow } from "./ChatExtras";
import { ChangesList, TurnFileList } from "./FolderGroups";

// Which changes are shown and their files, for the Changes panel and the "All
// diffs" page (AllDiffs.tsx) alike: the session's (every file the agent
// changed) and its last turn's come from the checkpoints, the unstaged /
// staged / commit / branch ones from the person's own repository
// (git_scope.rs, read only).

const LABEL = {
  session: "scope.session",
  turn: "scope.turn",
  unstaged: "scope.unstaged",
  staged: "scope.staged",
  commit: "scope.commit",
  branch: "scope.branch",
} as const satisfies Record<ReviewScope, string>;
const TIP = {
  session: "scope.tip.session",
  turn: "scope.tip.turn",
  unstaged: "scope.tip.unstaged",
  staged: "scope.tip.staged",
  commit: "scope.tip.commit",
  branch: "scope.tip.branch",
} as const satisfies Record<ReviewScope, string>;

/** The scope switch of the "All diffs" page. */
export function ScopeBar({ choice, onChoice, className }: { choice: ScopeChoice; onChoice: (c: ScopeChoice) => void; className?: string }) {
  const t = useT();
  return (
    // a narrow dock wraps the switch onto a second line: every scope stays in view
    <div className={className} title={t(TIP[choice.scope])} data-review-scope={choice.scope}>
      <Segmented
        size="sm"
        label={t("scope.label")}
        value={choice.scope}
        options={SCOPES.map((s) => ({ v: s, l: t(LABEL[s]) }))}
        onChange={(scope) => onChoice({ scope, rev: scope === "commit" ? choice.rev : null })}
        className="w-full flex-wrap"
      />
    </div>
  );
}

/** The same choice as one quiet button (the Changes panel's header): its name
 *  opens the list. `hints` = what a git scope holds now, said beside it; `noGit`
 *  = why the git scopes can't be chosen. */
export function ScopeMenu({
  choice,
  onChoice,
  hints,
  noGit,
  note,
}: {
  choice: ScopeChoice;
  onChoice: (c: ScopeChoice) => void;
  hints?: Partial<Record<ReviewScope, string | number | null>>;
  noGit?: string;
  /** more on what is listed now, for the button's tooltip */
  note?: string;
}) {
  const t = useT();
  const name = (s: ReviewScope) => t(s === "session" ? "scope.menu.session" : LABEL[s]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-review-scope={choice.scope}
          aria-label={`${t("scope.label")}: ${name(choice.scope)}`}
          title={note ?? t(TIP[choice.scope])}
          className="flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-label font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent"
        >
          <span className="min-w-0 truncate">{name(choice.scope)}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        {SCOPES.map((s) => (
          <Fragment key={s}>
            {s === "unstaged" && <DropdownMenuSeparator />}
            <DropdownMenuItem
              role="menuitemradio"
              aria-checked={choice.scope === s}
              disabled={isGitScope(s) && !!noGit}
              title={isGitScope(s) && noGit ? noGit : t(TIP[s])}
              onSelect={() => onChoice({ scope: s, rev: s === "commit" ? choice.rev : null })}
            >
              <span className="flex-1">{s === "commit" ? t("scope.menu.commit") : name(s)}</span>
              {hints?.[s] != null && <span className="max-w-32 truncate text-caption tabular-nums text-muted-foreground">{hints[s]}</span>}
              <Check className={cn("size-3.5", choice.scope !== s && "invisible")} aria-hidden />
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One changed file of a scope: what its row and its card on the page need. */
export interface ScopeFile {
  /** folder and path: the same file in every scope that lists it */
  id: string;
  /** moves with what the file's diff holds */
  key: string;
  /** which version of the file the list knows, for a diff that can't tell
   *  (lib/diff-seen.ts) */
  stamp: string;
  path: string;
  /** one of the session's extra folders; null = the session's own (or the
   *  repository's top, in a git scope) */
  folder: string | null;
  status: string;
  added: number;
  removed: number;
  /** how many turns changed it (the session scope) */
  turns?: number;
  /** where it is, to open it in the editor */
  abs: string | null;
  /** what a review comment calls it when `path` alone is ambiguous */
  reviewPath?: string;
  /** its diff; `whole` = with every unchanged line of the file */
  load: (whole?: boolean) => Promise<string>;
}

export interface ScopeView {
  files: ScopeFile[];
  total: number;
  /** the branch scope's base */
  base: string | null;
  /** the commit scope's picker: its rows (null = not read yet) and the one shown */
  commits: CommitRow[] | null;
  rev: string | null;
  /** said instead of the list while there is none: being read, failed, nothing changed */
  note: { text: string; busy?: boolean } | null;
}

const NO_FILES: ScopeFile[] = [];

const fileId = (folder: string | null | undefined, path: string) => `${folder ?? ""}\0${path}`;

const sessionFile = (session: Session, f: FileChange, stamp: string): ScopeFile => ({
  id: fileId(f.folder, f.path),
  key: `${f.folder ?? ""}:${f.path}:${f.turns}:${f.added}:${f.removed}:${stamp}`,
  stamp,
  path: f.path,
  folder: f.folder ?? null,
  status: f.status,
  added: f.added,
  removed: f.removed,
  turns: f.turns,
  abs: `${f.folder ?? session.workdir}/${f.path}`,
  reviewPath: f.folder ? `${f.folder}/${f.path}` : undefined,
  load: (whole) => api.sessionDiff(session.id, f.path, f.folder, whole),
});

const turnFile = (session: Session, tm: TurnMeta, index: number, folder: string | null, f: FileStat): ScopeFile => {
  const abs = absPath(folder, tm.workdir ?? undefined, f.path);
  const stamp = (folder ? tm.extra?.find((e) => e.workdir === folder)?.post : tm.post) ?? "";
  return {
    id: fileId(folder, f.path),
    key: `${index}:${folder ?? ""}:${f.path}:${stamp}`,
    stamp,
    path: f.path,
    folder,
    status: f.status,
    added: f.added,
    removed: f.removed,
    abs: abs ?? null,
    reviewPath: folder ? abs : undefined,
    load: (whole) => api.turnDiff(session.id, index, f.path, folder, whole),
  };
};

/** The panel and the "All diffs" page read the same list for the same reason
 *  at the same moment: one read answers both. Only within that moment, so an
 *  answer from before a write is never handed on. */
const together = new Map<string, Promise<unknown>>();
function once<T>(key: string, read: () => Promise<T>): Promise<T> {
  let p = together.get(key) as Promise<T> | undefined;
  if (!p) {
    together.set(key, (p = read()));
    setTimeout(() => together.delete(key), 0);
  }
  return p;
}

/** The files of the chosen scope. A git scope is read again on a change of
 *  scope or commit, after every turn, after Source Control's own writes
 *  (stage, discard, a hunk, commit), when the view shows again and when the
 *  window gets focus back (an edit elsewhere). */
export function useScopeView(session: Session, choice: ScopeChoice, visible = true): ScopeView {
  const t = useT();
  const scope = isGitScope(choice.scope) ? choice.scope : null;
  // another session's commits are not this one's
  const [log, setLog] = useState<{ of: string; rows: CommitRow[] } | null>(null);
  const commits = log?.of === session.id ? log.rows : null;
  const rev = scope === "commit" ? (choice.rev ?? commits?.[0]?.hash ?? null) : null;
  // what is shown: an answer for another scope or commit counts as none, a
  // re-read of the same one keeps it until the new one is in
  const shown = `${session.id}\0${scope}\0${rev ?? ""}`;
  const [read, setRead] = useState<{ of: string; data: ScopeFiles | null; err: string | null } | null>(null);
  const seq = useRef(0);
  const writes = useGitWrites(session.id);
  // moves when the window gets focus back while the list is shown
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (!visible || !scope) return;
    const on = () => setFocusTick((n) => n + 1);
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [visible, scope]);

  // the commit picker's rows: once per session and after every turn or write
  useEffect(() => {
    if (scope !== "commit" || !visible) return;
    let live = true;
    once(`${session.id} log`, () => api.gitScopeCommits(session.id)).then(
      (rows) => live && setLog({ of: session.id, rows }),
      (e) => live && (setLog({ of: session.id, rows: [] }), setRead({ of: shown, data: null, err: String(e) })),
    );
    return () => {
      live = false;
    };
    // `shown` only names the failed read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, session.id, session.updated_at, writes, visible]);

  useEffect(() => {
    if (!visible || !scope) return;
    const n = ++seq.current;
    if (scope === "commit" && !rev) return;
    once(shown, () => api.gitScopeFiles(session.id, scope, rev)).then(
      (data) => n === seq.current && setRead({ of: shown, data, err: null }),
      (e) => n === seq.current && setRead((r) => ({ of: shown, data: r?.of === shown ? r.data : null, err: String(e) })),
    );
  }, [shown, scope, rev, session.id, session.updated_at, writes, focusTick, visible]);

  const own = useMemo(() => {
    if (choice.scope !== "session") return null;
    const stamps = fileStamps(session);
    return sessionFiles(session).map((f) => sessionFile(session, f, stamps.get(fileId(f.folder, f.path)) ?? ""));
  }, [choice.scope, session]);
  const turn = useMemo(() => {
    if (choice.scope !== "turn") return null;
    const last = lastTurn(session);
    const tm = last?.turn;
    if (!last || !tm || tm.reverted) return [];
    // an extra folder whose part was undone keeps its line in the panel only
    return turnParts(tm).flatMap((p) => (p.reverted ? [] : p.files.map((f) => turnFile(session, tm, last.meta!, p.folder, f))));
  }, [choice.scope, session]);
  const { data = null, err = null } = read?.of === shown ? read : {};
  const git = useMemo(
    () =>
      scope && data
        ? data.files.map(
            (f): ScopeFile => ({
              id: fileId(null, f.path),
              // an edit may change a diff without its counts: git_scope.rs
              // stamps every file, so only what changed is read again
              key: `${scope}:${rev ?? ""}:${f.path}:${f.stamp}`,
              stamp: f.stamp,
              path: f.path,
              folder: null,
              status: f.status,
              added: f.added,
              removed: f.removed,
              abs: `${data.root}/${f.path}`,
              reviewPath: scopeReviewPath(data.root, session.workdir, f.path),
              load: (whole) => api.gitScopeDiff(session.id, scope, f.path, rev, null, whole),
            })
          )
        : null,
    [scope, data, rev, session.id, session.workdir]
  );

  const plain = { base: null, commits, rev };
  if (own) return { ...plain, files: own, total: own.length, note: own.length ? null : { text: t("ws.changes.empty") } };
  if (turn) return { ...plain, files: turn, total: turn.length, note: turn.length ? null : { text: t("scope.empty.turn") } };
  let note: ScopeView["note"] = null;
  if (err === GIT_MISSING) note = { text: codeText(err) };
  else if (err) note = { text: err.includes("no base branch") ? t("scope.noBase") : t("scope.failed", { error: err }) };
  else if (scope === "commit" && commits && !commits.length) note = { text: t("scope.noCommits") };
  else if (!data) note = { text: t("scope.loading"), busy: true };
  else if (!data.files.length) note = { text: scope === "branch" ? t("scope.empty.branch", { base: data.base ?? "" }) : t(`scope.empty.${scope!}` as const) };
  return {
    files: note ? NO_FILES : (git ?? NO_FILES),
    total: note ? 0 : (data?.total ?? 0),
    base: scope === "branch" ? (data?.base ?? null) : null,
    commits,
    rev,
    note,
  };
}

/** Said where the files would be. */
export function ScopeNote({ note }: { note: { text: string; busy?: boolean } }) {
  return note.busy ? (
    <p className="flex items-center justify-center gap-1.5 px-2 py-6 text-label text-muted-foreground">
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
      {note.text}
    </p>
  ) : (
    <p className="px-2 py-6 text-center text-label leading-relaxed text-muted-foreground">{note.text}</p>
  );
}

/** The commit scope's commit; nothing in the other scopes. */
export function CommitPicker({ choice, view, onChoice, className }: { choice: ScopeChoice; view: ScopeView; onChoice: (c: ScopeChoice) => void; className?: string }) {
  const t = useT();
  if (choice.scope !== "commit" || !view.commits?.length) return null;
  return (
    <div className={className}>
      <Select value={view.rev ?? undefined} onValueChange={(v) => onChoice({ scope: "commit", rev: v })}>
        <SelectTrigger size="sm" className="w-full min-w-0 text-label data-[size=sm]:h-7" aria-label={t("scope.pickCommit")}>
          <SelectValue placeholder={t("scope.pickCommit")} />
        </SelectTrigger>
        <SelectContent className="max-h-80">
          {view.commits.map((c) => (
            <SelectItem key={c.hash} value={c.hash} className="text-label">
              <span className="font-mono text-muted-foreground">{c.short}</span>
              <span className="min-w-0 truncate">{c.subject}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** The scope's files as rows, each with its diff on a click, grouped by folder
 *  once an extra folder has changes (FolderGroups.tsx). `onJump` = the "All
 *  diffs" page is open: a click goes to the file there. */
export function ScopeList({
  session,
  choice,
  view,
  onOpenFile,
  onJump,
  rowOf,
}: {
  session: Session;
  choice: ScopeChoice;
  view: ScopeView;
  /** another row for a file (the panel's stage buttons); null = the usual one */
  rowOf?: (f: ScopeFile) => ReactNode | null;
  onOpenFile: (path: string) => void;
  onJump?: (id: string) => void;
}) {
  const t = useT();
  const row = (f: ScopeFile): ReactNode => rowOf?.(f) ?? (
    // keyed by what it shows: a new change re-reads the diff
    <div key={f.key} title={f.turns && f.turns > 1 ? t("ws.changes.turns", { n: f.turns }) : undefined}>
      <FileChangeRow
        loadDiff={() => f.load()}
        path={f.path}
        status={f.status}
        added={f.added}
        removed={f.removed}
        onOpen={f.abs ? () => onOpenFile(f.abs!) : undefined}
        sessionId={session.id}
        reviewPath={f.reviewPath}
        findings={choice.scope === "session"}
        onJump={onJump ? () => onJump(f.id) : undefined}
      />
    </div>
  );
  if (view.note) return <ScopeNote note={view.note} />;
  const byId = new Map(view.files.map((f) => [f.id, f]));
  const known = (folder: string | null | undefined, path: string) => {
    const f = byId.get(fileId(folder, path));
    return f ? row(f) : null;
  };
  if (choice.scope === "session") return <ChangesList session={session} files={sessionFiles(session)} row={(f) => known(f.folder, f.path)} />;
  const last = choice.scope === "turn" ? lastTurn(session) : null;
  if (last?.turn && hasExtraFiles(last.turn)) {
    const tm = last.turn;
    return <TurnFileList meta={tm} mainDir={tm.workdir} row={(f, folder) => row(byId.get(fileId(folder, f.path)) ?? turnFile(session, tm, last.meta!, folder, f))} />;
  }
  return (
    <div data-scope-list={choice.scope}>
      {view.files.map(row)}
      {view.total > view.files.length && <p className="px-2 py-2 text-caption text-muted-foreground">{t("scope.more", { n: view.total - view.files.length })}</p>}
    </div>
  );
}
