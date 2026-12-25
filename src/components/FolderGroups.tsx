import type { ReactNode } from "react";
import { Folder, FolderX } from "lucide-react";
import type { FileStat, Session, TurnMeta } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { folderLabels, MAX_TRACKED_FOLDERS, reasonKey, turnParts, untrackedFolders } from "@/lib/folders";
import type { FileChange } from "@/lib/session-history";

// A session's extra folders in the lists of changed files: the files are
// grouped under a small folder label when more than one folder is involved
// (the session's own folder first), and the footer says when an extra folder
// couldn't be tracked. The rows themselves are the callers' (`row`): they know
// how to load a diff and open a file.

/** The label over one folder's files. `folder` null = the session's own. */
function FolderHeader({
  folder,
  mainDir,
  label,
  count,
  reverted = false,
}: {
  folder: string | null;
  mainDir?: string | null;
  label: string;
  count: number;
  reverted?: boolean;
}) {
  const t = useT();
  const dir = folder ?? mainDir;
  return (
    <div
      className="flex items-center gap-1.5 px-1.5 pb-0.5 pt-1 text-caption font-medium text-muted-foreground"
      title={dir ? t(folder ? "mf.folder.extraTip" : "mf.folder.mainTip", { path: dir }) : undefined}
    >
      <Folder className="size-3 shrink-0 opacity-70" aria-hidden />
      <span className={cn("min-w-0 truncate", reverted && "line-through opacity-70")}>{label}</span>
      {reverted && <span className="shrink-0 text-warn">{t("mf.folder.undone")}</span>}
      <span className="ml-auto shrink-0 font-mono tabular-nums">{count}</span>
    </div>
  );
}

/** One turn's changed files, grouped by folder: `row` draws one file of
 *  `folder` (null = the session's own folder). */
export function TurnFileList({
  meta,
  mainDir,
  row,
}: {
  meta: TurnMeta;
  /** the session's own folder, as the turn recorded it */
  mainDir?: string | null;
  row: (f: FileStat, folder: string | null) => ReactNode;
}) {
  const t = useT();
  const parts = turnParts(meta);
  const labels = folderLabels([...(mainDir ? [mainDir] : []), ...parts.flatMap((p) => (p.folder ? [p.folder] : []))]);
  return (
    <>
      {parts.map((p) => (
        <div key={p.folder ?? "."} className="mt-1 first:mt-0">
          <FolderHeader
            folder={p.folder}
            mainDir={mainDir}
            label={p.folder ? (labels.get(p.folder) ?? p.folder) : mainDir ? (labels.get(mainDir) ?? mainDir) : t("mf.folder.session")}
            count={p.total}
            reverted={p.reverted}
          />
          {p.files.map((f) => row(f, p.folder))}
        </div>
      ))}
    </>
  );
}

/** The Changes panel's files: grouped by folder once an extra folder has
 *  changes in the session, a plain list (as ever) while it hasn't. */
export function ChangesList({ session, files, row }: { session: Session; files: FileChange[]; row: (f: FileChange) => ReactNode }) {
  const t = useT();
  if (!files.some((f) => f.folder)) return <>{files.map(row)}</>;
  // the files arrive sorted: the session's own folder, then each extra folder in turn
  const groups: { folder: string | null; files: FileChange[] }[] = [];
  for (const f of files) {
    const folder = f.folder ?? null;
    const last = groups[groups.length - 1];
    if (last && last.folder === folder) last.files.push(f);
    else groups.push({ folder, files: [f] });
  }
  const labels = folderLabels([session.workdir, ...groups.flatMap((g) => (g.folder ? [g.folder] : []))]);
  return (
    <>
      {groups.map((g) => (
        <div key={g.folder ?? "."} className="mt-1 first:mt-0">
          <FolderHeader
            folder={g.folder}
            mainDir={session.workdir}
            label={labels.get(g.folder ?? session.workdir) ?? t("mf.folder.session")}
            count={g.files.length}
          />
          {g.files.map(row)}
        </div>
      ))}
    </>
  );
}

/** "1 folder not tracked" under a turn: an extra folder it couldn't keep
 *  checkpoints of (too broad, too large…) — its changes aren't shown and
 *  can't be undone. Nothing when every extra folder was tracked. */
export function UntrackedChip({ meta }: { meta: TurnMeta }) {
  const t = useT();
  const skipped = untrackedFolders(meta);
  if (!skipped.length) return null;
  const labels = folderLabels(skipped.map((s) => s.workdir));
  const tip = [
    t("mf.notTracked.tip"),
    ...skipped.map((s) => `${labels.get(s.workdir) ?? s.workdir}: ${t(reasonKey(s.skipped), { n: MAX_TRACKED_FOLDERS })}`),
  ].join("\n");
  return (
    <span className="flex items-center gap-1 text-warn" title={tip}>
      <FolderX className="size-3" aria-hidden />
      {skipped.length === 1 ? t("mf.notTracked.one") : t("mf.notTracked", { n: skipped.length })}
    </span>
  );
}
