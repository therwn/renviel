// Which changes the Changes panel lists (components/ReviewScope.tsx): the
// session's (every file the agent changed, from the shadow checkpoints, as
// before), its last turn's, or one of the person's own repository's views
// (git_scope.rs): unstaged, staged, a commit, the branch against its base.
// The choice is remembered per session and viewer; the panel and the "All
// diffs" page (components/AllDiffs.tsx) share it. Tested.

import { useSyncExternalStore } from "react";
import type { GitScope, Session } from "../api";
import { nativePath } from "./platform";
import { sessionTurns, type HistoryTurn } from "./session-history";

export type ReviewScope = "session" | "turn" | GitScope;

export const SCOPES: readonly ReviewScope[] = ["session", "turn", "unstaged", "staged", "commit", "branch"];

export interface ScopeChoice {
  scope: ReviewScope;
  /** the commit scope's commit (a full object id); null = the newest */
  rev: string | null;
}

export const DEFAULT_CHOICE: ScopeChoice = { scope: "session", rev: null };

/** git_scope.rs `plain_rev`: a full object id or HEAD / HEAD~n */
export function plainRev(r: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64}|HEAD|HEAD~\d{1,4})$/.test(r);
}

export function isGitScope(s: ReviewScope): s is GitScope {
  return s === "unstaged" || s === "staged" || s === "commit" || s === "branch";
}

/** A stored choice read back; anything unknown is the default. */
export function readChoice(raw: unknown): ScopeChoice {
  if (!raw || typeof raw !== "object") return DEFAULT_CHOICE;
  const { scope, rev } = raw as { scope?: unknown; rev?: unknown };
  if (typeof scope !== "string" || !SCOPES.includes(scope as ReviewScope)) return DEFAULT_CHOICE;
  return { scope: scope as ReviewScope, rev: scope === "commit" && typeof rev === "string" && plainRev(rev) ? rev : null };
}

const KEY = "renviel-review-scope";
/** the newest this many sessions keep a choice */
const KEEP = 100;

type Stored = Record<string, ScopeChoice & { at: number }>;

function readAll(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? (v as Stored) : {};
  } catch {
    return {};
  }
}

export function loadChoice(sessionId: string): ScopeChoice {
  return readChoice(readAll()[sessionId]);
}

/** Keeps the choice; the default removes the session's entry. */
export function saveChoice(sessionId: string, c: ScopeChoice, now = Date.now()): void {
  const all = readAll();
  if (c.scope === "session") delete all[sessionId];
  else all[sessionId] = { ...readChoice(c), at: now };
  const kept = Object.entries(all)
    .sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
    .slice(0, KEEP);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* storage refused: the choice lasts while the panel is open */
  }
}

const chosen = new Map<string, ScopeChoice>();
const subs = new Set<() => void>();

/** The choice both views show now. */
export function scopeChoice(sessionId: string): ScopeChoice {
  let c = chosen.get(sessionId);
  if (!c) chosen.set(sessionId, (c = loadChoice(sessionId)));
  return c;
}

export function setScopeChoice(sessionId: string, c: ScopeChoice): void {
  chosen.set(sessionId, c);
  saveChoice(sessionId, c);
  subs.forEach((f) => f());
}

export function useScopeChoice(sessionId: string): ScopeChoice {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => scopeChoice(sessionId),
    () => DEFAULT_CHOICE,
  );
}

/** The session's latest turn that has a summary (its files and diffs come
 *  from that turn's checkpoints); null before any. */
export function lastTurn(session: Session): HistoryTurn | null {
  const turns = sessionTurns(session);
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].meta != null && turns[i].turn) return turns[i];
  return null;
}

/** The path a review comment names for a file of a git scope: the
 *  repository-relative path when the session's folder is the repository's
 *  top, else the absolute one (comments name files from the session's
 *  folder, which then isn't the top). */
export function scopeReviewPath(root: string, workdir: string, path: string): string | undefined {
  const trim = (p: string) => nativePath(p).replace(/[\\/]+$/, "");
  return trim(root) === trim(workdir) ? undefined : nativePath(`${trim(root)}/${path}`);
}
