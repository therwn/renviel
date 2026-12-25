// What a repository waits for next, for the foot of the Changes panel
// (SourceControl.tsx): one button says it, the rest sits behind its arrow.
// Tested.

import type { GitInfo, PrDetail } from "../api";

export type GitStep = "commit" | "push" | "pr";

type Pr = Pick<PrDetail, "state" | "head_oid">;

/** Commits the remote doesn't have. A contributor's pull request checked out
 *  here holds none of the person's: its commits are the request's own, though
 *  no remote of this repository has them. */
export function toPush(i: Pick<GitInfo, "branch" | "ahead" | "unpushed" | "head">, pr?: Pr | null): number {
  if (i.unpushed != null && pr?.state === "OPEN" && i.head && pr.head_oid.startsWith(i.head)) return 0;
  return i.branch ? (i.unpushed ?? i.ahead) : 0;
}

/** Everything here is pushed, and the pull request as it was read still ends
 *  at another commit: its checks and reviews are about that one. */
export function prBehind(i: Pick<GitInfo, "branch" | "ahead" | "behind" | "unpushed" | "head" | "review">, pr: Pick<Pr, "head_oid">): boolean {
  return !!i.head && !i.review && !i.behind && toPush(i) === 0 && !pr.head_oid.startsWith(i.head);
}

/** A pull request could be opened from here, whether or not one is there. */
export function canPr(i: GitInfo): boolean {
  // gh alone is no remote: it may know one whose address we can't read
  const remote = !!i.web || (i.gh && (!!i.upstream || i.unpushed != null));
  return !!i.branch && !!i.base && i.branch !== i.base && remote && i.over_base !== 0;
}

/** `main` = the button; `others` = possible now too. `pr` = the branch's pull
 *  request, null = none, undefined = not known yet (nothing is offered that
 *  the answer could take back). */
export function gitSteps(i: GitInfo, pr: Pr | null | undefined): { main: GitStep | null; others: GitStep[] } {
  const dirty = i.files_total > 0;
  const steps: GitStep[] = [];
  if (dirty) steps.push("commit");
  // the branch is gone from the remote: usually its pull request was merged
  // and it was deleted there, so a push would only bring it back
  const gone = !!i.upstream && i.unpushed != null && pr !== null && pr?.state !== "OPEN";
  // a branch that tracks somebody's review: whose commits they are is known
  // only with its pull request
  const unsure = !!i.review && pr === undefined;
  if (toPush(i, pr) > 0 && !gone && !unsure) steps.push("push");
  // it pushes the branch itself; uncommitted work would be left out of it
  if (!dirty && pr !== undefined && pr?.state !== "OPEN" && canPr(i)) steps.push("pr");
  // the branch's work was merged or its request closed: another one is
  // possible, not what comes next
  if (steps[0] === "pr" && pr) return { main: null, others: steps };
  // work on top of a contributor's pull request goes to origin, not to that
  // request: possible, not what comes next
  if (steps[0] === "push" && i.review && pr?.state === "OPEN") return { main: null, others: steps };
  return { main: steps[0] ?? null, others: steps.slice(1) };
}
