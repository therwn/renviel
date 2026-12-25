// The New session dialog's helpers: the folders
// it offers under its folder field, and the one-line reason its Start button
// is off. Pure: Sidebar.tsx draws.
import type { ProjectMeta, Session } from "../api";
import { dirKey } from "./folder-account";
import { isScratch } from "./scratch";
import { lastActivity, type Activity } from "./session-row";

/** how many recent folders the dialog offers */
export const RECENT_FOLDERS = 5;

const NONE_GONE: ReadonlySet<string> = new Set();

/** The folders the person's sessions worked in, most recently active first,
 *  each once (`dirKey`: separators, trailing slash, Windows case). A session on
 *  its own branch counts for the folder it started in (its worktree lives
 *  under ~/.renviel/worktrees), and "no project" folders are left out: each is
 *  a session's own. So are the ones in `gone` (`dirKey`s of folders that were
 *  deleted or moved): a session can't start there. `listed` = the folders the
 *  person put in the session list (settings.projects), sessions or not. */
export function recentFolders(
  sessions: readonly (Pick<Session, "workdir" | "worktree" | "updated_at"> & Activity)[],
  limit = RECENT_FOLDERS,
  gone: ReadonlySet<string> = NONE_GONE,
  projects?: Record<string, ProjectMeta> | null
): string[] {
  const best = new Map<string, { dir: string; at: number }>();
  const add = (dir: string | undefined, at: number) => {
    if (!dir || isScratch(dir)) return;
    const key = dirKey(dir);
    if (gone.has(key)) return;
    const had = best.get(key);
    if (!had || at > had.at) best.set(key, { dir, at });
  };
  for (const s of sessions) add((s.worktree ? (s.worktree.origin ?? s.worktree.repo) : s.workdir)?.trim(), lastActivity(s));
  for (const [dir, m] of Object.entries(projects ?? {})) if (m.listed != null) add(dir, m.listed);
  return [...best.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
    .map((x) => x.dir);
}

/** What keeps Start off, for the line under it: a missing folder, a missing
 *  account, both, or nothing (the branch options say their own reason). */
export function startMissing(workdir: string, accountId: string): "folder" | "account" | "both" | null {
  const noDir = !workdir.trim();
  const noAccount = !accountId;
  return noDir && noAccount ? "both" : noDir ? "folder" : noAccount ? "account" : null;
}

/** What became of the dialog's first message once the session existed. */
export type FirstSend = "sent" | "draft";

/** Sends the New session dialog's first message into the session it made.
 *  When send_message refuses (API-key billing off, an endpoint's key or the
 *  CLI missing, the CLI being updated: `send` has said why in its own toast)
 *  the text (and its files) becomes that session's draft, so nothing the person typed is lost
 *  (the dialog has closed by then). Nothing is sent a second time. */
export async function sendFirst(
  sid: string,
  text: string,
  send: (sid: string, text: string, files: string[]) => Promise<boolean | undefined> | undefined,
  keep: (sid: string, text: string, files: string[]) => void,
  files: string[] = []
): Promise<FirstSend> {
  let ok = false;
  try {
    ok = !!(await send(sid, text, files));
  } catch {
    ok = false;
  }
  if (!ok) keep(sid, text, files);
  return ok ? "sent" : "draft";
}
