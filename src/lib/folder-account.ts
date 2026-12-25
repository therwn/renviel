// A default account per folder: Settings.projects[<folder>].profile_id (the
// same per-folder entry that holds a space's name / emoji / colour). The New
// session dialog, the Welcome card and a space's "+" start on that account
// when the person has set one. Pure, no DOM: the rules for what counts.
//
// Never forced: it is only a preselection, and an account that is gone or
// signed out is skipped without a word (the usual choice applies instead).
import type { ProjectMeta } from "../api";

type Projects = Record<string, ProjectMeta> | null | undefined;

/** a folder path as the sidebar's spaces compare it: `\` and `/` alike, no
 *  trailing separator, and case ignored for Windows paths (a drive letter or
 *  a share) — a typed `C:\Work\app\` is the space `c:/work/app` */
export function dirKey(path: string): string {
  let s = path.trim().replace(/\\/g, "/").replace(/(.)\/{2,}/g, "$1/");
  if (s.length > 1) s = s.replace(/\/+$/, "") || "/";
  if (/^[A-Za-z]:$/.test(s)) s += "/";
  return /^([A-Za-z]:\/|\/\/)/.test(s) ? s.toLowerCase() : s;
}

export const sameDir = (a: string, b: string) => dirKey(a) === dirKey(b);

/** the `projects` key that stands for `dir`: the exact one, else the same
 *  folder written another way (a typed path has a trailing slash…) */
export function projectKey(projects: Projects, dir: string | null | undefined): string | null {
  if (!projects || !dir?.trim()) return null;
  if (projects[dir] !== undefined) return dir;
  const want = dirKey(dir);
  return Object.keys(projects).find((k) => dirKey(k) === want) ?? null;
}

/** the account new sessions in `dir` start on, or null: none set, or the one
 *  set is removed / not signed in (no `account_hint`) any more */
export function folderAccount<P extends { id: string; account_hint?: string | null }>(
  projects: Projects,
  dir: string | null | undefined,
  profiles: readonly P[]
): P | null {
  const key = projectKey(projects, dir);
  const id = key === null ? null : projects?.[key]?.profile_id;
  if (!id) return null;
  return profiles.find((p) => p.id === id && !!p.account_hint) ?? null;
}

/** an entry that says nothing is dropped, like the Properties dialog does */
export const hasMeta = (m: ProjectMeta) => !!(m.name || m.emoji || m.color || m.profile_id || m.listed != null);

/** `projects` with `dir`'s default account set (an id) or cleared (null),
 *  keyed by exactly `dir` — the sidebar's own key for that space */
export function withFolderAccount(
  projects: Projects,
  dir: string,
  profileId: string | null
): Record<string, ProjectMeta> {
  const next = { ...(projects ?? {}) };
  const { profile_id: _old, ...rest } = next[dir] ?? {};
  const meta: ProjectMeta = profileId ? { ...rest, profile_id: profileId } : rest;
  if (hasMeta(meta)) next[dir] = meta;
  else delete next[dir];
  return next;
}

/** `projects` after the Properties dialog saved `meta` (name / emoji / colour)
 *  for `dir`: the default account has its own dialog and the menu puts the
 *  folder in the list, so both stay */
export function withProjectMeta(projects: Projects, dir: string, meta: ProjectMeta): Record<string, ProjectMeta> {
  const next = { ...(projects ?? {}) };
  const { profile_id, listed } = next[dir] ?? {};
  const merged: ProjectMeta = { ...meta, ...(profile_id ? { profile_id } : {}), ...(listed != null ? { listed } : {}) };
  if (hasMeta(merged)) next[dir] = merged;
  else delete next[dir];
  return next;
}

/** The Welcome card's account before the person picks one: the folder's
 *  own, else the account of the most recently active
 *  session, else the only signed-in account; "" when none fits. Only signed-in
 *  accounts (an `account_hint`) count. */
export function welcomeAccount<P extends { id: string; account_hint?: string | null }>(
  folderId: string | null | undefined,
  recentId: string | null | undefined,
  profiles: readonly P[]
): string {
  const signedIn = profiles.filter((p) => p.account_hint);
  const ok = (id: string | null | undefined) => (id && signedIn.some((p) => p.id === id) ? id : null);
  return ok(folderId) ?? ok(recentId) ?? (signedIn.length === 1 ? signedIn[0].id : "");
}

/** The signed-out accounts Welcome offers to sign in again when no account is
 *  signed in: those with chats (an account made and never used says nothing),
 *  the most recently used first, three at most. A custom endpoint has no
 *  sign-in of its own. */
export function welcomeSignedOut<P extends { id: string; account_hint?: string | null; endpoint?: unknown }>(
  profiles: readonly P[],
  sessions: readonly { profile_id: string }[],
  recentId: string | null | undefined
): P[] {
  const used = new Set(sessions.map((s) => s.profile_id));
  const out = profiles.filter((p) => !p.account_hint && !p.endpoint && used.has(p.id));
  return out.sort((a, b) => Number(b.id === recentId) - Number(a.id === recentId)).slice(0, 3);
}
