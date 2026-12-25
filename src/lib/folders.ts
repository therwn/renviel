import type { FileStat, FolderTurn, Session, TurnMeta, UndoPreview } from "../api";
import type { I18nKey } from "../i18n";
import { baseName } from "./platform";

// A session's extra folders, as the footer, the Changes and History panels and
// the Undo confirmation read them (multi_folder.rs records them per turn in
// `TurnMeta.extra`). Pure, so the rules are tested without a DOM.

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** How many extra folders a turn tracks at most (multi_folder.rs `MAX_FOLDERS`). */
export const MAX_TRACKED_FOLDERS = 8;

/** One folder's part of a turn. `folder` null = the session's own folder. */
export interface TurnPart {
  folder: string | null;
  files: FileStat[];
  /** how many files changed in all (more than `files` holds on big turns) */
  total: number;
  /** this folder's part was put back by Undo */
  reverted: boolean;
}

/** Every folder the turn changed files in, the session's own folder first.
 *  A folder that wasn't tracked has no part (see `untrackedFolders`). */
export function turnParts(meta: TurnMeta): TurnPart[] {
  const out: TurnPart[] = [];
  const own = meta.files ?? [];
  if (own.length) out.push({ folder: null, files: own, total: Math.max(meta.files_total ?? 0, own.length), reverted: !!meta.reverted });
  for (const e of meta.extra ?? []) {
    const files = e.files ?? [];
    if (e.skipped || !files.length) continue;
    out.push({ folder: e.workdir, files, total: Math.max(e.files_total ?? 0, files.length), reverted: !!meta.reverted || !!e.reverted });
  }
  return out;
}

/** The turn changed files in an extra folder — its file list is grouped by folder. */
export const hasExtraFiles = (meta: TurnMeta): boolean => turnParts(meta).some((p) => p.folder !== null);

/** The footer's rows, every folder's, the session's own folder first. */
export const turnAllFiles = (meta: TurnMeta): FileStat[] => turnParts(meta).flatMap((p) => p.files);

/** How many files the turn changed, in every folder. */
export const turnFileCount = (meta: TurnMeta): number => turnParts(meta).reduce((n, p) => n + p.total, 0);

/** Anything of the turn left for Undo to put back (mirrors `FolderTurn::undoable`
 *  in multi_folder.rs for the extra folders). */
export function turnCanUndo(meta: TurnMeta): boolean {
  if (meta.reverted) return false;
  if (meta.pre && meta.files?.length) return true;
  return (meta.extra ?? []).some((e) => !e.reverted && !e.skipped && !!e.pre && !!e.post && !!e.files?.length);
}

/** The extra folders this turn couldn't keep checkpoints of. */
export const untrackedFolders = (meta: TurnMeta): FolderTurn[] => (meta.extra ?? []).filter((e) => !!e.skipped);

const REASONS: Record<string, I18nKey> = {
  "too-broad": "mf.reason.too-broad",
  "too-large": "mf.reason.too-large",
  failed: "mf.reason.failed",
  "contains-workdir": "mf.reason.contains-workdir",
  "too-many": "mf.reason.too-many",
};

/** The words for a `FolderTurn.skipped` reason. */
export const reasonKey = (reason: string | null | undefined): I18nKey => REASONS[reason ?? ""] ?? "mf.reason.failed";

const segments = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);

/** Short, distinct names for folders: the last path segment, with parent
 *  segments added only where two folders would otherwise read the same. */
export function folderLabels(folders: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const all = [...new Set(folders)];
  for (const f of all) {
    const mine = segments(f);
    const tail = (parts: string[], n: number) => parts.slice(-n).join("/");
    let n = 1;
    while (n < mine.length && all.some((o) => o !== f && tail(segments(o), n) === tail(mine, n))) n++;
    out.set(f, tail(mine, n) || baseName(f));
  }
  return out;
}

/** The absolute path of a changed file: `folder` null = the session's own. */
export const absPath = (folder: string | null, mainDir: string | undefined, rel: string): string | undefined => {
  const dir = folder ?? mainDir;
  return dir ? `${dir}/${rel}` : undefined;
};

/** What the Undo confirmation says for a turn that touched extra folders: how
 *  many files go back in each folder, and the files edited since, by folder. */
export function undoMessage(t: T, prev: UndoPreview): string {
  const parts: { dir: string | null; total: number; since: string[] }[] = [];
  if ((prev.total ?? prev.files.length) > 0) parts.push({ dir: prev.workdir ?? null, total: prev.total ?? prev.files.length, since: prev.changed_since });
  for (const e of prev.extra ?? []) parts.push({ dir: e.workdir, total: e.total ?? e.files.length, since: e.changed_since });
  const labels = folderLabels(parts.map((p) => p.dir).filter((d): d is string => !!d));
  const name = (d: string | null) => (d ? (labels.get(d) ?? baseName(d)) : t("mf.folder.session"));
  const list = parts.map((p) => t("mf.undo.line", { folder: name(p.dir), n: p.total })).join("\n");
  let msg = t("mf.undo.body", { n: parts.reduce((n, p) => n + p.total, 0), m: parts.length, list });
  for (const p of parts) {
    if (p.since.length) msg += "\n\n" + t("mf.undo.conflict", { folder: name(p.dir), files: p.since.slice(0, 6).join(", ") });
  }
  return msg;
}

/** What the Undo confirmation adds under its first lines, for any turn: the
 *  files it will delete because the turn created them, the ones it leaves
 *  because they were there before, and a warning when the check for later
 *  edits couldn't be made. Empty when there is nothing to add. */
export function undoNotes(t: T, prev: UndoPreview): string {
  const rows = [
    { dir: null as string | null, files: prev.files, kept: prev.kept ?? [] },
    ...(prev.extra ?? []).map((e) => ({ dir: e.workdir as string | null, files: e.files, kept: e.kept ?? [] })),
  ];
  const named = (dir: string | null, path: string) => (dir ? `${baseName(dir)}/${path}` : path);
  const shown = (list: string[]) => list.slice(0, 6).join(", ") + (list.length > 6 ? `, +${list.length - 6}` : "");
  const created = rows.flatMap((r) =>
    r.files.filter((f) => f.status === "A" && !r.kept.includes(f.path)).map((f) => named(r.dir, f.path)),
  );
  const kept = rows.flatMap((r) => r.kept.map((p) => named(r.dir, p)));
  const parts: string[] = [];
  if (created.length) parts.push(t("chat.turn.undoCreated", { files: shown(created) }));
  if (kept.length) parts.push(t("chat.turn.undoKept", { files: shown(kept) }));
  if (prev.changed_since_unknown || (prev.extra ?? []).some((e) => e.changed_since_unknown)) {
    parts.push(t("chat.turn.undoUnknown"));
  }
  return parts.map((p) => "\n\n" + p).join("");
}

/** Every extra folder the session knows: the ones it lists now and the ones
 *  its turns recorded (a removed folder's earlier changes are still there). */
export function extraRoots(s: Pick<Session, "extra_dirs" | "messages">): string[] {
  const out = new Set<string>(s.extra_dirs ?? []);
  for (const m of s.messages) for (const e of m.turn?.extra ?? []) out.add(e.workdir);
  return [...out];
}

/** The editor's breadcrumbs for a file: relative to the session's folder, or —
 *  for a file of one of its extra folders — named from that folder. Anything
 *  else keeps its whole path. */
export function crumbsFor(root: string, extras: string[], path: string): string[] {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const file = norm(path);
  const under = (dir: string): string | null => {
    const d = norm(dir);
    return d && (file === d || file.startsWith(d + "/")) ? d : null;
  };
  const inside = (d: string) => file.slice(d.length).replace(/^\/+/, "").split("/");
  const own = under(root);
  if (own) return inside(own);
  const nearest = extras
    .map(under)
    .filter((d): d is string => !!d)
    .sort((a, b) => b.length - a.length)[0];
  if (nearest) return [baseName(nearest), ...inside(nearest)];
  return file.replace(/^\/+/, "").split("/");
}
