// What can be done next with what a turn changed (components/TurnResult.tsx):
// a commit while one of its files isn't committed yet, a pull request where the
// repository has a host that takes one. The buttons only write a sentence into
// the message box. Pure, over one `git_status` read.
import type { GitInfo, TurnMeta } from "../api";

export interface TurnNext {
  commit: boolean;
  /** what the host calls it: a pull request or (GitLab) a merge request */
  pr: "pr" | "mr" | null;
}
export const NOTHING_NEXT: TurnNext = { commit: false, pr: null };

const slash = (p: string) => p.replace(/\\/g, "/");

/** git names a file from the repository's root, a turn from the session's
 *  folder (which may be a subfolder, or reached through a link): the end of
 *  the path says whether it is the same. An untracked folder is one entry
 *  ending in "/". */
function same(git: string, turn: string): boolean {
  const [g, f] = [slash(git), slash(turn)];
  if (g.endsWith("/")) return `/${f}`.includes(`/${g}`) || f.startsWith(g);
  return g === f || g.endsWith(`/${f}`);
}

export function turnNext(g: GitInfo | null, meta: Pick<TurnMeta, "files" | "reverted">): TurnNext {
  if (!g?.repo || meta.reverted || !meta.files?.length) return NOTHING_NEXT;
  // past the listed files it isn't known which: something is uncommitted
  const commit = g.files_total > g.files.length || meta.files.some((f) => g.files.some((x) => same(x.path, f.path)));
  const pr = g.host === "gitlab" ? "mr" : g.host === "github" || g.host === "bitbucket" ? "pr" : null;
  return { commit, pr };
}
