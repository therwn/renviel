import { confirmNo, confirmYes, type ConfirmYes } from "./lib/confirm-words";
import type { Workflow } from "./lib/workflows";
import type { IncludeReport } from "./lib/worktree-options";
import type { Automation, AutomationMode, AutomationRun } from "./lib/automations";
import type { IslandFeed, IslandView } from "./lib/island";
import type { Appearance } from "./lib/appearance";
import type { Branched, BranchChoices, DiskSize, RemovedWorktrees, WorktreeOptions, WorktreeRow } from "./lib/worktree-options";
import type { PickedElement } from "./lib/pick";
import type { ScratchLeftover, ScratchTrashed } from "./lib/scratch";
import type { SideNoteWhy } from "./lib/side-chat";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { providerName, SIGN_IN_UNAVAILABLE } from "./providers";
import type { ImageMaker } from "./lib/image-gen";
import { tt } from "./i18n";
import { customCliErrorKey } from "./lib/custom-cli";
import { ask, open, save } from "@tauri-apps/plugin-dialog";

export type Provider =
  | "codex"
  | "claude"
  | "opencode"
  | "copilot"
  | "grok"
  | "pi"
  | "antigravity";

export interface Quota {
  window_minutes: number;
  used_percent: number;
  resets_at?: string | null;
}

export interface SearchHit {
  session_id: string;
  title: string;
  role: string;
  snippet: string;
}

export interface Profile {
  id: string;
  provider: Provider;
  label: string;
  home_dir?: string | null;
  account_hint?: string | null;
  /** "oauth" = subscription login, "apikey" = pay-per-token billing */
  auth_kind?: "oauth" | "apikey" | null;
  quota?: Quota[] | null;
  plan_type?: string | null;
  credits_balance?: string | null;
  /** when the CLI's sign-in ends, epoch seconds (Claude reports it; lib/login-expiry.ts) */
  login_expires_at?: number | null;
  /** "Use my CLI setup" is on (setup_sync.rs) */
  sync_setup?: boolean;
  /** the account runs through a custom model endpoint (endpoint.rs); its
   *  token is in the OS keychain and never comes here */
  endpoint?: Endpoint | null;
  created_at: number;
}

/** A service OpenCode or Pi can sign in to. */
export interface SignInService {
  id: string;
  name: string;
  /** on a page of the service */
  web: boolean;
  /** with an API key */
  key: boolean;
  /** the key belongs to a flat-rate plan */
  plan: boolean;
  /** the key works only with "Allow API-key billing" on */
  switch: boolean;
  /** what the account holds of it already: signing in the other way replaces it */
  has?: "web" | "key" | null;
}

/** The page of a sign-in; with a `code` it isn't open yet (`opened` false). */
export interface SignInPage {
  url: string;
  code: string | null;
  opened: boolean;
}

/** A model endpoint an account runs through instead of its vendor's service. */
export interface Endpoint {
  preset: string;
  base_url: string;
  model?: string | null;
  fast_model?: string | null;
  /** the key is a flat-rate coding plan: personal interactive use only */
  plan?: boolean;
}

/** What the endpoint form sends. `token` empty/undefined keeps the stored one. */
export interface EndpointForm {
  preset: string;
  base_url: string;
  token?: string | null;
  model?: string | null;
  fast_model?: string | null;
}

/** a CLI conversation the person started in a terminal, outside Renviel
 *  (import_sessions.rs) */
export interface TerminalSession {
  provider: Provider;
  id: string;
  title: string;
  /** the folder it ran in */
  cwd: string;
  /** seconds since epoch (the transcript's last write) */
  updated_at: number;
  size: number;
  /** the Renviel session it already is ("" = a Renviel session runs that CLI thread) */
  imported_as?: string | null;
}

/** a folder the person worked in with Claude Code or Codex in the terminal in
 *  the last 30 days, and its chats that aren't sessions here yet, newest first */
export interface TerminalProject {
  dir: string;
  chats: TerminalSession[];
}

/** what "Use my CLI setup" would mirror / did (setup_sync.rs) */
export interface SetupSyncStatus {
  supported: boolean;
  enabled: boolean;
  /** the folder the copies come from, with ~ for the home */
  source: string;
  source_exists: boolean;
  items: { name: string; files: number }[];
  synced_files: number;
  /** ms since epoch of the last change */
  synced_at?: number | null;
  /** files the account already had of its own (left alone) */
  kept: string[];
  truncated: boolean;
  error?: string | null;
}

/** one file a turn changed (from the shadow checkpoint diff) */
export interface FileStat {
  path: string;
  /** A | M | D */
  status: string;
  added: number;
  removed: number;
}

/** one of the session's extra folders as a turn saw it: its own checkpoints
 *  (in that folder's shadow repo), file list and undo flag. With `skipped`
 *  the folder wasn't tracked that turn. */
export interface FolderTurn {
  /** the folder, absolute */
  workdir: string;
  pre?: string | null;
  post?: string | null;
  /** paths relative to `workdir`; the first rows only on big turns */
  files?: FileStat[];
  files_total?: number;
  reverted?: boolean;
  /** too-broad | too-large | failed | contains-workdir | too-many */
  skipped?: string | null;
}

/** what one turn did — footer under the reply; pre/post = checkpoints */
/** a subagent of a turn (subagent_thread.rs) */
export interface SubagentRef {
  id: string;
  name: string;
  description: string;
  ok?: boolean | null;
}

/** a subagent's own transcript, read-only */
export interface SubagentThread {
  provider: Provider;
  name: string;
  description: string;
  messages: ChatMsg[];
  dropped: number;
}

export interface TurnMeta {
  duration_ms: number;
  steps: number;
  tokens_in?: number;
  tokens_out?: number;
  model?: string | null;
  /** reasoning effort passed to the CLI (only CLIs that take one) */
  effort?: string | null;
  /** folder the turn ran in (its checkpoints belong to that folder) */
  workdir?: string | null;
  pre?: string | null;
  post?: string | null;
  /** the first rows only on big turns — see `files_total` */
  files?: FileStat[];
  /** changed-file count when it exceeds `files` (else absent) */
  files_total?: number;
  reverted?: boolean;
  /** stopped before its end: what it wrote is cut short */
  stopped?: boolean;
  /** the session's extra folders as this turn saw them (multi_folder.rs) */
  extra?: FolderTurn[];
  /** what the project's check said after this turn (src/lib/check.ts) */
  check?: CheckResult | null;
  /** the CLI reported no usage: output tokens guessed from the reply's
   *  length (shown as "~N", not part of any total) */
  tokens_est?: number;
  /** the part of tokens_in read from the provider's prompt cache */
  tokens_cached?: number;
  /** what the CLI itself reported the turn cost, in USD (lib/pricing.ts
   *  uses it before any list price) */
  cost_usd?: number | null;
  /** the turn ran through a custom endpoint: no price is shown for it */
  endpoint?: boolean;
  /** the subagents the turn started (their transcripts open read-only) */
  subagents?: SubagentRef[];
  /** where the time went (ms): Renviel's preparation before the CLI started,
   *  the CLI's start-up + the model's first output, Renviel's wrap-up */
  prep_ms?: number;
  first_ms?: number;
  wrap_ms?: number;
  /** pages the answer cites (Claude's citations) */
  sources?: Source[];
  /** tokens the CLI's context held after the turn (read by the side
   *  question's size check, side_chat.rs; not shown) */
  context?: number | null;
}

/** What one run of a project's check came to (check.rs `CheckResult`) */
export interface CheckResult {
  command: string;
  /** exit code 0 and not timed out */
  ok: boolean;
  /** null = no exit code (ended by a signal, timed out, never started) */
  code?: number | null;
  /** how long it ran, ms */
  ms: number;
  /** the end of stdout + stderr, colours stripped; a first line says when
   *  earlier output was cut */
  tail: string;
  timed_out?: boolean;
  /** it never started: the OS's words */
  error?: string | null;
  /** Renviel chose not to start it, and why: "asks" = the account's mode confirms each
   *  action (Claude Ask, Codex Supervised), so the files the agent wrote are not run
   *  unprompted. Nothing ran; `ok` is false. */
  skipped?: string | null;
}

/** one project's check (Settings.checks, filed under `checkKey(session)`) */
export interface ProjectCheck {
  command: string;
  /** run it after every turn of a session in this project */
  auto?: boolean;
}

export interface PlanItem {
  text: string;
  status: "pending" | "in_progress" | "completed" | string;
  /** waits for a task that isn't done (Claude's task list; absent = not blocked) */
  blocked?: boolean;
}

export interface ChatMsg {
  role: "user" | "agent" | "system" | "tool" | "reasoning" | "plan";
  kind: string;
  text: string;
  ts: number;
  provider?: Provider | null;
  /** the id of a provider this build no longer has (a removed provider's
   *  transcript row); never set with `provider`. Read through `msgProvider`. */
  provider_id?: string | null;
  profile_label?: string | null;
  /** absolute paths of files attached to a user message */
  attachments?: string[];
  /** bookmarked in the chat header's pinned list */
  pinned?: boolean;
  /** handoff note on a system/switch divider; JSON items on a plan row */
  detail?: string | null;
  turn?: TurnMeta | null;
  /** a tool row's call id, outcome and output (CLIs that report them) */
  tool?: ToolMeta | null;
}

/** running = no result yet; ok / failed = what the CLI said */
export type ToolStatus = "running" | "ok" | "failed";

export interface ToolMeta {
  id: string;
  /** null/absent = no result (still running, or the turn ended first) */
  ok?: boolean | null;
  exit_code?: number | null;
  duration_ms?: number | null;
  /** the tail of what it printed (model::TOOL_OUTPUT_CAP) */
  output?: string | null;
  /** a web search's results (Claude's WebSearch) */
  sources?: Source[];
  /** images it gave back, as Renviel's copies under
   *  ~/.renviel/attachments/agent-images/<session>/ (agent_images.rs) */
  images?: ToolImage[];
}

/** An image a tool call gave back (a screenshot, a file it read, a picture it made). */
export interface ToolImage {
  path: string;
  mime: string;
  alt?: string;
}

/** One page a web search returned. */
export interface Source {
  url: string;
  title?: string;
}

export interface HandoffRecord {
  ts: number;
  from_profile: string;
  to_profile: string;
  doc_path: string;
}

/** A session in the list (`list_sessions`): no transcript, and what the
 *  list shows from one summed up in Rust (main::summary). */
export type SessionSummary = Omit<Session, "messages"> & {
  /** epoch seconds of the newest row (0: none) */
  last_ts: number;
  /** the providers in the order they first answered (agent/system rows) */
  providers: string[];
  message_count: number;
  user_rows: number;
  agent_text_rows: number;
  tool_rows: number;
  /** the first line of the last reply (else of the last request), plain text:
   *  the session list's second line (main::reply_head) */
  last_reply: string;
};

/** Settings → Storage (main::disk_usage): one folder's size and its parts */
export interface DiskArea {
  kind: "app" | "account" | "cli";
  /** the account ids that use this folder (an account area), else the kind */
  ids: string[];
  provider: Provider | null;
  path: string;
  /** the CLI's own folder ("Use my CLI setup"): its use outside Renviel is in it too */
  shared: boolean;
  bytes: number;
  /** largest first: conversations / cache / extensions / other for an account;
   *  sessions / attachments / checkpoints / handoffs / visuals / other for Renviel;
   *  a provider per installed CLI */
  parts: { key: string; bytes: number }[];
}
export interface DiskUsage {
  areas: DiskArea[];
  /** the largest sessions: their file, notes, visuals and CLI transcripts */
  sessions: { id: string; title: string; provider: Provider | null; bytes: number }[];
  total: number;
}

/** A session's fields without its transcript: what list helpers read */
export type SessionInfo = Omit<Session, "messages">;

/** One part of a Claude session's context (src-tauri/src/context_breakdown.rs) */
export interface ContextPart {
  /** the CLI's id: `messages`, `system_tools`, `mcp_tools` … */
  id: string;
  /** the CLI's own name */
  name: string;
  tokens: number;
  items?: { name: string; tokens: number; title?: string | null }[];
  /** items past the list's end, and what they take together */
  more?: number;
  more_tokens?: number;
}

export interface ContextBreakdown {
  model: string;
  window: number;
  parts: ContextPart[];
  /** held back for the CLI's own compaction, 0 while that is off */
  buffer?: number;
  /** tools loaded only when needed, not in the window */
  deferred?: number;
}

export interface Session {
  id: string;
  title: string;
  workdir: string;
  profile_id: string;
  cli_session_id?: string | null;
  model?: string | null;
  effort?: string | null;
  last_model?: string | null;
  /** tokens in context after the last turn */
  context_used?: number | null;
  /** model context window at last turn */
  context_window?: number | null;
  /** cumulative input tokens spent in this session */
  tokens_in?: number;
  /** cumulative output tokens spent in this session */
  tokens_out?: number;
  messages: ChatMsg[];
  handoffs: HandoffRecord[];
  /** sidebar Pinned group */
  pinned?: boolean;
  /** archived at (unix seconds): only in the sidebar's Archive group; any send clears it */
  archived_at?: number | null;
  /** codex live web search */
  web_search?: boolean;
  /** its turns only read, whatever the account's mode, until the person picks
   *  a mode in it (a question about somebody else's pull request) */
  read_only?: boolean;
  /** extra workspace folders (--add-dir / --include-directories) */
  extra_dirs?: string[];
  /** id of the session this one was forked from */
  forked_from?: string | null;
  /** its own git worktree (workdir = that folder) */
  worktree?: Worktree | null;
  /** comparison group: the same task on different providers */
  compare?: string | null;
  /** "Continue automatically": when (ms since the epoch) the app sends the
   *  last request again after a usage limit (lib/resume.ts); any send clears it */
  resume_at?: number | null;
  created_at: number;
  updated_at: number;
  /** Codex Fast mode for this session's turns (fast_mode.rs; off unless switched on) */
  fast?: boolean;
}

/** what an undo would put back (main.rs undo_preview) */
export interface UndoPreview {
  files: FileStat[];
  total: number;
  /** files edited again after the turn — undo would overwrite that work */
  changed_since: string[];
  /** the "edited since" check couldn't run (a snapshot of the folder
   *  failed): `changed_since` is empty because nothing is known */
  changed_since_unknown?: boolean;
  /** files listed as created that Undo leaves alone: they were there before
   *  the turn and only missing from its checkpoint (checkpoint::predating) */
  kept?: string[];
  extra?: {
    workdir: string;
    files: FileStat[];
    total: number;
    changed_since: string[];
    changed_since_unknown?: boolean;
    kept?: string[];
  }[];
  /** with `extra`: the session's own folder (named in the confirmation) */
  workdir?: string;
}

/** A session's git worktree (main.rs create_worktree_session) */
export interface Worktree {
  /** the user's repository — the sidebar groups the session under it */
  repo: string;
  branch: string;
  /** what it was cut from (the pull request's target) */
  base: string;
  /** the folder the session started in — where a session that hasn't begun
   *  goes back to when the branch is given up */
  origin?: string | null;
}

/** gitops.rs RepoBrief — can this folder branch? (the chat's branch chip) */
export interface RepoBrief {
  repo: boolean;
  root: string | null;
  branch: string | null;
  /** a commit to cut a branch from */
  has_commit: boolean;
}

/** gitops.rs GitInfo — the Changes panel's source control */
export interface GitInfo {
  repo: boolean;
  root: string | null;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** without an upstream: commits no remote has yet; null = it has one, or there is no remote */
  unpushed?: number | null;
  /** commits over the base branch: 0 = a pull request would be empty; null = unknown */
  over_base?: number | null;
  /** the branch tracks somebody's review: a contributor's fork, or a pull request's head */
  review?: boolean;
  files: { path: string; status: string }[];
  files_total: number;
  web: string | null;
  host: string | null;
  base: string | null;
  gh: boolean;
  /** the GitLab CLI (glab) is installed: merge requests and pipelines (gitlab.rs) */
  glab?: boolean;
  /** the index against HEAD (git_stage.rs): Source Control's Staged group */
  staged?: GitFile[];
  /** the work tree against the index, untracked files as status `?`: Changes */
  unstaged?: GitFile[];
}

/** gitops.rs GitFile in a Staged / Changes group */
export interface GitFile {
  path: string;
  /** A M D R U; `?` = untracked (Changes only) */
  status: string;
  /** a staged rename's old path */
  from?: string;
}

/** git_stage.rs StageDiff: a listed file's diff; `fingerprint` is what its hunk
 *  buttons send back (null = no hunk buttons: an untracked file) */
export interface StageDiff {
  text: string;
  fingerprint: string | null;
}

export type HunkAction = "stage" | "unstage" | "revert";

/** git_scope.rs: which changes the Changes panel lists (lib/review-scope.ts) */
export type GitScope = "unstaged" | "staged" | "commit" | "branch";

/** git_scope.rs ScopeFile */
export interface ScopeFile {
  path: string;
  /** A M D (T = a type change, U = a merge conflict) */
  status: string;
  added: number;
  removed: number;
  binary: boolean;
  /** moves when the file's diff may have (git_scope.rs) */
  stamp: string;
}

/** git_scope.rs ScopeFiles */
export interface ScopeFiles {
  files: ScopeFile[];
  total: number;
  /** the branch scope's base as it was resolved (`origin/main`) */
  base: string | null;
  /** the repository's top folder: the paths are relative to it */
  root: string;
}

/** git_scope.rs CommitRow: one of the last 50 commits */
export interface CommitRow {
  hash: string;
  short: string;
  subject: string;
  author: string;
  /** unix seconds */
  time: number;
}

/** multi_repo.rs RepoBlock — one repository the Changes panel's source control
 *  shows a block for: the session's own folder first, then each extra folder
 *  in a repository of its own */
export interface RepoBlock {
  /** what the git commands name it by; null = the session's own folder (no `folder`) */
  folder: string | null;
  /** the repository's top folder; null = the session's own folder isn't in one */
  root: string | null;
  /** a checkout gh can't switch after a merge (own branch, or a linked worktree) */
  worktree: boolean;
}

/** git_text.rs Draft — a title (the commit's subject) and a body */
export interface GitDraft {
  title: string;
  body: string;
}

export interface PrInfo {
  number: number;
  state: string;
  url: string;
  draft: boolean;
}

/** github.rs PrDetail — the pull request of a session's branch (`gh pr view`) */
export interface PrDetail {
  number: number;
  title: string;
  url: string;
  /** OPEN | CLOSED | MERGED */
  state: string;
  draft: boolean;
  /** APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED; null = no rule asks for one */
  review_decision: string | null;
  /** MERGEABLE | CONFLICTING | UNKNOWN */
  mergeable: string | null;
  /** CLEAN | BLOCKED | BEHIND | DIRTY | UNSTABLE | HAS_HOOKS | DRAFT | UNKNOWN */
  merge_state: string | null;
  base: string;
  head: string;
  /** the commit the head branch pointed at when this was read; a merge is bound to it */
  head_oid: string;
  /** the branch lives in a fork */
  cross_repo: boolean;
  /** auto-merge is switched on */
  auto_merge: boolean;
}

/** one check of a pull request (`gh pr checks`) */
export interface CheckRun {
  name: string;
  workflow: string;
  /** as GitHub says it: SUCCESS, FAILURE, PENDING, IN_PROGRESS, SKIPPED… */
  state: string;
  /** gh's grouping: pass | fail | pending | skipping | cancel */
  bucket: string;
  link: string;
  description: string;
  started_at: string | null;
  completed_at: string | null;
}

/** what the Source Control panel shows for the branch's pull request: a
 *  missing / signed-out gh or a branch without a PR is a status, not an error */
export type PrPanelStatus = "ok" | "no-pr" | "missing" | "unauthenticated" | "not-github" | "error";
export interface PrPanelData {
  status: PrPanelStatus;
  /** gh's words for `error`, or a note when only the checks couldn't be read */
  message: string | null;
  pr: PrDetail | null;
  checks: CheckRun[];
  /** whose words: GitHub's, or GitLab's (gitlab.rs, a merge request and its jobs) */
  forge?: "github" | "gitlab";
}

/** a failing check with the end of its Actions log (github.rs FailedCheck) */
export interface FailedCheck {
  name: string;
  workflow: string;
  link: string;
  description: string;
  log: string | null;
  /** why there is no log: external | same-run | budget | time, else gh's words */
  note: string | null;
}

export interface ReviewThread {
  path: string;
  line: number | null;
  start_line: number | null;
  author: string;
  body: string;
  replies: { author: string; body: string }[];
  url: string;
  /** every comment in the thread, the first included (older builds: none) */
  comments?: number;
}

export interface ReviewSummary {
  author: string;
  /** CHANGES_REQUESTED | COMMENTED */
  state: string;
  body: string;
  url: string;
}

/** the open review threads and review texts of a pull request */
export interface ReviewFeedback {
  number: number;
  threads: ReviewThread[];
  reviews: ReviewSummary[];
}

export type MergeMethod = "squash" | "merge" | "rebase";

export interface MergeOutcome {
  merged: boolean;
  /** queued / auto-merge, or a step after the merge that didn't work */
  note: string | null;
  pr: PrDetail | null;
}

/** an open issue of the session's repository (`gh issue list`) */
/** linear.rs — one line of the Linear list (a personal API key in the OS keychain; reads only) */
export interface LinearRow {
  /** Linear's own id (what `linearIssue` asks for) */
  id: string;
  /** "ENG-123" */
  identifier: string;
  title: string;
  url: string;
  state: string;
  state_type: string;
  team: string;
  assignee: string | null;
  priority: string;
  labels: string[];
  updated_at: string;
}

export interface LinearDetail extends LinearRow {
  description: string;
  /** oldest first */
  comments: { author: string; body: string; created_at: string }[];
}

/** where an issue lives (github.rs `GITHUB` / `GITLAB`); missing = GitHub */
export type IssueForge = "github" | "gitlab";

export interface IssueRow {
  number: number;
  title: string;
  state: string;
  labels: string[];
  author: string;
  updated_at: string;
  url: string;
  forge?: IssueForge;
}

export interface IssueComment {
  author: string;
  body: string;
  created_at: string;
}

/** one issue with its text and the latest comments (`gh issue view`, or
 *  GitLab's issue and notes through glab) */
export interface IssueDetail {
  number: number;
  title: string;
  state: string;
  body: string;
  labels: string[];
  url: string;
  author: string;
  comments: IssueComment[];
  forge?: IssueForge;
}

/** One issue as the issue queue reads it (issue_queue.rs): `gh issue view` has no
 *  `authorAssociation` for the issue itself, so this is GraphQL, and says for the
 *  issue and for each comment how its author stands to the repository. */
export interface IssueSnapshot {
  number: number;
  title: string;
  /** OPEN | CLOSED */
  state: string;
  url: string;
  author: string;
  /** OWNER | MEMBER | COLLABORATOR | CONTRIBUTOR | FIRST_TIME_CONTRIBUTOR | FIRST_TIMER | MANNEQUIN | NONE; "" = not said */
  author_association: string;
  /** a short hash of the title and the text an agent would read */
  fingerprint: string;
  labels: string[];
  /** only when the text was asked for */
  body?: string;
  comments?: { author: string; association: string; body: string; created_at: string }[];
}

/** the branch a worktree session started with this name gets, and whether it exists already */
export interface BranchCheck {
  name: string;
  branch: string;
  exists: boolean;
}

/** The `gh:<code>` a github command fails with when the cause is known —
 *  the UI words it (lib/pr.ts ghErrorText); anything else is gh's own text. */
export type GhErrorCode = "missing" | "unauthenticated" | "not-github" | "no-pr";
export function ghErrorCode(e: unknown): GhErrorCode | null {
  const m = /^(?:Error:\s*)?(?:gh|glab):(missing|unauthenticated|not-github|no-pr)$/.exec(String(e).trim());
  return m ? (m[1] as GhErrorCode) : null;
}

/** the same refusal from gitlab.rs (`glab:<code>`): GitLab's words */
export const isGitlabError = (e: unknown) => /^(?:Error:\s*)?glab:/.test(String(e).trim());

/** automations.rs FolderCheck: can a run work in this folder */
export interface FolderCheck {
  exists: boolean;
  repo: boolean;
  /** a commit to cut a branch from */
  has_commit: boolean;
}

/** an app a folder can be opened in (open_in.rs): only the installed ones
 *  are listed, from a fixed allowlist */
export type OpenTargetId = "vscode" | "cursor" | "zed" | "terminal";
export interface OpenTarget {
  id: OpenTargetId;
  name: string;
}

export interface UpdateInfo {
  version: string;
  current_version: string;
  notes: string | null;
  /** when the offered build was made (epoch s) — a later build of the same
   *  version is an update too while the beta keeps its number */
  built?: number | null;
  /** the release asks to be installed: the card offers no "Remind me later"
   *  (the feed's `required`, release.sh --required) */
  required?: boolean;
  /** macOS: another account owns the installed app and this one can't
   *  install it (main.rs update_needs_owner): the card says who can, its
   *  button doesn't install, and it never installs by itself */
  needs_owner?: boolean;
  /** macOS: this copy runs from its disk image or another read-only place
   *  (main.rs update_needs_move), where nothing can replace it: the card says
   *  to move it to Applications, and it never installs by itself */
  needs_move?: boolean;
}

/** what the main window keeps telling (store.rs app_notices) */
export interface AppNotices {
  /** saves that failed and are tried again, and why */
  save: "full" | "denied" | "other" | null;
  /** files Renviel couldn't read at launch; it doesn't write over them */
  unread: string[];
  /** a turn ran and there is no git here */
  git_missing: boolean;
}

/** this build: version + when release.sh built it (epoch s, 0 = local) */
/** a release's notes for the in-app What's new (whats_new.rs) */
export interface ReleaseNotes {
  version: string;
  /** RFC 3339 */
  date: string;
  /** Markdown, rendered sanitized */
  notes: string;
}

export interface BuildInfo {
  version: string;
  built: number;
}

export interface BinaryStatus {
  path: string | null;
  source: "override" | "auto" | "missing";
  override_missing: boolean;
  version: string | null;
  error: string | null;
}

/** a skill folder in an account's skills folder (skills.rs) */
export interface InstalledSkill {
  name: string;
  description: string;
  /** the catalog entry when Renviel installed it, else the person's own */
  catalog_id: string | null;
  commit: string | null;
  /** a Renviel install holds its ATTRIBUTION.md (copies made before the
   *  licence travelled with them don't: Update brings it) */
  attributed?: boolean;
  path: string;
}

/** a plugin an account's CLI lists as installed (plugins.rs) */
export interface InstalledPlugin {
  /** `name@marketplace`, the CLI's own id */
  id: string;
  name: string;
  marketplace: string;
  version: string | null;
  enabled: boolean;
  /** "user", or "managed" when an organisation set it (not removable here) */
  scope: string;
  /** the catalog entry it matches (src/plugins-catalog.json) */
  catalog_id: string | null;
  /** the MCP servers it brings (Claude lists them) */
  mcp: string[];
  /** the CLI's copy of it */
  path: string | null;
}

export interface McpServer {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  /** the accounts (profile ids) that get this server; absent / empty = all
   *  (its tool definitions ride along with every request a CLI makes) */
  profiles?: string[];
  /** the accounts it is switched off for (the + menu); wins over `profiles`
   *  (lib/mcp-access.ts) */
  off?: string[];
}

/** sidebar "space" customization for a workdir — name/emoji/accent color */
export interface ProjectMeta {
  name?: string | null;
  emoji?: string | null;
  color?: string | null;
  /** the account (profile id) new sessions in this folder start on; absent =
   *  none (src/lib/folder-account.ts) */
  profile_id?: string | null;
  /** in the session list on the person's word (lib/projects.ts); the value:
   *  when it was last worked in as it was added, ms */
  listed?: number | null;
}

/** `/name` prompt shortcut expanded in the composer */
export interface Shortcut {
  /** trigger name without the leading '/' */
  name: string;
  /** prompt text inserted into the draft */
  prompt: string;
}

/** a shell command typed into a new terminal of the session's folder
 *  (src/lib/quick-actions.ts); `on_worktree`: also when a worktree
 *  session is made */
export interface QuickAction {
  name: string;
  command: string;
  on_worktree?: boolean;
}

/** a CLI without an integration, started in the terminal panel as typed by
 *  hand (custom_cli.rs): a program and its argv, never a shell line; an
 *  imported entry arrives with `enabled` false */
export interface CustomCli {
  id: string;
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
}

export interface Settings {
  /** MCP servers injected into every provider turn */
  mcp_servers: McpServer[];
  /** workdir path → sidebar group customization */
  projects: Record<string, ProjectMeta>;
  tools_dir?: string | null;
  /** provider id → explicit binary path */
  bins: Record<string, string>;
  /** provider id → permission mode */
  permissions: Record<string, string>;
  /** provider id → default model slug */
  models: Record<string, string>;
  /** provider id → default reasoning effort (session override wins) */
  efforts?: Record<string, string>;
  theme: "dark" | "light" | "system";
  /** "system" resolves from navigator.language */
  language?: "system" | "en" | "tr";
  /** default false — API-key credentials are blocked so sessions always
      use subscription quota */
  allow_api_billing?: boolean;
  /** free-text instructions prepended to every provider turn */
  custom_instructions?: string;
  /** `/name` prompt shortcuts */
  shortcuts?: Shortcut[];
  /** OS notification when a turn finishes while the window is unfocused */
  notify_done?: boolean;
  /** OS notification on usage/rate-limit errors */
  notify_limit?: boolean;
  /** append turn diagnostics to ~/.renviel/logs/renviel-YYYYMMDD.log */
  debug_log?: boolean;
  /** window-toggle accelerator ("" = disabled) */
  global_hotkey?: string;
  /** window-snapshot accelerator ("" = off, the default) */
  capture_hotkey?: string;
  /** a window snapshot also attaches the window's text (window_text.rs); off by default */
  capture_text?: boolean;
  /** workdir pre-filled for new sessions */
  default_workdir?: string | null;
  /** check the update feed once at startup (default true) */
  auto_update_check?: boolean;
  update_channel?: "stable" | "beta";
  /** UI zoom factor, 0.85–1.25 */
  ui_scale?: number;
  density?: "comfortable" | "compact";
  /** palette, accent, code theme and font, chat width / text size, motion (lib/appearance.ts) */
  appearance?: Partial<Appearance>;
  /** play the system sound with OS notifications */
  notify_sound?: boolean;
  /** macOS: the notch island over the menu bar (default on) */
  notch_island?: boolean;
  /** no idle sleep while a turn runs (keep_awake.rs); default on */
  keep_awake?: boolean;
  /** archive a branch session once its pull request is merged or closed (default off) */
  auto_archive?: boolean;
  /** false = turned off in a version up to 0.0.73, which had a switch; it stays off.
   *  No screen changes it */
  usage_stats?: boolean;
  /** saved workflows (src/lib/workflows.ts) */
  workflows?: Workflow[];
  /** terminal commands, ⌥⌘1…9 (src/lib/quick-actions.ts) */
  quick_actions?: QuickAction[];
  custom_clis?: CustomCli[];
  /** prompts that run on a schedule (src/lib/automations.ts; saved with `api.automationSave`) */
  automations?: Automation[];
  /** repository folder → the command that checks the agent's work after a
   *  turn (src/lib/check.ts) */
  checks?: Record<string, ProjectCheck>;
  /** Codex turns stream live through `codex app-server` (default on);
   *  off = `codex exec`, which prints a message only once it is complete */
  codex_live?: boolean;
  /** Codex's Persistent can be picked in the chat (default off) */
  codex_persistent?: boolean;
  /** experimental: a Claude turn takes its prompt on stdin so a queued message
   *  can join the running turn (default off; claude_steer.rs) */
  claude_live_steer?: boolean;
  /** Claude turns offer the model its task-list tools, which the plan card
   *  shows (default on; task_list.rs). Off = the CLI's own defaults */
  claude_task_list?: boolean;
  /** Renviel's own MCP tools for the agent (renviel_tools.rs); default on */
  agent_tools?: boolean;
  /** past 85% of the context, offer to compact before a message goes
   *  (default on; lib/compact.ts) */
  auto_compact?: boolean;
  /** let Claude Code / Codex compact by themselves (default off) */
  cli_auto_compact?: boolean;
  /** folders whose project settings (hooks, MCP servers…) the CLIs may load:
   *  the folder and everything under it. Written only by `trustFolder`; a
   *  save or an import never changes it (src/lib/folder-trust.ts) */
  trusted_folders?: string[];
  /** the launch migration that trusted the folders sessions already used has run */
  folders_trust_seeded?: boolean;
  /** Renviel's memory goes in front of every turn (memory.rs; default on) */
  memory_enabled?: boolean;
  /** agents' memory proposals are written without asking (default off) */
  memory_auto_accept?: boolean;
  /** update the provider CLIs by themselves (cli_updates.rs; default off, never imported) */
  cli_auto_update?: boolean;
  /** project keys whose notes stay out of turns */
  memory_off?: string[];
  /** agents may use the simulators and devices (devices.rs; default off) */
  agent_devices?: boolean;
  /** agents may use other apps on this computer (computer_use.rs; experimental, default off) */
  computer_use?: boolean;
  /** apps the person allowed "always"; changed only by `computerUseForgetApp` and the ask's answers */
  computer_use_apps?: { bundle: string; name: string }[];
  /** pictures for agents (image_gen.rs): "off", else on ("codex" from an
   *  earlier version, with the account it was set to) */
  image_gen?: { source: "" | "off" | "codex"; profile_id?: string | null };
  /** the in-app browser's named profiles (browser_profiles.rs); changed only
   *  by `browserProfileAdd` / `browserProfileRemove` */
  browser_profiles?: BrowserProfile[];
  /** panes opened while this is on can be inspected (browser.rs
   *  `browser_devtools`); only the panes, off by default, never imported */
  browser_devtools?: boolean;
  /** agents may read this session's terminal panel output (term_buffer.rs;
   *  default off, never imported: a terminal can show secrets) */
  agent_terminal_read?: boolean;
  /** Settings → Advanced "Verify after changes": after a turn that changed
   *  files, a card offers a short turn that checks the change in the in-app
   *  browser (lib/browser-verify.ts); nothing is sent without a click. Off by default */
  verify_after_changes?: boolean;
  /** Settings → Data → Branch folders: remove unused clean ones by themselves
   *  (worktrees.rs); `after_days` 0 = never by age. Off by default, never imported */
  worktree_cleanup?: { after_days: number; on_merge: boolean };
  /** Settings → Personalization → Dictation (lib/dictation-words.ts): heard → written */
  dictation_words?: { heard: string; written: string }[];
  /** take filler sounds out of dictated text */
  dictation_fillers?: boolean;
  /** first-run tour finished or skipped */
  onboarded?: boolean;
  /** a notification when a turn waits for an approval (default on) */
  notify_approval?: boolean;
  /** a notification when an agent asks a question (default on) */
  notify_question?: boolean;
  /** the app's shortcuts the person moved (lib/keybindings.ts): id → "Mod+K", "" = off */
  keybindings?: Record<string, string>;
  /** Enter while a turn runs: queue the message (default) or add it to the
   *  running turn where it can take one (lib/steer.ts followUpAction) */
  follow_up?: "queue" | "steer";
  /** starred models, first in the model picker (lib/models.ts) */
  model_favorites?: ModelFavorite[];
  /** provider → the model its CLI moves to when the chosen one is busy
   *  (Claude Code's `--fallback-model`; the same account) */
  fallback_models?: Record<string, string>;
  /** how open a turn's work is drawn (lib/transcript-view.ts) */
  transcript_view?: TranscriptView;
}

/** a starred model of one provider */
export interface ModelFavorite {
  provider: string;
  model: string;
}

/** the transcript's view modes: today's, thinking open, steps open, answers only */
export type TranscriptView = "normal" | "thinking" | "verbose" | "answers";

/** provider id → resolved binary path (missing/absent = not found) */
export type ToolPaths = Partial<Record<Provider, string | null>>;

export interface ModelInfo {
  slug: string;
  display_name: string;
  description: string;
  efforts: string[];
  default_effort?: string | null;
  /** tokens; only where the CLI's own catalog reports it */
  context_window?: number | null;
  /** the most the model could take, only when the catalog says more than
   *  `context_window` (Codex: runs 500k, up to 872k) */
  max_context_window?: number | null;
  /** the model the CLI runs when none is picked, where its listing says so */
  cli_default?: boolean;
  /** lists Codex's persistent mode too (PERSISTENT in lib/models.ts) */
  persistent?: boolean;
}

export interface UsageDay {
  date: string;
  tokens: number;
}

/** a turn in flight — tray popover "running now" row */
export interface RunningTurn {
  session_id: string;
  title: string;
  workdir: string;
  provider: Provider;
  label: string;
  /** epoch seconds */
  started: number;
  step: string | null;
  /** tokens so far (0/0 = nothing counted yet) */
  tokens_in: number;
  tokens_out: number;
  tokens_estimated: boolean;
  /** the project's check running after the turn (epoch seconds) */
  check?: { command: string; started: number } | null;
}

/** token totals for the menu-bar popover (codex/claude CLI history) */
export interface UsagePeriods {
  h5: number;
  day: number;
  week: number;
  month: number;
  daily: UsageDay[];
}

export interface UsageStats {
  quota?: Quota[] | null;
  /** `quota` was read from the provider just now (codex, grok); false = the
   *  snapshot the last turn / last live read stored */
  quota_live?: boolean;
  plan_type?: string | null;
  credits_balance?: string | null;
  today_tokens: number;
  yesterday_tokens: number;
  month_tokens: number;
  daily: UsageDay[];
}

export interface HandoffPreview {
  doc_path: string;
  doc: string;
  prompt: string;
}

export type StreamEvent =
  | { type: "session_started"; cli_session_id: string }
  | { type: "text"; text: string; /** built from deltas, still growing */ delta?: boolean }
  | { type: "text_delta"; text: string }
  | { type: "reasoning"; text: string; delta?: boolean }
  | { type: "reasoning_delta"; text: string }
  | {
      type: "tool";
      name: string;
      detail: string;
      body?: string | null;
      /** client-side, from `tool_start` / `tool_output` / `tool_end` (lib/live.ts):
       *  the CLI's call id, what it printed so far and how it ended */
      id?: string;
      output?: string | null;
      status?: ToolStatus;
      exit_code?: number | null;
      duration_ms?: number | null;
      /** client-side, from `image` events */
      images?: ToolImage[];
    }
  /** an image a tool call (`tool_id`) gave back, already copied (`path`) */
  | { type: "image"; id: string; tool_id?: string | null; path: string; mime: string; alt: string }
  /** a tool call with the CLI's own id (Claude, Codex): the same id again =
   *  the same call updated */
  | { type: "tool_start"; id: string; name: string; detail: string; body?: string | null }
  /** the pages a web search (tool call `id`) returned */
  | { type: "sources"; id: string; items: Source[] }
  /** what a running tool printed (Codex app-server) */
  | { type: "tool_output"; id: string; delta: string }
  /** a tool call with an id returned */
  | {
      type: "tool_end";
      id: string;
      ok: boolean;
      output?: string | null;
      exit_code?: number | null;
      duration_ms?: number | null;
    }
  | { type: "info"; message: string; detail?: string | null }
  /** the person steered the running turn: this message went in (Codex `turn/steer`) */
  | { type: "steered"; text: string }
  | { type: "error"; message: string }
  | { type: "usage_limit"; message: string }
  | { type: "context"; used: number; window: number }
  | { type: "plan"; items: PlanItem[] }
  /** the running turn's tokens so far (input incl. cache, output incl.
   *  reasoning); `estimated` = the CLI reported none yet — output guessed
   *  from the streamed text */
  | { type: "turn_usage"; input: number; output: number; cached?: number; estimated: boolean }
  | { type: "subagent"; id: string; name: string; description: string }
  | { type: "subagent_step"; id: string; step: string }
  | { type: "subagent_done"; id: string; ok: boolean }
  /** client-side only: the turn's subagents folded into one entry
   *  (lib/live.ts mergeLive) */
  | { type: "agents"; items: SubagentItem[] }
  /** Claude Code's background work (claude_tasks.rs): a command run in the
   *  background, a watch. `started` = a new row (it carries kind and
   *  description), else a patch of the row `id`. Folded into one `tasks`
   *  entry by lib/live.ts. */
  | {
      type: "task";
      id: string;
      tool_use_id?: string | null;
      kind?: string | null;
      description?: string | null;
      status?: BackgroundTaskStatus | null;
      summary?: string | null;
      output_file?: string | null;
      step?: string | null;
      started?: boolean;
    }
  /** the model's answer is complete but `running` background tasks keep the
   *  CLI open (`waiting`); `waiting: false` = the model took over again */
  | { type: "background_wait"; waiting: boolean; running: number }
  /** the CLI's phase between model requests ("compacting"; "" = none) */
  | { type: "status"; status: string }
  /** an API call failed and the CLI retries it */
  | { type: "retry"; attempt: number; max: number; delay_ms: number; status?: number | null; reason: string }
  /** a line about the turn (context compacted, a tool the mode refused): live,
   *  and kept as a `system/info` row whose `detail` is `detail` (lib/notice.ts) */
  | { type: "notice"; message: string; detail?: string | null }
  /** client-side only: the turn's background tasks folded into one entry
   *  (lib/live.ts mergeLive); `waiting` = the model is done and these keep
   *  the CLI open */
  | { type: "tasks"; items: BackgroundTask[]; waiting: boolean; running: number }
  /** a supervised Codex turn waits for the person (codex_rpc.rs): a command
   *  to run ("command"; "stdin" = input for a running one — `body` = the
   *  exact line) or files to change ("file": `title` = the paths, `body`
   *  = their diff, `cwd` = a folder it asks to write to). Answered with
   *  `answerApproval`. */
  | {
      type: "approval";
      id: string;
      /** "image": the agent wants a picture made — `title` = its description,
       *  `body` = who can make it (lib/image-gen.ts), answered with
       *  `imageGenAnswer`; "question": the agent asks the person — `body` = the questions as
       *  JSON (lib/questions.ts), answered with `answerQuestion` */
      kind: "command" | "stdin" | "file" | "question" | string;
      title: string;
      body?: string | null;
      cwd?: string | null;
      reason?: string | null;
    }
  /** that request was answered (lib/live.ts drops its card) */
  | { type: "approval_done"; id: string }
  | { type: "done"; ok: boolean };

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "stopped";

/** a task Claude Code runs in the background of this turn (a command started
 *  with `run_in_background`, a watch) */
export interface BackgroundTask {
  id: string;
  /** the CLI's `task_type` ("local_bash"…) */
  kind: string | null;
  /** what it runs: the command's description or the watch's name */
  description: string;
  status: BackgroundTaskStatus;
  /** when its row appeared / ended (ms, this window's clock) */
  started: number;
  ended: number | null;
  /** the CLI's one line about how it ended ("completed (exit code 0)") */
  summary: string | null;
  /** where its output went (the CLI's file; shown, never opened by Renviel) */
  output_file: string | null;
}

/** a skill or slash command the account's CLI offers (`claude_commands`) */
export interface ClaudeCommand {
  name: string;
  /** a skill (bundled, the account's, the project's, a plugin's) rather than
   *  a built-in command or a command file */
  skill: boolean;
}

/** a subagent the agent started this turn (Claude Code's Task tool) */
export interface SubagentItem {
  id: string;
  name: string;
  description: string;
  /** what it is doing now */
  step: string | null;
  status: "running" | "done" | "failed";
}

export interface AgentEventPayload {
  session_id: string;
  event: StreamEvent;
}

/** What a window that (re)started is told about the turns in flight
 *  (`resyncTurns`): which sessions run, and the approval cards each waits
 *  on. It reaches the window before any of those turns' `done`. */
export interface TurnsResync {
  turns: { session_id: string; approvals: Extract<StreamEvent, { type: "approval" }>[] }[];
}

/** One session's turn as the backend sees it now (`turnSnapshot`, session_window.rs):
 *  a plain answer, so a session window can ask without every window hearing it. */
export interface TurnSnapshot {
  running: boolean;
  approvals: Extract<StreamEvent, { type: "approval" }>[];
}

/** Public view of the signed-in Renviel account (token never leaves Rust) */
export interface AccountInfo {
  id: string;
  /** "github" | "google" | "email" | "dev" */
  provider: string;
  email?: string | null;
  name?: string | null;
  avatar_url?: string | null;
  /** the plan the server reports; nothing in the app depends on it */
  plan: string;
}

/** one live session row from GET /sessions */
export interface AccountSession {
  id: string;
  created_at: number;
  expires_at: number;
  user_agent?: string | null;
  current: boolean;
}

/** login_profile found no CLI for this provider — the UI offers one-click
 *  install (install_cli) and then retries the sign-in */
export class CliMissingError extends Error {
  constructor(readonly provider: Provider) {
    super(tt("app.login.cliMissing", { name: providerName(provider) }));
  }
}

function cliMissing(err: string): CliMissingError | null {
  const m = /cli-missing:([a-z]+)/.exec(err);
  return m ? new CliMissingError(m[1] as Provider) : null;
}

/** login_profile refused a provider this OS can't sign in */
function signInUnsupported(err: string): Error | null {
  const m = /sign-in-unsupported:([a-z]+)/.exec(err);
  const key = m ? SIGN_IN_UNAVAILABLE[m[1] as Provider] : undefined;
  return key ? new Error(tt(key)) : null;
}

/** login_profile refused "Sign in again" while a turn runs on the account
 *  (Antigravity: its sign-in sets aside the token the running agent reads) */
function signInBusy(err: string): Error | null {
  return err.includes("sign-in-busy") ? new Error(tt("app.login.busy")) : null;
}

/** a sign-in that couldn't begin because the CLI is being updated just now */
function signInUpdating(err: string): Error | null {
  const m = /cli-updating:([a-z]+)/.exec(err);
  return m ? new Error(tt("signIn.fail.updating", { name: providerName(m[1] as Provider) })) : null;
}
const signInError = (e: unknown, rest: (s: string) => string) => {
  const s = String(e);
  return cliMissing(s) ?? signInUnsupported(s) ?? signInBusy(s) ?? signInUpdating(s) ?? new Error(rest(s));
};

/** A terminal that couldn't start, in words: the codes `term_start` answers
 *  for an account's CLI (`cli-missing:`, `sign-in-unsupported:`) are the sign-in's
 *  own, the rest is the backend's text (an API-key account's refusal…). */
export function termErrorText(e: unknown): string {
  const s = String(e);
  // first: "custom-cli-missing:x" would also read as an integrated CLI's "cli-missing:"
  const custom = customCliErrorKey(s);
  if (custom) return tt(custom.key, custom.vars);
  if (s.includes("terminal-unsupported:antigravity")) return tt("term.unsupported.antigravity");
  return (cliMissing(s) ?? signInUnsupported(s))?.message ?? s;
}

/** providers whose install_cli is running, whoever started it — every
 *  Install button waits for it (a second click used to start a second
 *  install racing the first) */
export const installsRunning = new Set<Provider>();

export function setInstallRunning(p: Provider, on: boolean) {
  if (installsRunning.has(p) === on) return;
  if (on) installsRunning.add(p);
  else installsRunning.delete(p);
  window.dispatchEvent(new CustomEvent("renviel:installs-changed"));
}

/** progress of a one-click CLI install */
export interface CliInstallEvent {
  provider: Provider;
  /** waiting behind another install · preparing · the vendor's script · Node.js · the npm package */
  stage?: "waiting" | "start" | "script" | "node" | "package" | "update";
  /** this run brings an installed CLI up to date (cli_updates.rs) */
  update?: boolean;
  /** an automatic update (Settings → Models): no progress toast */
  auto?: boolean;
  /** done: the npm version now installed, when known */
  version?: string | null;
  /** done: the CLI is on a new line that doesn't take the accounts' old sign-in */
  sign_in?: boolean;
  /** `waiting`: whose install goes first */
  after?: Provider | null;
  /** bytes downloaded / expected (total 0 = not known) */
  progress?: { done: number; total: number };
  line?: string;
  done?: boolean;
  ok?: boolean;
  /** "manual" = no automatic installer, "node-missing" = Node.js needed */
  error?: string | null;
}

/** one CLI's update state (cli_updates.rs) */
export interface CliUpdate {
  provider: Provider;
  /** npm = Renviel's own copy · pinned = the build this Renviel names
   *  (Antigravity's agent) · own = the vendor installer's copy (its update
   *  command) · script = the vendor's installer again · npm-global = the
   *  person's own `npm i -g` · brew = Homebrew · none = not Renviel's */
  method: "npm" | "pinned" | "own" | "script" | "npm-global" | "brew" | "none";
  installed?: string | null;
  latest?: string | null;
  /** a newer version is known, or (own / script, no version known) an update can be tried */
  available: boolean;
  /** the automatic updates take this channel when the setting is on */
  automatic: boolean;
  /** "Update" can run it; false = only `command` is shown */
  runnable: boolean;
  /** what to run by hand (npm-global, brew) */
  command?: string | null;
  /** the version Renviel was checked against, when the installed one is older */
  below_tested?: string | null;
  /** the maker's current line can be installed over this earlier one: a button
   *  of its own, because the accounts have to sign in again */
  new_line?: boolean;
  /** being installed or updated right now */
  busy: boolean;
}

/** what the sign-in / install UI needs to know about a provider's CLI */
export interface CliStatus {
  /** resolved binary (also when it can't start) */
  path?: string | null;
  /** installed and able to start */
  ready: boolean;
  /** Node.js the CLI needs / the one it would get, when that blocks it */
  node_need?: string | null;
  node_have?: string | null;
  /** install_cli has an automatic method (else: the install guide) */
  auto: boolean;
}

/** installs whose progress a component shows itself — App skips its toasts */
export const quietInstalls = new Set<Provider>();

export const api = {
  detectTools: () => invoke<ToolPaths>("detect_tools"),
  cliStatus: (provider: Provider) => invoke<CliStatus>("cli_status", { provider }),
  dictationSupported: () => invoke<boolean>("dictation_supported"),
  /** a fixed system settings page (main.rs open_system_settings) */
  openSystemSettings: (pane: "dictation" | "privacy-mic" | "privacy-speech" | "privacy-screen" | "privacy-accessibility") => invoke<void>("open_system_settings", { pane }),
  listProfiles: () => invoke<Profile[]>("list_profiles"),
  createProfile: (provider: Provider, label: string, isolate: boolean) =>
    invoke<Profile>("create_profile", { provider, label, isolate }),
  deleteProfile: (id: string) => invoke<void>("delete_profile", { id }),
  /** one provider id per stored account of a provider this build no longer has */
  removedProviderData: () => invoke<string[]>("removed_provider_data"),
  /** removes those accounts' folders and keychain keys; how many went */
  removeRemovedProviderData: () => invoke<number>("remove_removed_provider_data"),
  /** "key" = signed in through a form of Renviel's own (no provider uses one now) */
  loginProfile: (id: string, forceTerminal = false) =>
    invoke<"browser" | "terminal" | "key">("login_profile", {
      id,
      forceTerminal,
    }).catch((e) => {
      throw signInError(e, (s) => s);
    }),
  /** stops a sign-in that waits for the browser (it reports nothing then) */
  loginCancel: (id: string) => invoke<void>("login_cancel", { id }),
  /** the services an OpenCode or Pi account can sign in to (service_login.rs) */
  serviceLoginList: (id: string) => invoke<SignInService[]>("service_login_list", { id }),
  /** starts a service's browser sign-in; `login-status` says how it ended */
  serviceLoginWeb: (id: string, service: string) =>
    invoke<SignInPage>("service_login_web", { id, service }).catch((e) => {
      throw signInError(e, () => tt("signIn.fail.start"));
    }),
  /** hands an API key to the account's CLI, which stores it */
  serviceLoginKey: (id: string, service: string, key: string) => invoke<void>("service_login_key", { id, service, key }),
  /** an html/svg code block → a temp file opened in the default browser */
  previewHtml: (code: string) => invoke<void>("preview_html", { code }),
  /** an html/svg code block as a visual of the session: its id */
  visualFromBlock: (sessionId: string, code: string) => invoke<string>("visual_from_block", { sessionId, code }),
  /** the tray popover's glass in the theme it shows (main::tray_appearance) */
  trayAppearance: (dark: boolean) => invoke<void>("tray_appearance", { dark }),
  /** an .html file of the session's folders, in the system browser (main::open_session_html) */
  openSessionHtml: (sessionId: string, path: string) => invoke<void>("open_session_html", { sessionId, path }),
  /** the real path of a file an agent's link names, only inside the session's
   *  folders; a path on another machine is refused unread (main.rs session_file) */
  sessionFile: (sessionId: string, path: string) => invoke<string>("session_file", { sessionId, path }),
  /** files Renviel found unreadable and set aside since launch (store.rs), once */
  movedAside: () => invoke<string[]>("moved_aside"),
  /** saves that fail, files that couldn't be read, no git (lib/app-notices.ts);
   *  "app-notices" says when to ask again */
  appNotices: () => invoke<AppNotices>("app_notices"),
  /** put a Claude Code / Codex account on a custom model endpoint (or change
   *  it): URL + keychain token + models. Errors are `endpoint:*` codes. */
  endpointConfigure: (id: string, form: EndpointForm) => invoke<Profile>("endpoint_configure", { id, form }),
  /** take the account off its endpoint (the token leaves the keychain) */
  endpointClear: (id: string) => invoke<Profile>("endpoint_clear", { id }),
  /** one-click install of a provider CLI — progress via onCliInstall (App
   *  clears installsRunning on the `done` event; a call while one runs
   *  joins it) */
  installCli: (provider: Provider) => {
    setInstallRunning(provider, true);
    return invoke<void>("install_cli", { provider }).catch((e) => {
      setInstallRunning(provider, false);
      throw e;
    });
  },
  /** every installed CLI's update state; `force` asks the registry again */
  cliUpdates: (force = false) => invoke<CliUpdate[]>("cli_updates", { force }),
  /** brings one CLI up to date — progress and the end via onCliInstall
   *  (`update: true`); refused while a turn uses it. `newLine` = install the
   *  maker's current line over an earlier one (`CliUpdate.new_line`) */
  updateCli: (provider: Provider, newLine = false) => {
    setInstallRunning(provider, true);
    return invoke<void>("update_cli", { provider, newLine }).catch((e) => {
      setInstallRunning(provider, false);
      throw e;
    });
  },
  /** headless claude login: paste the code the sign-in page showed */
  renameProfile: (id: string, label: string) =>
    invoke<Profile>("rename_profile", { id, label }),
  /** "Use my CLI setup": what an account mirrors from the person's own CLI config */
  setupSyncStatus: (id: string) => invoke<SetupSyncStatus>("setup_sync_status", { id }),
  /** on = copy now, off = remove the copies */
  setProfileSyncSetup: (id: string, on: boolean) => invoke<SetupSyncStatus>("set_profile_sync_setup", { id, on }),
  setupSyncNow: (id: string) => invoke<SetupSyncStatus>("setup_sync_now", { id }),
  /** Customize → Skills: the skills folder of one account */
  skillsList: (id: string) => invoke<InstalledSkill[]>("skills_list", { id }),
  /** installs a catalog skill (src/skills-catalog.json id) into one account */
  skillInstall: (id: string, skill: string) => invoke<InstalledSkill>("skill_install", { id, skill }),
  /** removes a skill Renviel installed in that account (never the person's own) */
  skillRemove: (id: string, name: string) => invoke<void>("skill_remove", { id, name }),
  /** Customize → Plugins: what one account's CLI lists as installed */
  pluginsList: (id: string) => invoke<InstalledPlugin[]>("plugins_list", { id }),
  /** installs a catalog plugin (src/plugins-catalog.json id) through the account's CLI */
  pluginInstall: (id: string, plugin: string) => invoke<InstalledPlugin[]>("plugin_install", { id, plugin }),
  /** removes a plugin the account's CLI lists, by its `name@marketplace` id */
  pluginRemove: (id: string, plugin: string, force = false) => invoke<InstalledPlugin[]>("plugin_remove", { id, plugin, force }),
  /** add a message to the Codex turn that runs now (`turn/steer`); rejects with the reason it can't */
  steerTurn: (sessionId: string, text: string) => invoke<void>("steer_turn", { sessionId, text }),
  /** the dock / taskbar badge: sessions that need the person (0 = none) */
  setAttentionBadge: (count: number) => invoke<void>("set_attention_badge", { count }),
  /** the notch island (macOS, island.rs): the main window's list of sessions to follow */
  islandPublish: (feed: IslandFeed) => invoke<void>("island_publish", { feed }),
  /** the island's own window: what it shows and where it sits */
  islandView: () => invoke<IslandView>("island_view"),
  islandPanel: (width: number, height: number) => invoke<void>("island_panel", { width, height }),
  /** the CLI sessions the person started in a terminal (Claude Code, Codex), newest first */
  listTerminalSessions: () => invoke<TerminalSession[]>("list_terminal_sessions"),
  terminalProjects: () => invoke<TerminalProject[]>("terminal_projects"),
  /** bring one into Renviel as a session of `profileId` (its own provider resumes the CLI session) */
  importTerminalSession: (provider: Provider, id: string, profileId: string, native = true) =>
    invoke<Session>("import_terminal_session", { provider, id, profileId, native }),
  profileUsage: (id: string) => invoke<UsageStats>("profile_usage", { id }),
  /** tray popover → bring the main window forward / quit */
  /** show the main window, then a session in it or one of its pages (main.rs `SHOWABLE_PAGES`) */
  showMainWindow: (sessionId?: string, page?: "usage") => invoke<void>("show_main_window", { sessionId: sessionId ?? null, page: page ?? null }),
  /** a session in a window of its own (session_window.rs): opens it, or brings the one it has to the front */
  openSessionWindow: (sessionId: string) => invoke<void>("open_session_window", { sessionId }),
  /** a visual in a window of its own (session_window.rs open_visual_window) */
  openVisualWindow: (sessionId: string, id: string) => invoke<void>("open_visual_window", { sessionId, id }),
  /** from a visual's window: text for its session's message box in the main window */
  visualToDraft: (sessionId: string, text: string) => invoke<void>("visual_to_draft", { sessionId, text }),
  visualInfo: (sessionId: string, id: string) => invoke<{ versions: number; title: string; refused?: unknown }>("visual_info", { sessionId, id }),
  /** the sessions that have a window now (`onSessionWindows` keeps the list current) */
  sessionWindows: () => invoke<string[]>("session_windows"),
  /** whether the session's turn runs and which approval cards wait — asked by a session window */
  turnSnapshot: (sessionId: string) => invoke<TurnSnapshot>("turn_snapshot", { sessionId }),
  /** a session window is the one the person is in (notifications stay quiet then) */
  sessionWindowFocused: () => invoke<boolean>("session_window_focused"),
  /** turns in flight right now (menu-bar "running now") */
  runningTurns: () => invoke<RunningTurn[]>("running_turns"),
  /** ask the backend to say what runs (a `turns-resync` event, `onTurnsResync`)
   *  — a window that (re)started mid-turn has no idea */
  resyncTurns: () => invoke<void>("resync_turns"),
  /** a supervised Codex turn's approval request: go ahead (once, or for
   *  the rest of the session) or not */
  answerApproval: (sessionId: string, approvalId: string, decision: "accept" | "acceptForSession" | "decline") =>
    invoke<void>("answer_approval", { sessionId, approvalId, decision }),
  /** the person's answers to an agent's question card (kind "question"):
   *  question text → answer; skipping it is answerApproval(…, "decline") */
  answerQuestion: (sessionId: string, questionId: string, answers: Record<string, string>) =>
    invoke<void>("answer_question", { sessionId, questionId, answers }),
  profileUsagePeriods: (id: string) => invoke<UsagePeriods>("profile_usage_periods", { id }),
  quitApp: () => invoke<void>("quit_app"),
  /** Renviel's `/compact` for a CLI without its own: the next turn starts a
   *  fresh session from a summary (rejects "compact:nothing" / "compact:native") */
  compactSession: (sessionId: string) => invoke<Session>("compact_session", { sessionId }),
  createSession: (profileId: string, workdir: string) =>
    invoke<Session>("create_session", { profileId, workdir }),
  /** every session without its transcript (main::summary), newest first */
  listSessions: () => invoke<SessionSummary[]>("list_sessions"),
  sessionSummary: (id: string) => invoke<SessionSummary | null>("session_summary", { id }),
  /** with transcripts: the Usage page only */
  listSessionsFull: () => invoke<Session[]>("list_sessions_full"),
  getSession: (id: string) => invoke<Session | null>("get_session", { id }),
  /** `discard` = a comparison run thrown away: its worktree goes even with
   *  uncommitted changes, and its branch too */
  deleteSession: (id: string, discard = false) => invoke<void>("delete_session", { id, discard }),
  /** `allow` = the fingerprint a consent dialog showed (lib/git-consent.ts
   *  `withGitConsent`): a repository with hooks or command config of its own
   *  refuses a branch folder until the person allowed that exact set. Only a
   *  person's click passes it; unattended callers (automations, the issue
   *  queue) never do. `options` = what a person's click picked (the base,
   *  their own branch name, `.worktreeinclude`; lib/worktree-options.ts):
   *  unattended callers pass none. The answer carries, once, what
   *  `.worktreeinclude` copied (`sessionOf` drops it). */
  createWorktreeSession: (
    profileId: string,
    workdir: string,
    name: string,
    compare: string | null = null,
    options: WorktreeOptions | null = null,
    allow?: string,
  ) => invoke<Branched>("create_worktree_session", { profileId, workdir, name, compare, options, allow: allow ?? null }),
  setSessionCompare: (sessionId: string, compare: string | null) =>
    invoke<Session>("set_session_compare", { sessionId, compare }),
  /** arm (ms since the epoch) or cancel (null) the automatic continue after
   *  a usage limit — refused for an interactive-only account */
  setSessionResumeAt: (sessionId: string, resumeAt: number | null) =>
    invoke<Session>("set_session_resume_at", { sessionId, resumeAt }),
  /** "Trust this folder": the backend takes the folders from the stored session
   *  (never a path from here) and returns the session with its notes marked.
   *  `provider`: a side run's toast's (its refusal named it), which only picks
   *  the session's added folders gated for that CLI */
  trustFolder: (sessionId: string, provider?: string) =>
    invoke<Session>("trust_folder", { sessionId, provider: provider ?? null }),
  /** Settings → Trusted folders: takes one entry off the list, returns the list */
  untrustFolder: (folder: string) => invoke<string[]>("untrust_folder", { folder }),
  /** automations (automations.rs): the inbox file, and the saved list — the
   *  backend refuses an account a person must drive */
  automationRuns: () => invoke<AutomationRun[]>("automation_runs"),
  automationRunSave: (run: AutomationRun) => invoke<void>("automation_run_save", { run }),
  automationRunsMarkRead: (ids: string[]) => invoke<void>("automation_runs_mark_read", { ids }),
  automationRunsClear: () => invoke<void>("automation_runs_clear"),
  automationSave: (automation: Automation) => invoke<Automation[]>("automation_save", { automation }),
  automationDelete: (id: string) => invoke<Automation[]>("automation_delete", { id }),
  /** the session's NEXT send is an unattended run (rejects for an account that must not run alone).
   *  `source` = the run's RunSpec.source: only "automation" (the person's own prompt) keeps its MCP
   *  tools pre-approved, any other run is built from other people's text and has them withheld */
  automationArmTurn: (sessionId: string, mode: AutomationMode, name: string, source?: string) =>
    invoke<void>("automation_arm_turn", { sessionId, mode, name, source }),
  automationCheckFolder: (workdir: string) => invoke<FolderCheck>("automation_check_folder", { workdir }),
  /** which of these folders aren't there any more */
  missingFolders: (dirs: string[]) => invoke<string[]>("missing_folders", { dirs }),
  /** run the session's check now (the command comes from settings, never from
   *  here): its result goes on the latest turn. Rejects with `check:none` /
   *  `check:no-turn` / `check:busy` (see lib/check.ts checkErrorKey) */
  runCheckNow: (sessionId: string) => invoke<Session>("run_check_now", { sessionId }),
  /** a goal loop wants this session's check after every turn (rejects with
   *  `check:none` / `check:interactive` / `check:read-only`) */
  setCheckForced: (sessionId: string, on: boolean) => invoke<void>("set_check_forced", { sessionId, on }),
  /** a window that (re)starts has no loop: nothing stays forced */
  clearForcedChecks: () => invoke<void>("clear_forced_checks"),
  /** move a session that hasn't started onto its own branch (`name` = the
   *  branch's stem, renviel/<name>) or back to the folder it came from; a
   *  branch folder made now gets what `.worktreeinclude` names (`included`) */
  setSessionWorktree: (sessionId: string, on: boolean, name: string, allow?: string) =>
    invoke<Branched>("set_session_worktree", { sessionId, on, name, allow: allow ?? null }),
  /** the New session dialog's base picker for a folder (worktrees.rs) */
  gitBranchChoices: (workdir: string) => invoke<BranchChoices>("git_branch_choices", { workdir }),
  /** Settings → Data: Renviel's branch folders, their state and sessions */
  listWorktrees: () => invoke<WorktreeRow[]>("list_worktrees"),
  /** one listed branch folder's size (capped) */
  worktreeDiskSize: (path: string) => invoke<DiskSize>("worktree_disk_size", { path }),
  /** removes a clean listed branch folder no session uses (rejects `worktree:dirty` / `worktree:in-use`) */
  removeWorktree: (path: string) => invoke<void>("remove_worktree", { path }),
  removeUnusedWorktrees: () => invoke<RemovedWorktrees>("remove_unused_worktrees"),
  /** true only when the session's branch is provably empty (nothing changed, nothing
   *  ignored, no commit); any doubt is false */
  sessionBranchUntouched: (sessionId: string) => invoke<boolean>("session_branch_untouched", { sessionId }),
  /** a Grok session whose project names a `renviel` tool server gets none of Renviel's tools (main.rs) */
  grokProjectHoldsTools: (sessionId: string) => invoke<boolean>("grok_project_holds_tools", { sessionId }),
  /** the installed Grok Build signs in on Cursor's page (Grok 2) */
  grokSignsInThroughCursor: () => invoke<boolean>("grok_signs_in_through_cursor"),
  gitRepoBrief: (sessionId: string) => invoke<RepoBrief>("git_repo_brief", { sessionId }),
  /** the repositories Source Control shows a block for (multi_repo.rs) */
  gitRepos: (sessionId: string) => invoke<RepoBlock[]>("git_repos", { sessionId }),
  /** `folder` (here and below) = a `RepoBlock.folder`: one of the session's
   *  extra folders, for its repository's block; left out = the session's own
   *  folder. The backend refuses any folder the session doesn't hold. */
  gitStatus: (sessionId: string, folder?: string | null) => invoke<GitInfo>("git_status", { sessionId, folder: folder ?? null }),
  /** `allow` = the fingerprint of a `git:confirm:` refusal the person said
   *  yes to (lib/git-consent.ts) */
  /** `branch` = the one the window showed ("" = a detached HEAD): on another one
   *  the backend does nothing and says `git:branch-moved:` */
  gitCommit: (sessionId: string, message: string, allow?: string, folder?: string | null, branch?: string) =>
    invoke<GitInfo>("git_commit", { sessionId, message, allow, folder: folder ?? null, branch }),
  /** Source Control's Stage / Unstage / Discard of listed files (git_stage.rs;
   *  every write asks the commit consent, `allow` as for gitCommit). Discard
   *  throws work away: the window asks first */
  gitStage: (sessionId: string, paths: string[], allow?: string, folder?: string | null) =>
    invoke<GitInfo>("git_stage", { sessionId, paths, allow, folder: folder ?? null }),
  gitUnstage: (sessionId: string, paths: string[], allow?: string, folder?: string | null) =>
    invoke<GitInfo>("git_unstage", { sessionId, paths, allow, folder: folder ?? null }),
  gitDiscard: (sessionId: string, paths: string[], allow?: string, folder?: string | null) =>
    invoke<GitInfo>("git_discard", { sessionId, paths, allow, folder: folder ?? null }),
  gitStageDiff: (sessionId: string, path: string, staged: boolean, folder?: string | null) =>
    invoke<StageDiff>("git_stage_diff", { sessionId, path, staged, folder: folder ?? null }),
  /** one hunk: rejects with `git:stale` when the file changed since its diff was read */
  gitApplyHunk: (sessionId: string, path: string, action: HunkAction, hunk: number, fingerprint: string, allow?: string, folder?: string | null) =>
    invoke<GitInfo>("git_apply_hunk", { sessionId, path, action, hunk, fingerprint, allow, folder: folder ?? null }),
  /** commits only what is staged */
  gitCommitStaged: (sessionId: string, message: string, allow?: string, folder?: string | null, branch?: string) =>
    invoke<GitInfo>("git_commit_staged", { sessionId, message, allow, folder: folder ?? null, branch }),
  /** the Changes panel's git scopes (git_scope.rs, read only): `rev` = a commit
   *  (40 / 64 hex or HEAD~n) for the commit scope */
  gitScopeFiles: (sessionId: string, scope: GitScope, rev?: string | null, folder?: string | null) =>
    invoke<ScopeFiles>("git_scope_files", { sessionId, scope, rev: rev ?? null, folder: folder ?? null }),
  /** `whole` = with every unchanged line of the file ("All diffs" folds them) */
  gitScopeDiff: (sessionId: string, scope: GitScope, path: string, rev?: string | null, folder?: string | null, whole?: boolean) =>
    invoke<string>("git_scope_diff", { sessionId, scope, path, rev: rev ?? null, folder: folder ?? null, ...(whole ? { whole } : {}) }),
  gitScopeCommits: (sessionId: string, folder?: string | null) =>
    invoke<CommitRow[]>("git_scope_commits", { sessionId, folder: folder ?? null }),
  gitPush: (sessionId: string, allow?: string, folder?: string | null, branch?: string) =>
    invoke<GitInfo>("git_push", { sessionId, allow, folder: folder ?? null, branch }),
  gitPr: (sessionId: string, title: string, body: string, allow?: string, folder?: string | null, branch?: string) =>
    invoke<{ url: string; created: boolean }>("git_pr", { sessionId, title, body, allow, folder: folder ?? null, branch }),
  /** a commit message / pull request title + description written by an
   *  account on a read-only side run (git_text.rs); only fills boxes — never
   *  commits, pushes or opens anything. `profileId` null = the session's own
   *  account. Rejects with "stopped" when `stopTurn(<sid>::draft)` ended it */
  draftGitText: (sessionId: string, kind: "commit" | "pr", profileId?: string | null, folder?: string | null) =>
    invoke<GitDraft>("draft_git_text", { sessionId, kind, profileId: profileId ?? null, folder: folder ?? null }),
  /** the branch's pull request + checks through gh; never rejects for a
   *  missing gh / no PR (see PrPanelStatus) */
  gitPrPanel: (sessionId: string, folder?: string | null) => invoke<PrPanelData>("git_pr_panel", { sessionId, folder: folder ?? null }),
  /** the failing checks with the end of their Actions logs */
  gitPrFailingLogs: (sessionId: string, folder?: string | null) =>
    invoke<FailedCheck[]>("git_pr_failing_logs", { sessionId, folder: folder ?? null }),
  /** open review threads + review texts */
  gitPrReviewFeedback: (sessionId: string, folder?: string | null) =>
    invoke<ReviewFeedback>("git_pr_review_feedback", { sessionId, folder: folder ?? null }),
  /** gh pr merge (never --admin); refused while a turn runs. `headOid` = the
   *  commit the dialog showed (the merge is refused when the branch moved on);
   *  `allow` = the push consent's fingerprint (`git:confirm:` when the branch
   *  is to be deleted and the repository runs programs of its own) */
  gitPrMerge: (
    sessionId: string,
    number: number,
    method: MergeMethod,
    deleteBranch: boolean,
    headOid: string,
    allow?: string,
    folder?: string | null,
  ) => invoke<MergeOutcome>("git_pr_merge", { sessionId, number, method, deleteBranch, headOid, allow, folder: folder ?? null }),
  /** open issues of the session's repository; `mine` = assigned to me */
  ghIssueList: (sessionId: string, search: string, mine: boolean) =>
    invoke<IssueRow[]>("gh_issue_list", { sessionId, search, mine }),
  /** is a Linear key saved? (never the key itself) */
  linearStatus: () => invoke<boolean>("linear_status"),
  /** checks the key with Linear and keeps it in the keychain when accepted; rejects with `linear:<code>` */
  linearConnect: (key: string) => invoke<{ name: string; org: string | null }>("linear_connect", { key }),
  linearDisconnect: () => invoke<void>("linear_disconnect"),
  linearIssues: (query: string, mine: boolean) => invoke<LinearRow[]>("linear_issues", { query, mine }),
  linearIssue: (id: string) => invoke<LinearDetail>("linear_issue", { id }),
  ghIssueView: (sessionId: string, number: number) => invoke<IssueDetail>("gh_issue_view", { sessionId, number }),
  /** the issue queue: who wrote each issue (and the newest comments, with `withText`) in the
   *  repository of `workdir`; an issue GitHub doesn't find is left out */
  issueQueueRead: (workdir: string, numbers: number[], withText: boolean) =>
    invoke<IssueSnapshot[]>("issue_queue_read", { workdir, numbers, withText }),
  /** do the branches these issue stems would start on exist already? */
  issueQueueBranches: (workdir: string, names: string[]) => invoke<BranchCheck[]>("issue_queue_branches", { workdir, names }),
  /** copy a dropped/picked image into ~/.renviel/attachments (thumbnails) */
  importAttachment: (path: string) => invoke<string>("import_attachment", { path }),
  /** branch a new session from message `upto` (inclusive) */
  forkSession: (sessionId: string, upto: number) =>
    invoke<Session>("fork_session", { sessionId, upto }),
  setSessionPinned: (sessionId: string, pinned: boolean) =>
    invoke<Session>("set_session_pinned", { sessionId, pinned }),
  /** a side question (`/btw`): the session's own account answers read-only,
   *  on a fork of the session's own CLI context when the CLI branches one
   *  (`forked`) and the conversation is short, else from the handoff note
   *  (`note`: why, when a fork was possible); Renviel stores nothing (an
   *  OpenCode fork stays in OpenCode's own session list). `history` =
   *  the earlier exchanges. Rejects with "stopped" when
   *  `stopTurn(<sid>::side)` ended it */
  sideChat: (sessionId: string, question: string, history: { question: string; answer: string }[]) =>
    invoke<{ text: string; forked: boolean; note: SideNoteWhy | null }>("side_chat", { sessionId, question, history }),
  /** a fresh folder for a session without a project (~/.renviel/scratch/…) */
  scratchFolder: () => invoke<string>("scratch_folder"),
  /** Settings → Data: scratch folders that still hold files and that no live
   *  session uses (deleted or archived ones) */
  listScratchLeftovers: () => invoke<ScratchLeftover[]>("list_scratch_leftovers"),
  /** one listed scratch folder's size (capped, links not followed) */
  scratchDiskSize: (path: string) => invoke<DiskSize>("scratch_disk_size", { path }),
  /** moves these scratch folders to the Trash; each is checked again first */
  trashScratchFolders: (paths: string[]) => invoke<ScratchTrashed>("trash_scratch_folders", { paths }),
  /** archive or bring back (refused while a turn runs) */
  setSessionArchived: (sessionId: string, archived: boolean) =>
    invoke<Session>("set_session_archived", { sessionId, archived }),
  /** the renviel:// link waiting for the main window (deep_link.rs), taken once */
  deepLinkTake: () => invoke<import("./lib/deep-link").DeepLink | null>("deep_link_take"),
  setMessagePinned: (sessionId: string, idx: number, pinned: boolean) =>
    invoke<Session>("set_message_pinned", { sessionId, idx, pinned }),
  setSessionOptions: (sessionId: string, webSearch: boolean, extraDirs: string[]) =>
    invoke<Session>("set_session_options", { sessionId, webSearch, extraDirs }),
  /** unified diff of one file changed by the turn on message `index` */
  /** one file's diff across the whole session (the Changes panel) */
  /** `folder` = one of the session's extra folders (absent: the session's own) */
  sessionDiff: (sessionId: string, path: string, folder?: string | null, whole?: boolean) =>
    invoke<string>("session_diff", { sessionId, path, ...(folder ? { folder } : {}), ...(whole ? { whole } : {}) }),
  turnDiff: (sessionId: string, index: number, path: string, folder?: string | null, whole?: boolean) =>
    invoke<string>("turn_diff", { sessionId, index, path, ...(folder ? { folder } : {}), ...(whole ? { whole } : {}) }),
  /** `files` = the first rows, `total` = every file that goes back; `extra` =
   *  the same for each extra folder the turn changed files in */
  undoPreview: (sessionId: string, index: number) =>
    invoke<UndoPreview>("undo_preview", { sessionId, index }),
  /** put the turn's files back as they were before it ran */
  undoTurn: (sessionId: string, index: number) =>
    invoke<Session>("undo_turn", { sessionId, index }),
  /** @-mention candidates under the workdir */
  listWorkspaceFiles: (workdir: string, query: string) =>
    invoke<string[]>("list_workspace_files", { workdir, query }),
  /** read-only answer from another account; streams as `<sid>::second` */
  /** `question` = what to review (a workflow's review step); none = the
   *  latest request */
  secondOpinion: (sessionId: string, profileId: string, question?: string | null, nativeReview?: boolean, minor?: boolean) =>
    invoke<void>("second_opinion", { sessionId, profileId, question: question ?? null, nativeReview: nativeReview ?? null, minor: minor ?? null }),
  /** keep the first `keep` messages — used by edit/regenerate flows. A
   *  switch the cut removed comes back as an owed divider with a fresh note
   *  (the session stays on the new account); a fork's seed is rewritten */
  truncateSession: (sessionId: string, keep: number) =>
    invoke<Session>("truncate_session", { sessionId, keep }),
  /** persist a pasted/dropped file under ~/.renviel/attachments → abs path */
  saveAttachment: (name: string, dataBase64: string) =>
    invoke<string>("save_attachment", { name, dataBase64 }),
  clearAllSessions: () => invoke<void>("clear_all_sessions"),
  renameSession: (sessionId: string, title: string) =>
    invoke<Session>("rename_session", { sessionId, title }),
  setSessionModel: (sessionId: string, model: string | null) =>
    invoke<Session>("set_session_model", { sessionId, model }),
  /** Codex Fast mode for the session's next turns (fast_mode.rs) */
  setSessionFast: (sessionId: string, on: boolean) => invoke<Session>("set_session_fast", { sessionId, on }),
  /** keeps a session to its account's read-only mode, or lifts that; refused
   *  for an account without one */
  setSessionReadOnly: (sessionId: string, on: boolean) => invoke<Session>("set_session_read_only", { sessionId, on }),
  setSessionEffort: (sessionId: string, effort: string | null) =>
    invoke<Session>("set_session_effort", { sessionId, effort }),
  setSessionWorkdir: (sessionId: string, workdir: string) =>
    invoke<Session>("set_session_workdir", { sessionId, workdir }),
  /** profileId: the account whose list to show (a CLI's list can depend on the plan) */
  /** the model the session's CLI setup names (account and session folder
   *  settings) when Renviel sends none; `{model: null}` = it can't be named */
  sessionConfiguredModel: (sessionId: string) =>
    invoke<{ model: string | null } | null>("session_configured_model", { sessionId }),
  /** the list that account's CLI gave last, kept for the installed build:
   *  at once, no CLI is started (empty = none kept) */
  lastModels: (profileId: string) => invoke<ModelInfo[]>("last_models", { profileId }),
  listModels: (provider: Provider, profileId?: string) =>
    invoke<ModelInfo[]>("list_models", { provider, profileId: profileId ?? null }),
  /** the skills and slash commands a Claude account's CLI offered when it last
   *  ran (empty before its first turn, and for other providers) */
  claudeCommands: (profileId: string) => invoke<ClaudeCommand[]>("claude_commands", { profileId }),
  sendMessage: (
    sessionId: string,
    text: string,
    displayText?: string,
    attachments?: string[],
    /** this one turn's permission instead of the account's setting: only
     *  "read-only" (the provider's read-only mode, "Suggest notes from this
     *  session") */
    permOverride?: "read-only",
  ) =>
    invoke<void>("send_message", {
      sessionId,
      text,
      displayText: displayText ?? null,
      attachments: attachments?.length ? attachments : null,
      permOverride: permOverride ?? null,
    }),
  stopTurn: (sessionId: string) => invoke<void>("stop_turn", { sessionId }),
  /** render the handoff note from the transcript as it is now — refused
   *  while a turn runs (its result isn't stored yet). Picking a target
   *  renders it once; the send renders it again if the transcript changed
   *  since (transcriptStamp). `resend`: the latest user message is sent
   *  again with the note (switch and retry), so the note leaves it out */
  previewHandoff: (sessionId: string, targetProfileId: string, resend = false) =>
    invoke<HandoffPreview>("preview_handoff", { sessionId, targetProfileId, resend }),
  /** `keep`: truncate the transcript to that many messages first, in the same
   *  step (switch & retry drops the dead turn — the divider must come after) */
  switchProvider: (sessionId: string, targetProfileId: string, handoffDocPath?: string, keep?: number) =>
    invoke<Session>("switch_provider", {
      sessionId,
      targetProfileId,
      handoffDocPath: handoffDocPath ?? null,
      keep: keep ?? null,
    }),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  // in-app browser pane (BrowserView): a native child webview of the main
  // window, driven by src-tauri/src/browser.rs; rects are logical window px
  /** `profile`: "default" | "temp" (this session's, until Renviel quits) |
   *  a named profile's id (browser_profiles.rs) */
  browserOpen: (label: string, url: string, rect: BrowserRect, profile = "default", sessionId: string | null = null, claim: string | null = null) =>
    invoke<void>("browser_open", { label, url, rect, profile, sessionId, claim }),
  /** Renviel's memory (memory.rs): the global notes and a session's project's */
  memoryGet: (sessionId: string | null) => invoke<MemoryView>("memory_get", { sessionId }),
  memorySet: (key: string, text: string, sessionId: string | null = null) => invoke<void>("memory_set", { key, text, sessionId }),
  memoryProjects: () => invoke<[string, string, string][]>("memory_projects"),
  memoryProposals: () => invoke<MemoryProposal[]>("memory_proposals"),
  memoryResolve: (id: string, accept: boolean) => invoke<void>("memory_resolve", { id, accept }),
  /** the pull-request inbox (pr_inbox.rs) */
  prInboxList: (sessionId: string, which: "review" | "mine" | "repo") => invoke<PrInboxRow[]>("pr_inbox_list", { sessionId, which }),
  prInboxDetail: (sessionId: string, repo: string, number: number) => invoke<PrInboxDetail>("pr_inbox_detail", { sessionId, repo, number }),
  /** the checkout's `.worktreeinclude` lines a fork's PR folder skipped */
  worktreeIncludeLines: (sessionId: string) => invoke<string[]>("worktree_include_lines", { sessionId }),
  /** "Run anyway": copy them now (worktrees.rs) */
  worktreeIncludeNow: (sessionId: string) => invoke<IncludeReport | null>("worktree_include_now", { sessionId }),
  /** `head` = the commit it was read at: refused (`pr:head-moved`) once the
   *  pull request has another */
  prInboxReview: (sessionId: string, repo: string, number: number, kind: string, body: string, head: string) =>
    invoke<void>("pr_inbox_review", { sessionId, repo, number, kind, body, head }),
  /** the review threads of a pull request, resolved ones too */
  prInboxThreads: (sessionId: string, repo: string, number: number) => invoke<PrThreads>("pr_inbox_threads", { sessionId, repo, number }),
  /** replies to a review thread (the person's click, after the confirm
   *  dialog); answers the reply's address */
  prInboxReply: (sessionId: string, repo: string, number: number, thread: string, body: string) =>
    invoke<string>("pr_inbox_reply", { sessionId, repo, number, thread, body }),
  /** resolves a review thread, or opens it again (`resolve: false`) */
  prInboxResolve: (sessionId: string, repo: string, number: number, thread: string, resolve: boolean) =>
    invoke<void>("pr_inbox_resolve", { sessionId, repo, number, thread, resolve }),
  /** fetches the head to refs/remotes/origin/pr/<n>; answers that ref and
   *  the commit GitHub named, which the branch folder is pinned to */
  /** `allow`: the git consent fingerprint the person allowed (lib/git-consent.ts) */
  prInboxFetch: (sessionId: string, repo: string, number: number, allow?: string) =>
    invoke<PrHead>("pr_inbox_fetch", { sessionId, repo, number, allow: allow ?? null }),
  /** pictures for agents (image_gen.rs) */
  imageGenAnswer: (sessionId: string, approvalId: string, profileId: string) =>
    invoke<void>("image_gen_answer", { sessionId, approvalId, profileId }),
  imageGenAccounts: (sessionId: string) => invoke<ImageMaker[]>("image_gen_accounts", { sessionId }),
  /** what fills a Claude session's context right now; null = it can't be said */
  contextBreakdown: (sessionId: string) => invoke<ContextBreakdown | null>("context_breakdown_of", { sessionId }),
  /** the person's own request (the + menu): `next` = its message waits in the
   *  queue; no account = the message didn't go out after all */
  imageGenAllow: (sessionId: string, profileId: string | null, next: boolean) =>
    invoke<void>("image_gen_allow", { sessionId, profileId, next }),
  imageGenNow: (sessionId: string) => invoke<ImageGenNow | null>("image_gen_now", { sessionId }),
  imageGenStop: (sessionId: string) => invoke<void>("image_gen_stop", { sessionId }),
  /** an agent acting on a simulator or device (devices.rs) */
  deviceAgentAnswer: (req: number, answer: "once" | "session" | "no") => invoke<void>("device_agent_answer", { req, answer }),
  /** computer use (computer_use.rs) */
  computerUseAnswer: (req: number, answer: "once" | "session" | "always" | "no") => invoke<void>("computer_use_answer", { req, answer }),
  computerUseForgetApp: (bundle: string) => invoke<void>("computer_use_forget_app", { bundle }),
  computerUseAccess: () => invoke<{ accessibility: boolean; screen: boolean }>("computer_use_access"),
  computerUseRequestAccess: () => invoke<{ accessibility: boolean; screen: boolean }>("computer_use_request_access"),
  /** the main window shows a second session beside the first (session-saved reaches it) */
  setSplitPane: (open: boolean) => invoke<void>("set_split_pane", { open }),
  /** a subagent's own transcript (subagent_thread.rs) */
  subagentThread: (sessionId: string, id: string) => invoke<SubagentThread>("subagent_thread", { sessionId, id }),
  /** window snapshots (window_capture.rs) */
  captureWindows: () => invoke<CaptureWindow[]>("capture_windows"),
  captureWindow: (id: number) => invoke<Captured>("capture_window", { id }),
  captureWindowText: (path: string) => invoke<CapturedText>("capture_window_text", { path }),
  /** the Device panel (devices.rs) */
  deviceList: () => invoke<Device[]>("device_list"),
  deviceBoot: (platform: string, id: string) => invoke<void>("device_boot", { platform, id }),
  deviceShutdown: (platform: string, id: string) => invoke<void>("device_shutdown", { platform, id }),
  /** a `data:image/png;base64,…` URL */
  deviceScreenshot: (platform: string, id: string) => invoke<string>("device_screenshot", { platform, id }),
  deviceTap: (platform: string, id: string, x: number, y: number) => invoke<void>("device_tap", { platform, id, x, y }),
  deviceSwipe: (platform: string, id: string, x1: number, y1: number, x2: number, y2: number) =>
    invoke<void>("device_swipe", { platform, id, x1, y1, x2, y2 }),
  deviceText: (platform: string, id: string, text: string) => invoke<void>("device_text", { platform, id, text }),
  deviceInstall: (platform: string, id: string, path: string) => invoke<void>("device_install", { platform, id, path }),
  deviceLaunch: (platform: string, id: string, app: string) => invoke<void>("device_launch", { platform, id, app }),
  deviceOpenUrl: (platform: string, id: string, url: string) => invoke<void>("device_open_url", { platform, id, url }),
  /** the device picked in the panel: the agent's default (devices.rs `set_picked`) */
  devicePick: (platform: string, id: string) => invoke<void>("device_pick", { platform, id }),
  /** scheduled tasks agents proposed (task_proposals.rs) */
  taskProposalsPending: () => invoke<TaskProposal[]>("task_proposals_pending"),
  taskProposalDone: (id: string) => invoke<void>("task_proposal_done", { id }),
  /** messages agents left for sessions (session_messages.rs) */
  sessionMessagesPending: () => invoke<SessionMessage[]>("session_messages_pending"),
  sessionMessageDone: (id: string) => invoke<void>("session_message_done", { id }),
  browserProfileAdd: (name: string) => invoke<BrowserProfile>("browser_profile_add", { name }),
  browserProfileClear: (profile: string, sessionId: string | null) => invoke<void>("browser_profile_clear", { profile, sessionId }),
  browserProfileRemove: (id: string) => invoke<void>("browser_profile_remove", { id }),
  /** rect → move there and show; null → hide */
  browserPlace: (label: string, rect: BrowserRect | null) =>
    invoke<void>("browser_place", { label, rect }),
  browserClose: (label: string) => invoke<void>("browser_close", { label }),
  browserReload: (label: string) => invoke<void>("browser_reload", { label }),
  /** the pane's live URL (in-page navigations included) */
  browserUrl: (label: string) => invoke<string>("browser_url", { label }),
  /** rejects with the reason a URL's server can't be reached */
  browserProbe: (url: string) => invoke<void>("browser_probe", { url }),
  /** arms (true) or stops the element picker in a pane; arming rejects with
   *  `pick:unavailable` when the page takes no script right now */
  browserPick: (label: string, on: boolean) => invoke<void>("browser_pick", { label, on }),
  /** opens a pane's developer tools (Settings → Advanced → In-app browser);
   *  rejects with `browser-devtools:<off|reopen|safari|failed>` */
  browserDevtools: (label: string) => invoke<void>("browser_devtools", { label }),
  /** the dev servers of a session's folder (dev_servers.rs) */
  devServers: (sessionId: string) => invoke<DevServer[]>("dev_servers_list", { sessionId }),
  /** `fingerprint` = the listed view's: a configuration changed since is refused (`dev:changed`) */
  devServerStart: (sessionId: string, name: string, fingerprint: string) => invoke<DevServer>("dev_server_start", { sessionId, name, fingerprint }),
  devServerStop: (sessionId: string, name: string) => invoke<void>("dev_server_stop", { sessionId, name }),
  devServerLog: (sessionId: string, name: string) => invoke<string[]>("dev_server_log", { sessionId, name }),
  /** servers the session's agent started (agent_servers.rs) */
  devServersAgent: (sessionId: string) => invoke<AgentServer[]>("dev_servers_agent", { sessionId }),
  /** the main window's answer to an agent's browser request (agent_browser.rs) */
  browserAgentAnswer: (req: number, answer: "yes" | "no" | "not-shown") =>
    invoke<void>("browser_agent_answer", { req, answer }),
  /** the session on screen beside pane `label` (an agent acts only there) and
   *  how the agent cursor looks in it (agent_browser.rs `browser_agent_view`) */
  browserAgentView: (label: string, sessionId: string | null, look: AgentCursorLook) =>
    invoke<void>("browser_agent_view", { label, sessionId, look }),
  /** while an agent's turn uses the pane: did the person click or type in it
   *  (then they took it over: the backend also says `took-over`) */
  browserAgentTouched: (label: string) => invoke<boolean>("browser_agent_touched", { label }),
  /** the person hands a page they took over back to the agent's turn */
  browserAgentHandBack: (label: string) => invoke<void>("browser_agent_hand_back", { label }),
  // [x, y_top, w, h] per button (close/minimize/zoom), window coords
  trafficLights: () => invoke<[number, number, number, number][]>("traffic_lights"),
  /** the tray icon's menu and the macOS menu bar follow the UI's language (native_menus.rs) */
  setMenuLanguage: (language: "en" | "tr") => invoke<void>("set_menu_language", { language }),
  /** App's first full frame is drawn: show the hidden main window (lib/first-show.ts) */
  mainReady: () => invoke<void>("main_ready"),
  /** the OS accent colour as `rgb(r g b)` (null where it can't be read) */
  systemAccent: () => invoke<string | null>("system_accent"),
  /** the picture chosen for the background as a data URL (appearance.rs: a
   *  PNG / JPEG / GIF / WebP by its bytes, at most 20 MB; else the error
   *  "too-big" | "not-image" | "unreadable"); lib/bg-image.ts shrinks it */
  backgroundImageRead: (path: string) => invoke<string>("background_image_read", { path }),
  searchMessages: (query: string) => invoke<SearchHit[]>("search_messages", { query }),
  getSettings: () => invoke<Settings>("get_settings"),
  updateSettings: (s: Settings) => invoke<void>("update_settings", { settings: s }),
  /** which executable a provider resolves to (evaluating an unsaved override) + `--version` */
  checkBinary: (provider: Provider, path: string | null) =>
    invoke<BinaryStatus>("check_binary", { provider, path }),
  /** spawn an MCP server and complete the `initialize` handshake → "name version" */
  mcpTest: (server: McpServer) => invoke<string>("mcp_test", { server }),
  /** the MCP keychain references among `refs` whose value this computer
   *  doesn't hold (copied settings, an item removed by hand) */
  mcpSecretsMissing: (refs: string[]) =>
    invoke<string[] | null>("mcp_secrets_missing", { refs }).then((r) => r ?? []),
  /** the programs among `commands` (`npx`, `uvx`, a path) this computer doesn't have */
  mcpMissingPrograms: (commands: string[]) =>
    invoke<string[] | null>("mcp_missing_programs", { commands }).then((r) => r ?? []),
  /** factory defaults (Settings → Data "Reset to defaults") */
  defaultSettings: () => invoke<Settings>("default_settings"),
  /** open ~/.renviel ("data") or ~/.renviel/logs ("logs") in Finder/Explorer */
  revealDir: (kind: "data" | "logs") => invoke<void>("reveal_dir", { kind }),
  /** Settings → Storage: what Renviel and each account's CLI keep on disk (disk_usage.rs) */
  diskUsage: () => invoke<DiskUsage>("disk_usage"),
  /** check the release feed for `channel`; the found update is kept for updateInstall */
  updateCheck: (channel: "stable" | "beta") =>
    invoke<UpdateInfo | null>("update_check", { channel }),
  /** download + install the pending update (progress via onUpdateProgress) */
  updateInstall: () => invoke<void>("update_install"),
  /** restart into the installed update, in front (main.rs update_relaunch) */
  updateRelaunch: () => invoke<void>("update_relaunch"),
  getAccount: () => invoke<AccountInfo | null>("get_account"),
  /** opens the system browser at the worker's OAuth start URL. `consent` =
   *  the LEGAL_VERSION the person accepted (the worker refuses a sign-in
   *  without it and keeps it with the account) */
  accountLogin: (provider: "github" | "google", consent: string) =>
    invoke<void>("account_login", { provider, consent }),
  /** passwordless — sends a 6-digit code to the address (`consent` as above;
   *  `lang` = the language of the e-mail) */
  accountEmailStart: (email: string, consent: string, lang: string) =>
    invoke<void>("account_email_start", { email, consent, lang }),
  /** verifies the code and completes sign-in (returns the account) */
  accountEmailVerify: (email: string, code: string) =>
    invoke<AccountInfo>("account_email_verify", { email, code }),
  /** debug builds only — synthetic local account, no worker round-trip */
  accountDevLogin: () => invoke<AccountInfo>("account_dev_login"),
  /** boot-time /me revalidation — clears a dead token via account-changed */
  accountRefresh: () => invoke<AccountInfo>("account_refresh"),
  accountSessions: () => invoke<AccountSession[]>("account_sessions"),
  accountRevokeOthers: () => invoke<void>("account_revoke_others"),
  /** permanently deletes the Renviel account server-side + signs out.
   *  "signed-out-only": no sign-in token could be read (the keychain refused),
   *  so the server was not asked — signed out here, the account still exists */
  accountDelete: () => invoke<"deleted" | "signed-out-only">("account_delete"),
  accountLogout: () => invoke<void>("account_logout"),
  listDir: (path: string, hidden = false) => invoke<DirEntry[]>("list_dir", { path, hidden }),
  createEntry: (path: string, dir: boolean) => invoke<void>("create_entry", { path, dir }),
  renameEntry: (from: string, to: string) => invoke<void>("rename_entry", { from, to }),
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  /** the editors / terminals installed here (VS Code, Grok Build, Zed, terminal) */
  detectOpenTargets: () => invoke<OpenTarget[]>("detect_open_targets"),
  /** a folder or file in one of them (the terminal takes the folder) */
  openInApp: (path: string, target: OpenTargetId) => invoke<void>("open_in_app", { path, target }),
  buildInfo: () => invoke<BuildInfo>("build_info"),
  /** the releases' notes, newest first (the public releases repo, via Rust) */
  /** the notes in `lang` (a release without a block for it: English) */
  whatsNew: (lang: string) => invoke<ReleaseNotes[]>("whats_new", { lang }),
  /** editor read: LF text + the file's line-break style + its on-disk
   *  version; errors are `editor:*` codes (too-large, binary, not-utf8) */
  readFile: (path: string) => invoke<EditableFile>("read_file", { path }),
  /** `priv`: owner-only file (settings and conversation exports hold MCP
   *  keys / transcripts, and land in Desktop / Documents / iCloud) */
  writeFile: (path: string, contents: string, priv = false) =>
    invoke<void>("write_file", { path, contents, private: priv }),
  /** editor save: restores CRLF breaks; with `expected` (the version the
   *  buffer was loaded from) a file changed on disk since is refused with
   *  `editor:changed`; with `real` (the file it was read from, passed even
   *  when forced) a path that leads elsewhere now with `editor:moved`.
   *  Resolves to the new version. */
  saveEditorFile: (path: string, contents: string, crlf: boolean, expected: string | null, real?: string) =>
    invoke<string>("write_file", { path, contents, crlf, expected, real: real ?? null }),
  /** why the saved global hotkey isn't registered (null = active / off);
   *  `retry` registers it again first */
  hotkeyStatus: (retry = false) => invoke<string | null>("hotkey_status", { retry }),
  /** `customCli`: a Settings → Custom CLIs entry's id (custom_cli.rs); the command is never sent from here.
   *  `profileId`: run that account's own CLI (its interactive UI) instead of
   *  the login shell — same home, env and guards as a turn */
  termStart: (id: string, workdir: string, run: number, cols?: number, rows?: number, profileId?: string | null, customCli?: string | null) =>
    invoke<void>("term_start", { id, workdir, run, cols, rows, profileId: profileId ?? null, customCli: customCli ?? null }),
  termInput: (id: string, data: string) =>
    invoke<void>("term_input", { id, data }),
  termResize: (id: string, cols: number, rows: number) =>
    invoke<void>("term_resize", { id, cols, rows }),
  termStop: (id: string) => invoke<void>("term_stop", { id }),
};

export interface DirEntry {
  name: string;
  is_dir: boolean;
  size: number;
}

/** `read_file` — see main.rs EditableFile */
export interface EditableFile {
  /** LF line breaks (a textarea returns LF-only text anyway) */
  text: string;
  /** the file uses CRLF breaks — saving restores them */
  crlf: boolean;
  /** identifies the bytes on disk the text came from */
  version: string;
  /** the file the path led to (canonical; empty when unresolved) */
  real?: string;
}

/** `run` = the term_start call it belongs to (see main.rs term_start) */
export function onTermOutput(cb: (p: { id: string; run?: number; data: string }) => void) {
  return listen<{ id: string; run?: number; data: string }>("term-output", (e) => cb(e.payload));
}

/** the side-panel shell ended (exit, crash, or its pty closed) */
export function onTermExit(cb: (p: { id: string; run?: number }) => void) {
  return listen<{ id: string; run?: number }>("term-exit", (e) => cb(e.payload));
}

/** the island asked the main window to open one of its pages (`show_main_window`'s `page`) */
export function onOpenPageRequest(cb: (page: string) => void) {
  return listen<string>("open-page", (e) => cb(e.payload));
}

/** tray popover asked the main window to open a session */
export function onOpenSessionRequest(cb: (id: string) => void) {
  return listen<string>("open-session", (e) => cb(e.payload));
}

export function onAgentEvent(cb: (p: AgentEventPayload) => void) {
  return listen<AgentEventPayload>("agent-event", (e) => cb(e.payload));
}

/** the backend's answer to `resyncTurns` */
export function onTurnsResync(cb: (p: TurnsResync) => void) {
  return listen<TurnsResync>("turns-resync", (e) => cb(e.payload));
}

/** the ids of the sessions that have a window of their own — the whole list, on every open and close */
export function onSessionWindows(cb: (ids: string[]) => void) {
  return listen<string[]>("session-windows", (e) => cb(e.payload));
}

/** a session was written to disk (only sent while a session window exists) */
export function onSessionSaved(cb: (sessionId: string) => void) {
  return listen<string>("session-saved", (e) => cb(e.payload));
}

/** Settings were saved (a session window follows theme, language, zoom, density) */
export function onSettingsChanged(cb: () => void) {
  return listen("settings-changed", () => cb());
}

/** emitted when a headless login finishes (ok) or fails/exits (ok=false) */
export function onLoginStatus(cb: (p: { id: string; ok: boolean }) => void) {
  return listen<{ id: string; ok: boolean }>("login-status", (e) =>
    cb(e.payload)
  );
}

/** device-code flows print a code the user must type into the browser page */
export function onCliInstall(cb: (e: CliInstallEvent) => void) {
  return listen<CliInstallEvent>("cli-install", (e) => cb(e.payload));
}

/** headless login printed its sign-in URL; `code` = it also takes a pasted code */
/** `manual`: the printed url is the CLI's paste-a-code fallback (claude) —
 *  never reopened; the UI offers the terminal sign-in instead */
export function onLoginUrl(cb: (p: { id: string; url: string; manual?: boolean }) => void) {
  return listen<{ id: string; url: string; manual?: boolean }>("login-url", (e) => cb(e.payload));
}

export function onLoginCode(cb: (p: { id: string; code: string }) => void) {
  return listen<{ id: string; code: string }>("login-code", (e) =>
    cb(e.payload)
  );
}

/** emitted when a freshly logged-in profile resolves to an account that an
 *  existing profile already has — the duplicate is dropped server-side */
export function onProfileMerged(cb: (p: { id: string }) => void) {
  return listen<{ id: string }>("profile-merged", (e) => cb(e.payload));
}

export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** a browser pane committed a page (`finished: false` — the pane now shows
 *  that URL) or finished loading it */
export interface BrowserPage {
  label: string;
  url: string;
  finished: boolean;
}

export function onBrowserPage(cb: (p: BrowserPage) => void) {
  return listen<BrowserPage>("browser-page", (e) => cb(e.payload));
}

/** a page in a browser pane asked for a download and the pane refused it
 *  (browser.rs `BlockedDownload`): the page's host and the URL's file name,
 *  never a path; at most one per pane every few seconds */
export interface BlockedDownload {
  label: string;
  host: string;
  name: string;
}

export function onBrowserDownloadBlocked(cb: (p: BlockedDownload) => void) {
  return listen<BlockedDownload>("browser-download-blocked", (e) => cb(e.payload));
}

/** the element picker of a pane ended (browser.rs `BrowserPick`): the element
 *  the person clicked (the page's own text, see lib/pick.ts), or null when
 *  they pressed Esc in the page */
export interface BrowserPick {
  label: string;
  element: PickedElement | null;
}

/** An agent's request about the in-app browser (agent_browser.rs): `open` a
 *  page (only while its session is on screen; `claim` = the one-time token
 *  the pane is created with, so only that pane becomes the agent's), `ask`
 *  whether it may use a host, `eval` whether a script (`code`) may run in its
 *  page on `host`. Notes (no answer): `owned` = the pane it asked for exists
 *  (`label`), `active` = its turn uses the pane, `took-over` = the person
 *  clicked or typed in it during the turn, `idle` = the turn ended,
 *  `released` = the pane is gone. */
export interface AgentBrowserRequest {
  req: number;
  kind: "open" | "ask" | "eval" | "owned" | "active" | "took-over" | "idle" | "released";
  session_id: string;
  url?: string;
  host?: string;
  label?: string;
  code?: string;
  claim?: string;
}

/** How the agent cursor looks in the in-app browser's page: the app's
 *  resolved theme, reduced motion, and the caption's verbs in the app's
 *  language ("Clicking · Save"). */
export interface AgentCursorLook {
  theme: "light" | "dark";
  reduce: boolean;
  click: string;
  type: string;
  press: string;
}

/** agent_browser.rs at a turn's end (or when a retry asked afresh): its
 *  script questions still on screen are closed (`reqs`), and the window
 *  drops them */
export interface AgentBrowserGone {
  kind: "gone";
  session_id: string;
  reqs: number[];
}

/** computer_use.rs asking the person (`ask`) or saying Esc stopped it (`stopped`) */
export interface ComputerUseRequest {
  req: number;
  /** ask; stopped (Esc); gone: `reqs` left the screen (the turn ended, or Esc) */
  kind: "ask" | "stopped" | "gone";
  session_id: string;
  app?: string;
  bundle?: string;
  reqs?: number[];
}

/** the picture being made in a session (image_gen.rs `Now`); no provider =
 *  none is */
export interface ImageGenNow {
  session_id: string;
  provider: Provider | null;
  label: string;
  account_hint?: string | null;
}

export function onImageGen(cb: (r: ImageGenNow) => void) {
  return listen<ImageGenNow>("image-gen", (e) => cb(e.payload));
}

/** devices.rs asking the person before an agent acts on a device: "use" =
 *  tap, swipe, type, start apps (once per device); "open" = a link (each new
 *  site); "install" = a package from this computer (each path) */
export interface DeviceAgentRequest {
  req: number;
  kind: "ask";
  session_id: string;
  platform: "ios" | "android";
  /** the device's name as it reports it */
  device: string;
  /** how it is connected (devices.rs `via`) */
  via: "simulator" | "emulator" | "usb" | "network";
  /** the simulator's UDID or the adb serial: with `via`, what tells apart
   *  two devices of one name */
  serial: string;
  action: "app" | "open" | "install" | "launch" | "touch" | "type";
  /** the whole link, package path or text typed ("" otherwise) */
  target: string;
  /** what "This session" covers for a link ("" otherwise) */
  site: string;
  /** the app started, tapped in or typed into ("" for a link or a package,
   *  or when Renviel can't tell which app is in front) */
  app: string;
  /** "This session" is offered: not for taps in a browser or an app that
   *  sends what is typed (or one Renviel can't name), which cover one turn */
  whole_session: boolean;
}

/** devices.rs at a turn's end: its questions still on screen are closed
 *  (`reqs`), and the window drops them */
export interface DeviceAgentGone {
  kind: "gone";
  session_id: string;
  reqs: number[];
}

/** devices.rs once an agent's input on a device went through (`Act`): the
 *  Device panel draws the agent cursor there and shows "Agent is using this
 *  device · Stop". x / y / to are pixels of the screen (the panel's picture). */
export interface DeviceAgentAct {
  kind: "act";
  session_id: string;
  platform: "ios" | "android";
  /** the simulator's UDID or the adb serial */
  id: string;
  /** the device's name as its question shows it */
  device: string;
  action: "tap" | "long_press" | "swipe" | "type" | "key" | "launch" | "open";
  x: number | null;
  y: number | null;
  /** a swipe's end */
  to: { x: number; y: number } | null;
  /** the text typed, the key, the app started or the site opened ("" otherwise) */
  detail: string;
}

/** devices.rs at the end of a turn whose agent acted on a device */
export interface DeviceAgentDone {
  kind: "done";
  session_id: string;
}

export type DeviceAgentEvent = DeviceAgentRequest | DeviceAgentGone | DeviceAgentAct | DeviceAgentDone;

export function onAgentDevice(cb: (r: DeviceAgentEvent) => void) {
  return listen<DeviceAgentEvent>("agent-device", (e) => cb(e.payload));
}

export function onComputerUse(cb: (r: ComputerUseRequest) => void) {
  return listen<ComputerUseRequest>("computer-use", (e) => cb(e.payload));
}

export function onAgentBrowser(cb: (r: AgentBrowserRequest | AgentBrowserGone) => void) {
  return listen<AgentBrowserRequest | AgentBrowserGone>("agent-browser", (e) => cb(e.payload));
}

/** A dev server of a session's folder (dev_servers.rs): a launch.json
 *  configuration or a package.json script, and its latest run. */
export interface DevServer {
  name: string;
  /** the command as one line */
  command: string;
  source: "renviel" | "claude" | "package";
  /** the environment its launch.json sets, shown with the command */
  env: [string, string][];
  /** the package.json script the command runs */
  script?: string | null;
  /** the folder it runs in, relative to the session's, when not that one */
  cwd?: string | null;
  /** what a start names: the hash of the command, env, script and folder shown */
  fingerprint: string;
  status: "stopped" | "starting" | "ready" | "exited" | "failed" | "stopping";
  url: string | null;
  code: number | null;
  error: string | null;
}

/** A server the session's agent started (agent_servers.rs): a process of its
 *  turn's CLI that listens on a local port. */
export interface AgentServer {
  pid: number;
  port: number;
  /** always http://localhost:<port>/ */
  url: string;
  /** the program's name */
  command: string;
}

/** a dev server started, found its address, became ready or ended */
export function onDevServers(cb: () => void) {
  return listen("dev-servers", () => cb());
}

/** The memory notes a session sees: the global ones and its project's
 *  (key, folder, notes). */
export interface MemoryView {
  global: string;
  project: [string, string, string] | null;
}

/** A note an agent proposed for the memory, waiting for the person. */
export interface MemoryProposal {
  id: string;
  /** "global" or a project key */
  key: string;
  folder: string;
  text: string;
  from_session: string;
  at: number;
}

/** notes or proposals changed (memory.rs) */
export function onMemoryChanged(cb: () => void) {
  return listen("memory-changed", () => cb());
}

/** A pull request in the inbox (pr_inbox.rs). */
export interface PrInboxRow {
  number: number;
  title: string;
  repo: string;
  author: string;
  updated_at: string;
  url: string;
  draft: boolean;
}

/** pr_inbox.rs PrHead: the fetched ref and the head commit GitHub named */
export interface PrHead {
  base: string;
  oid: string;
}

export interface PrInboxDetail {
  /** from another repository (a fork): its branch folder skips the person's
   *  `.worktreeinclude` files and setup actions until they say so */
  cross: boolean;
  number: number;
  title: string;
  body: string;
  author: string;
  state: string;
  draft: boolean;
  review_decision: string;
  head: string;
  /** the commit the head branch pointed at when this was read */
  head_oid: string;
  base: string;
  url: string;
  additions: number;
  deletions: number;
  changed_files: number;
  /** MERGEABLE | CONFLICTING | UNKNOWN */
  mergeable: string;
  /** CLEAN | BLOCKED | BEHIND | DIRTY | UNSTABLE | HAS_HOOKS | DRAFT | UNKNOWN */
  merge_state: string;
  checks: CheckRun[];
  /** gh's words when the checks couldn't be read */
  checks_error: string | null;
  diff: string;
  /** only the start of a long diff */
  diff_cut: boolean;
  /** the diff couldn't be read: gh's words */
  diff_error?: string | null;
  /** the session's folder is a checkout of its repository */
  here: boolean;
}

/** pr_inbox.rs ThreadComment */
export interface PrThreadComment {
  author: string;
  body: string;
  url: string;
  created_at: string;
  /** still in its author's review that isn't submitted: only the viewer sees it */
  pending: boolean;
}

/** pr_inbox.rs InboxThread: a review thread, resolved ones too */
export interface PrThread {
  /** GitHub's node id */
  id: string;
  path: string;
  line: number | null;
  start_line: number | null;
  resolved: boolean;
  outdated: boolean;
  comments: PrThreadComment[];
  /** every comment of the thread (more than `comments` when long) */
  total: number;
  can_reply: boolean;
  can_resolve: boolean;
  can_unresolve: boolean;
}

export interface PrThreads {
  threads: PrThread[];
  /** the pull request has more threads than were read */
  more: boolean;
}

/** An iOS simulator or an Android emulator / device (devices.rs). */
/** a window another app shows (window_capture.rs) */
export interface CaptureWindow {
  id: number;
  app: string;
  title: string;
  width: number;
  height: number;
}

/** a window snapshot saved as an attachment */
export interface Captured {
  path: string;
  app: string;
  title: string;
  /** Settings → Shortcuts "Also attach the window's text" is on: the text
   *  comes from `captureWindowText(path)`, after the picture */
  text_pending?: boolean;
  /** why that text won't come (see CapturedText) */
  text_note?: string;
}

/** A captured window's text, read after its picture (window_capture.rs). */
export interface CapturedText {
  /** the .txt next to the picture (window_text.rs) */
  text_path?: string;
  /** why it isn't there: permission | empty | none | unsupported | failed */
  text_note?: string;
}

export interface Device {
  platform: "ios" | "android";
  /** UDID, adb serial, or `avd:<name>` for an AVD not running */
  id: string;
  name: string;
  /** booted | shutdown | device | offline | unauthorized | avd */
  state: string;
  detail: string;
  /** taps, swipes and typing work (Android; iOS with idb) */
  touch: boolean;
}

/** A scheduled task an agent proposed: the person reviews it in the
 *  scheduled-task editor and saves it there (task_proposals.rs). */
export interface TaskProposal {
  id: string;
  session_id: string;
  name: string;
  prompt: string;
  /** five-field cron, local time */
  cron: string;
  mode: "readonly" | "branch";
  at: number;
}

/** A message an agent left for another session: the person decides in the
 *  receiving session whether it is sent (session_messages.rs). */
export interface SessionMessage {
  id: string;
  from: string;
  from_title: string;
  to: string;
  text: string;
  at: number;
}

/** a named profile of the in-app browser */
export interface BrowserProfile {
  id: string;
  name: string;
}

export function onBrowserPick(cb: (p: BrowserPick) => void) {
  return listen<BrowserPick>("browser-pick", (e) => cb(e.payload));
}

/** fires on login, logout and dev-account changes — payload null = signed out */
export function onAccountChanged(cb: (a: AccountInfo | null) => void) {
  return listen<AccountInfo | null>("account-changed", (e) => cb(e.payload));
}

export function onAccountError(cb: (msg: string) => void) {
  return listen<string>("account-error", (e) => cb(e.payload));
}

export async function pickDir(): Promise<string | null> {
  const r = await open({ directory: true, multiple: false });
  return typeof r === "string" ? r : null;
}

export async function pickFiles(): Promise<string[]> {
  const r = await open({ directory: false, multiple: true });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

/** native "open file" dialog for a single file → path or null */
export async function pickFile(
  filters: { name: string; extensions: string[] }[],
): Promise<string | null> {
  const r = await open({ directory: false, multiple: false, filters });
  return typeof r === "string" ? r : null;
}

/** update download progress (bytes) — total is null when unknown */
export function onUpdateProgress(cb: (p: { got: number; total: number | null }) => void) {
  return listen<{ got: number; total: number | null }>("update-progress", (e) => cb(e.payload));
}

/** Windows: `update_install` is about to run the installer, which ends the
 *  app (main.rs UPDATE_RELAUNCH_MS later); macOS never sends it */
export function onUpdateRestarting(cb: () => void) {
  return listen("update-restarting", () => cb());
}

/** native "save as" dialog → chosen path or null */
export async function pickSavePath(
  defaultName: string,
  filters: { name: string; extensions: string[] }[],
): Promise<string | null> {
  return await save({ defaultPath: defaultName, filters });
}

/** A yes / no question the person answers (components/ConfirmHost.tsx). */
export interface ConfirmRequest {
  message: string;
  title: string;
  /** what the button that says yes does; none: "Continue" */
  yes?: ConfirmYes;
  /** an agent asked (not the person's own click): Cancel starts focused and a
   *  key pressed right as it opens answers nothing (lib/early-keys.ts) */
  fromAgent?: boolean;
  /** aborted = the question is moot (its turn ended): it leaves the screen,
   *  answered no */
  signal?: AbortSignal;
  resolve: (ok: boolean) => void;
}

let confirmHost: ((req: ConfirmRequest) => void) | null = null;

/** The window's ConfirmHost takes the questions while it is mounted; returns
 *  the unregister. */
export function registerConfirmHost(host: (req: ConfirmRequest) => void): () => void {
  confirmHost = host;
  return () => {
    if (confirmHost === host) confirmHost = null;
  };
}

/** Yes / no confirmation: a dialog in the app's own look (ConfirmHost), the
 *  system's alert only where no host is mounted (owner, 2026-10-22: the
 *  system alert read as a primitive piece of UI). Resolves false if neither
 *  can be shown, so destructive callers fail safe. */
export async function confirmDialog(
  message: string,
  title = "Renviel",
  opts: { yes?: ConfirmYes; fromAgent?: boolean; signal?: AbortSignal } = {}
): Promise<boolean> {
  if (opts.signal?.aborted) return false;
  setConfirmsOpen(confirmsOpen + 1);
  try {
    const host = confirmHost;
    if (host)
      return await new Promise<boolean>((resolve) =>
        host({ message, title, yes: opts.yes, fromAgent: opts.fromAgent, signal: opts.signal, resolve })
      );
    try {
      return await ask(message, { title, kind: "warning", okLabel: confirmYes(opts.yes), cancelLabel: confirmNo(opts.yes) });
    } catch {
      return false;
    }
  } finally {
    setConfirmsOpen(confirmsOpen - 1);
  }
}

// how many confirmDialog questions wait for an answer in this window: a
// renviel:// link waits while one is up (App), so a page can't put a dialog
// over a question the person is answering
let confirmsOpen = 0;
const confirmSubs = new Set<() => void>();
function setConfirmsOpen(n: number) {
  confirmsOpen = n;
  for (const f of confirmSubs) f();
}
/** questions waiting now (useSyncExternalStore's snapshot) */
export const openConfirms = (): number => confirmsOpen;
/** told whenever a question opens or is answered; returns the unsubscribe */
export function onConfirmsChange(f: () => void): () => void {
  confirmSubs.add(f);
  return () => void confirmSubs.delete(f);
}
