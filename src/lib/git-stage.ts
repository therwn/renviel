import { useSyncExternalStore } from "react";
import type { GitFile, HunkAction } from "../api";
import type { I18nKey, useT } from "../i18n";

// Source Control's staging rules shared by its groups (StageGroups.tsx) and
// the counter that tells the Changes panel's git scopes (ReviewScope.tsx) to
// read themselves again after a write there.

/** A Changes entry for a file only marked to be added (`git add -N`): the
 *  work tree side of git status is "A" for nothing else, or "R" (with the old
 *  path in `from`) when a tracked file was moved there, since status pairs a
 *  work-tree rename only with a marked path. Git keeps no copy of it, so it
 *  is discarded as a new file and has no Revert hunk (git_stage.rs
 *  `intent_to_add`). Only for Changes entries: a staged "R" is a rename the
 *  index holds. */
export function isIntentToAdd(f: GitFile): boolean {
  return f.status === "A" || f.status === "R";
}

/** The Changes entry a file belongs to. Git's status names a new folder once
 *  (`new/`), however many files it holds: a file in it is a new file too. */
export function listedAs(list: GitFile[], path: string): GitFile | undefined {
  const own = list.find((e) => e.path === path);
  if (own) return own;
  const folder = list.some((e) => e.status === "?" && e.path.endsWith("/") && path.startsWith(e.path));
  return folder ? { path, status: "?" } : undefined;
}

/** The hunk buttons a listed file's diff offers. */
export function hunkActionsFor(f: GitFile, staged: boolean): HunkAction[] {
  if (staged) return ["unstage"];
  return isIntentToAdd(f) ? ["stage"] : ["stage", "revert"];
}

/** A path's last name and its folder. Git names a folder with a slash at its
 *  end (`new/`): that one is not a separator. */
export function pathParts(path: string): { name: string; dir: string } {
  const p = path.endsWith("/") ? path.slice(0, -1) : path;
  const at = p.lastIndexOf("/");
  return { name: p.slice(at + 1) + (p === path ? "" : "/"), dir: at < 0 ? "" : p.slice(0, at) };
}

type Tr = ReturnType<typeof useT>;
const WORDS: Record<string, I18nKey> = { conflict: "gs.hasConflict", "own-repo": "gs.ownRepo", linked: "gs.linked", "in-use": "gs.inUse" };

/** What the backend refused with a code of its own (git_stage.rs, gitops.rs),
 *  in words; null = git's own error. */
export function gitRefusal(e: unknown, t: Tr): string | null {
  const m = /git:(in-the-way|conflict|own-repo|linked|in-use|branch-moved|staged-now):([\s\S]*)$/.exec(String(e));
  if (!m) return null;
  const [, code, what] = m;
  if (code === "branch-moved") return what ? t("gs.branchMoved", { branch: what }) : t("gs.branchLeft");
  if (code === "staged-now") return t("gs.stagedNow");
  return t(WORDS[code] ?? "gs.inTheWay", { file: what });
}

/* -------- writes to a session's repositories (stage, discard, commit…) -------- */

const writes = new Map<string, number>();
const listeners = new Set<() => void>();

/** Called after Source Control changed the index or the work tree. */
export function bumpGitWrites(sessionId: string): void {
  writes.set(sessionId, (writes.get(sessionId) ?? 0) + 1);
  for (const l of listeners) l();
}

export function gitWrites(sessionId: string): number {
  return writes.get(sessionId) ?? 0;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Moves whenever Source Control wrote to this session's repositories. */
export function useGitWrites(sessionId: string): number {
  return useSyncExternalStore(
    subscribe,
    () => gitWrites(sessionId),
    () => 0,
  );
}
