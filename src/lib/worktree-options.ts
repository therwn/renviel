import type { Session } from "../api";
import { tt, type I18nKey } from "../i18n";
import { fmtSize } from "./import-sessions";

// Branch folders beyond one click from HEAD (src-tauri/src/worktrees.rs): the
// New session dialog's base and branch name, what `.worktreeinclude` copied
// into a new folder, and Settings → Data's list of Renviel's branch folders.
// Pure rules, tested; components/WorktreeOptions.tsx and WorktreesSettings.tsx
// draw them.

/** worktrees.rs BranchRef: a branch a branch folder can be cut from */
export interface BranchRef {
  /** the full ref (`refs/heads/x`, `refs/remotes/origin/x`): passed back as the base */
  name: string;
  /** `x`, `origin/x` */
  label: string;
  remote: boolean;
  /** its newest commit (unix seconds) */
  when: number;
}

/** worktrees.rs BranchChoices: the base picker's list for a folder */
export interface BranchChoices {
  repo: boolean;
  has_commit: boolean;
  /** the checked-out branch (null = a detached HEAD) */
  head: string | null;
  head_commit: string | null;
  /** newest first */
  refs: BranchRef[];
  more: boolean;
  /** stems a branch (`renviel/<stem>`) or a branch folder already has, lowercase */
  taken: string[];
  /** the repository's top holds a `.worktreeinclude` */
  include_file: boolean;
}

/** What a person's own click asks of a new branch folder (worktrees.rs
 *  WorktreeOptions). Unattended callers (automations, the issue queue) pass
 *  none: cut from HEAD, a free name from the stem, nothing copied. */
export interface WorktreeOptions {
  /** a full ref from `BranchChoices.refs`; null = the current HEAD */
  base?: string | null;
  /** the person's own branch name, `renviel/<slug>`: refused when taken */
  branch?: string | null;
  /** copy what `.worktreeinclude` names */
  include?: boolean;
  /** the full commit id `base` must name: the folder starts from exactly that
   *  commit (a pull request's head as GitHub named it) */
  pin?: string | null;
}

/** a person's click with nothing else picked: copy what `.worktreeinclude` names */
export const PERSON: WorktreeOptions = { include: true };

export type SkipReason = "large" | "link" | "exists" | "limit" | "pattern" | "error";

/** worktrees.rs Included: what `.worktreeinclude` brought into a new branch folder */
export interface IncludeReport {
  copied: string[];
  skipped: { path: string; reason: SkipReason }[];
  /** skips past the ones listed */
  more: number;
}

/** create_worktree_session / set_session_worktree: the session, and once what
 *  `.worktreeinclude` copied into its new folder */
export type Branched = Session & { included?: IncludeReport | null };

/** worktrees.rs WorktreeRow: one of Renviel's branch folders */
export interface WorktreeRow {
  path: string;
  /** the person's repository; null = git can't read the folder any more */
  repo: string | null;
  /** null = a detached HEAD (or unreadable) */
  branch: string | null;
  state: "clean" | "changes" | "unknown";
  sessions: { id: string; title: string }[];
}

/** worktrees.rs DiskSize: `capped` = counting stopped at a limit (at least this much) */
export interface DiskSize {
  bytes: number;
  capped: boolean;
}

export interface RemovedWorktrees {
  removed: string[];
  failed: number;
}

/** the session alone, without the one-time report riding on it */
export function sessionOf(b: Branched): Session {
  const { included: _included, ...session } = b;
  return session;
}

const TR_ASCII: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" };

/** gitops.rs `slug_part`: lowercase ASCII letters, digits and single dashes,
 *  at most 40 characters; empty when nothing usable is left */
export function branchSlug(s: string): string {
  let out = "";
  for (const ch of s.toLowerCase()) {
    const c = TR_ASCII[ch] ?? ch;
    if (/^[a-z0-9]$/.test(c)) out += c;
    else if (out && !out.endsWith("-")) out += "-";
    if (out.length >= 40) break;
  }
  return out.replace(/^-+|-+$/g, "");
}

/** worktrees.rs `own_stem`: a `renviel/` typed in front is dropped, the rest slugged */
export function ownStem(typed: string): string {
  const n = typed.trim();
  return branchSlug(n.slice(0, 8).toLowerCase() === "renviel/" ? n.slice(8) : n);
}

/** The branch name field: empty = the default stem; else the branch it
 *  becomes, or why it can't be one (no letter or digit / already there). */
export type NameState =
  | { kind: "default" }
  | { kind: "ok"; branch: string }
  | { kind: "bad" }
  | { kind: "taken"; branch: string };

export function nameState(typed: string, taken: readonly string[]): NameState {
  if (!typed.trim()) return { kind: "default" };
  const stem = ownStem(typed);
  if (!stem) return { kind: "bad" };
  const branch = `renviel/${stem}`;
  return taken.includes(stem) ? { kind: "taken", branch } : { kind: "ok", branch };
}

/** worktrees.rs `short_ref`: `refs/heads/x` → `x`, `refs/remotes/origin/x` → `origin/x` */
export function shortRef(full: string): string {
  return full.replace(/^refs\/heads\//, "").replace(/^refs\/remotes\//, "");
}

/** The picker's two groups: local branches (the checked-out one is the
 *  default row already) and origin's. */
export function baseGroups(c: BranchChoices | null): { local: BranchRef[]; remote: BranchRef[] } {
  const refs = c?.refs ?? [];
  const current = c?.head ? `refs/heads/${c.head}` : null;
  return {
    local: refs.filter((r) => !r.remote && r.name !== current),
    remote: refs.filter((r) => r.remote),
  };
}

/** Nothing can start: the folder isn't a repository or has no commit yet, or
 *  the typed name can't be a branch. Unknown (no answer yet) doesn't block. */
export function choiceBlocked(c: BranchChoices | null, typed: string): boolean {
  if (c && (!c.repo || !c.has_commit)) return true;
  const n = nameState(typed, c?.taken ?? []);
  return n.kind === "bad" || n.kind === "taken";
}

/** what the dialog sends: the base (null = HEAD), the typed name (null = the stem) */
export function personOptions(base: string | null, typed: string): WorktreeOptions {
  const branch = typed.trim();
  return { base: base || null, branch: branch || null, include: true };
}

const SKIP_KEY: Record<SkipReason, I18nKey> = {
  large: "wto.skip.large",
  link: "wto.skip.link",
  exists: "wto.skip.exists",
  limit: "wto.skip.limit",
  pattern: "wto.skip.pattern",
  error: "wto.skip.error",
};

/** The one-time toast for a `.worktreeinclude` report (null = no such file). */
export function includedToast(r: IncludeReport | null | undefined): { tone: "success" | "info"; title: string; detail?: string } | null {
  if (!r) return null;
  const notCopied = r.skipped.length + r.more;
  const n = r.copied.length;
  const files = r.copied.slice(0, 4).join(", ") + (n > 4 ? ", …" : "");
  const why = r.skipped
    .slice(0, 3)
    .map((s) => `${s.path} (${tt(SKIP_KEY[s.reason] ?? "wto.skip.error")})`)
    .join(", ");
  const detail = [n ? files : "", notCopied ? tt("wto.include.notCopied", { list: why || "…" }) : ""].filter(Boolean).join("\n");
  if (!n && !notCopied) return { tone: "info", title: tt("wto.include.none") };
  const title = !n
    ? tt("wto.include.noneCopied", { n: notCopied })
    : notCopied
      ? tt("wto.include.copiedSome", { n, total: n + notCopied })
      : tt(n === 1 ? "wto.include.copiedOne" : "wto.include.copied", { n });
  return { tone: n ? "success" : "info", title, detail: detail || undefined };
}

/** A refusal of the backend's in the UI's words; other errors as printed. */
export function worktreeErrorText(e: unknown): string {
  const s = String(e);
  const exists = s.match(/worktree:exists:(\S+)/);
  if (exists) return tt("wto.err.exists", { branch: exists[1] });
  if (s.includes("worktree:bad-name")) return tt("wto.err.badName");
  if (s.includes("worktree:bad-base")) return tt("wto.err.badBase");
  if (s.includes("worktree:base-moved")) return tt("wto.err.baseMoved");
  if (s.includes("worktree:dirty")) return tt("wto.err.dirty");
  if (s.includes("worktree:in-use")) return tt("wto.err.inUse");
  if (s.includes("worktree:unknown")) return tt("wto.err.unknown");
  // the backend's own words for a folder that was deleted or moved
  if (s.includes("workdir does not exist")) return tt("wto.err.folderGone");
  return s;
}

/** "340 MB", or "> 10.0 GB" when counting stopped at a limit */
export function sizeText(s: DiskSize): string {
  return s.capped ? `> ${fmtSize(s.bytes)}` : fmtSize(s.bytes);
}

/** only a clean folder no session uses can go */
export function removable(r: WorktreeRow): boolean {
  return r.state === "clean" && r.sessions.length === 0;
}

export function unusedClean(rows: readonly WorktreeRow[]): WorktreeRow[] {
  return rows.filter(removable);
}
