// The folders the person asked for in the session list (settings.projects'
// `listed`): the first-run tour offers the ones Claude Code and Codex worked
// in, a project's menu turns it on and off. Such a folder shows with no
// session yet, and the chats started in it in the terminal are listed under
// its sessions (terminal_projects, import_sessions.rs). Pure: Onboarding.tsx
// and Sidebar.tsx draw.
import type { Profile, ProjectMeta, TerminalProject, TerminalSession } from "../api";
import { dirKey, folderAccount, hasMeta, projectKey } from "./folder-account";
import { importTarget } from "./import-sessions";
import { dateGroup } from "./sidebar-list";

type Projects = Record<string, ProjectMeta> | null | undefined;

/** the folders in the list on the person's word, whatever sessions they have */
export const listedDirs = (projects: Projects): string[] => Object.keys(projects ?? {}).filter((d) => projects?.[d]?.listed != null);

/** `projects` with these folders in the list (`at` = when each was last
 *  worked in, ms), or taken off it (null); the rest of an entry stays */
export function withListed(projects: Projects, dirs: readonly { dir: string; at: number | null }[]): Record<string, ProjectMeta> {
  const next = { ...(projects ?? {}) };
  for (const { dir, at } of dirs) {
    // the entry the folder already has, however its path was written
    const key = Object.keys(next).find((k) => dirKey(k) === dirKey(dir)) ?? dir;
    const { listed: _was, ...rest } = next[key] ?? {};
    const meta: ProjectMeta = at === null ? rest : { ...rest, listed: at };
    if (hasMeta(meta)) next[key] = meta;
    else delete next[key];
  }
  return next;
}

/** when a found folder was last worked in, ms */
export const lastChat = (p: TerminalProject): number => (p.chats[0]?.updated_at ?? 0) * 1000;

/** The tour ticks the folders with at least this many chats in the last 30
 *  days (one chat somewhere is often a question, not a project), the few last
 *  worked in: the list starts with what is being worked on, not with all of it. */
export const PRESELECT_CHATS = 3;
export const PRESELECT_MAX = 5;
export const preselected = (found: readonly TerminalProject[]): string[] =>
  found
    .filter((p) => p.chats.length >= PRESELECT_CHATS)
    .sort((a, b) => lastChat(b) - lastChat(a))
    .slice(0, PRESELECT_MAX)
    .map((p) => p.dir);

/** `items` under the folder each belongs to, one group per folder however its
 *  path was written (Windows writes one as c:\x and C:\X). A group goes by the
 *  spelling the person's settings have for it, else by the first one met;
 *  `listed` folders are there with nothing in them too. */
export function byFolder<T>(items: readonly T[], dirOf: (x: T) => string, listed: readonly string[], projects: Projects): [string, T[]][] {
  const groups = new Map<string, [string, T[]]>();
  const at = (dir: string) => {
    const key = dirKey(dir);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = [projectKey(projects, dir) ?? dir, []]));
    return g[1];
  };
  listed.forEach(at);
  for (const x of items) at(dirOf(x)).push(x);
  return [...groups.values()];
}

/** how many projects without a session show before a line holds the rest */
export const QUIET_PROJECTS = 5;

/** The projects behind that line: of the ones with no session, all but the few
 *  last worked in. One alone never goes there: it would take the same room. */
export function quietProjects(groups: readonly (readonly [string, readonly unknown[]])[], projects: Projects): ReadonlySet<string> {
  const quiet = groups.filter(([, list]) => !list.length).map(([dir]) => dir);
  const rest = quiet.sort((a, b) => (projects?.[b]?.listed ?? 0) - (projects?.[a]?.listed ?? 0)).slice(QUIET_PROJECTS);
  return new Set(rest.length > 1 ? rest : []);
}

export const chatKey = (c: Pick<TerminalSession, "provider" | "id">): string => `${c.provider}:${c.id}`;

/** The rows a project shows of its terminal chats: the `shown` ones (held
 *  still under the pointer), without those that are sessions by now. One is as
 *  soon as it is brought in (`taken`), and once the newest read (`live`) no
 *  longer has it. */
export function chatRows(shown: readonly TerminalProject[], live: readonly TerminalProject[], taken: ReadonlySet<string>, dir: string): TerminalSession[] {
  const free = new Set(chatsOf(live, dir).map(chatKey));
  return chatsOf(shown, dir).filter((c) => free.has(chatKey(c)) && !taken.has(chatKey(c)));
}

/** What was brought in and a new read still lists (it began before that): the
 *  others are off the list by themselves, and may come back later. */
export function stillTaken(taken: ReadonlySet<string>, live: readonly TerminalProject[]): ReadonlySet<string> {
  if (!taken.size) return taken;
  const has = new Set(live.flatMap((p) => p.chats.map(chatKey)));
  return new Set([...taken].filter((k) => has.has(k)));
}

/** The account a terminal chat of project `dir` goes on with. */
export const chatAccount = (c: Pick<TerminalSession, "provider">, dir: string, projects: Projects, profiles: Profile[]): Profile | null =>
  importTarget(c, profiles, "auto", folderAccount(projects, dir, profiles));

/** the terminal chats of the folder the list calls `dir` */
export const chatsOf = (found: readonly TerminalProject[], dir: string): TerminalSession[] => found.find((p) => dirKey(p.dir) === dirKey(dir))?.chats ?? [];

/** how many terminal chats a project shows before the line that holds the rest */
export const TERMINAL_ROWS = 3;

/** A project's terminal chats (newest first): the newest few of the last week
 *  are rows, the rest wait behind one line. The newest is always a row, and
 *  one chat alone never goes behind a line: it would take the same room. */
export function terminalRows(chats: readonly TerminalSession[], now: number): { shown: TerminalSession[]; more: TerminalSession[] } {
  const fresh = chats.filter((c) => dateGroup(c.updated_at * 1000, now) !== "older").length;
  const n = Math.max(1, Math.min(TERMINAL_ROWS, fresh));
  return chats.length - n < 2 ? { shown: [...chats], more: [] } : { shown: chats.slice(0, n), more: chats.slice(n) };
}

/** "today", "yesterday", "5 days ago", by the viewer's calendar */
export function dayAgo(at: number, now: number, lang: string): string {
  const day = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-Math.max(0, Math.round((day(now) - day(at)) / 86_400_000)), "day");
}
