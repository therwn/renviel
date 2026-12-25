import type { RepoBlock } from "../api";
import { tt, type I18nKey } from "../i18n";
import { folderLabels } from "./folders";

// Source Control with one block per repository (SourceControl.tsx over
// multi_repo.rs): the session's own folder first, then each extra folder that
// is a repository of its own. Pure, so the rules are tested without a window:
// which blocks there are, what they are called, and how a prompt about an
// extra repository tells the agent where it is.

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** A block of one of the session's extra folders (`folder` is what its git
 *  commands name). */
export type ExtraBlock = RepoBlock & { folder: string };

/** The extra repositories, in the backend's order (the session's own folder
 *  isn't one of them: it is always drawn, first). */
export const extraBlocks = (list: RepoBlock[] | null | undefined): ExtraBlock[] =>
  (list ?? []).filter((b): b is ExtraBlock => typeof b.folder === "string" && b.folder.length > 0);

/** What a line goes by: its repository, whichever of its folders was added. */
export const blockKey = (b: Pick<RepoBlock, "folder" | "root">): string => b.root ?? b.folder ?? "";

/** The names over the blocks: each repository's folder name, with parent
 *  folders added only where two would read the same. `own` = the session's
 *  repository top (else its folder). Keyed like `blockKey`, the own one by "". */
export function repoNames(own: string, extras: Pick<RepoBlock, "folder" | "root">[]): Map<string, string> {
  const paths = [own, ...extras.map(blockKey)];
  const labels = folderLabels(paths);
  const out = new Map<string, string>([["", labels.get(own) ?? own]]);
  for (const b of extras) out.set(blockKey(b), labels.get(blockKey(b)) ?? blockKey(b));
  return out;
}

/** An extra repository's file, by its absolute path: a repository-relative
 *  `@path` would be looked up in the session's OWN folder (main.rs
 *  mentioned_files) and could name a different file there. */
export function repoFile(root: string, path: string): string {
  return `${root.replace(/[\\/]+$/, "")}/${path.replace(/^[\\/]+/, "")}`;
}

/** A prompt about an extra repository (failing checks, review comments): its
 *  first line says which one, since the agent starts in the session's folder. */
export function inRepository(prompt: string, folder: string | null | undefined, tr: Tr = tt): string {
  return folder ? `${tr("mr.prompt.repo", { path: folder })}\n\n${prompt}` : prompt;
}
