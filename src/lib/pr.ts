import { clockText, unit } from "./locale-number";
import { stripInvisible } from "./untrusted";
import { ghErrorCode, isGitlabError } from "../api";
import type { CheckRun, FailedCheck, PrDetail, PrPanelData, PrPanelStatus, ReviewFeedback } from "../api";
import { tt, type I18nKey } from "../i18n";
import { mentionToken } from "./mention";
import { repoFile } from "./multi-repo";

// The pull-request section of Source Control (PrPanel.tsx) as pure rules:
// how checks group and age, when the panel reads again by itself, what a
// merge should warn about, and the two prompts that go into the composer —
// failing checks and review comments. Nothing here sends anything: the
// prompts are appended to the draft and the person sends them (like
// lib/review.ts reviewPrompt).

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/* ------------------------------------------------------------ checks */

export type CheckGroup = "fail" | "pending" | "pass" | "other";

export const checkGroup = (c: CheckRun): CheckGroup =>
  c.bucket === "fail" ? "fail" : c.bucket === "pending" ? "pending" : c.bucket === "pass" ? "pass" : "other";

export type GroupedChecks = Record<CheckGroup, CheckRun[]>;

/** The checks by group (skipped and cancelled ones together), each group by
 *  workflow then name. */
export function groupChecks(checks: CheckRun[]): GroupedChecks {
  const out: GroupedChecks = { fail: [], pending: [], pass: [], other: [] };
  for (const c of checks) out[checkGroup(c)].push(c);
  for (const list of Object.values(out)) {
    list.sort((a, b) => a.workflow.localeCompare(b.workflow) || a.name.localeCompare(b.name));
  }
  return out;
}

/** How long a check ran (ms): start to end, or start to `now` while it is
 *  still going; null when it hasn't started. */
export function checkDuration(c: CheckRun, now = Date.now()): number | null {
  const start = c.started_at ? Date.parse(c.started_at) : NaN;
  if (!Number.isFinite(start)) return null;
  const end = c.completed_at ? Date.parse(c.completed_at) : c.bucket === "pending" ? now : NaN;
  if (!Number.isFinite(end) || end < start) return null;
  return end - start;
}

/** 45s · 1m 12s · 1h 03m */
export function fmtCheckDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  if (m < 60) return clockText(s);
  return `${Math.floor(m / 60)}${unit("h")} ${String(m % 60).padStart(2, "0")}${unit("m")}`;
}

/** how often the panel reads the pull request again while checks run */
export const POLL_MS = 45_000;

/** after a push or a new pull request GitHub takes some seconds to list the
 *  checks: until SETTLE_MS have passed, none listed is not "no checks" */
export const SETTLE_MS = 60_000;
export const SETTLE_POLL_MS = 10_000;

/** The panel reads the pull request again by itself only while it is on
 *  screen (its tab shown, the window visible) and something is still to come:
 *  a check that runs, checks not listed yet (`settling`), or an answer the
 *  last read didn't get (`unread`). Every read is a few GitHub requests, and
 *  nothing changes once all have finished. */
export function shouldPoll(s: { visible: boolean; windowVisible: boolean; pending: number; loading: boolean; settling?: boolean; unread?: boolean }): boolean {
  return s.visible && s.windowVisible && (s.pending > 0 || !!s.settling || !!s.unread) && !s.loading;
}

/** What the panel shows after a read: one that failed says so on what was
 *  known before, for the same branch (`prev`), instead of taking it away. */
export function keepKnown(prev: PrPanelData | null, next: PrPanelData): PrPanelData {
  if (!next.pr) return next.status === "error" && prev?.pr ? { ...prev, message: next.message ?? "" } : next;
  if (next.message != null && !next.checks.length && prev?.pr?.head_oid === next.pr.head_oid) return { ...next, checks: prev.checks };
  return next;
}

/* -------------------------------------------------- the PR's own state */

export type Tone = "ok" | "bad" | "warn" | "muted";
/** what the words below need of a pull request (the inbox's has it too) */
type PrState = Pick<PrDetail, "state" | "draft" | "review_decision" | "mergeable" | "merge_state" | "base">;

export function prStateBadge(pr: Pick<PrState, "state" | "draft">): { key: I18nKey; tone: Tone } {
  if (pr.state === "MERGED") return { key: "ws.pr.state.merged", tone: "muted" };
  if (pr.state === "CLOSED") return { key: "ws.pr.state.closed", tone: "muted" };
  return pr.draft ? { key: "ws.pr.state.draft", tone: "muted" } : { key: "ws.pr.state.open", tone: "ok" };
}

export function reviewBadge(pr: Pick<PrState, "review_decision">): { key: I18nKey; tone: Tone } | null {
  switch (pr.review_decision) {
    case "APPROVED":
      return { key: "ws.pr.review.approved", tone: "ok" };
    case "CHANGES_REQUESTED":
      return { key: "ws.pr.review.changes", tone: "bad" };
    case "REVIEW_REQUIRED":
      return { key: "ws.pr.review.required", tone: "warn" };
    default:
      return null;
  }
}

/** What GitHub says about merging this one (an open pull request only). */
export function mergeBadge(pr: Pick<PrState, "state" | "mergeable" | "merge_state">): { key: I18nKey; tone: Tone } | null {
  if (pr.state !== "OPEN") return null;
  if (pr.mergeable === "CONFLICTING" || pr.merge_state === "DIRTY") return { key: "ws.pr.mergeable.conflicts", tone: "bad" };
  switch (pr.merge_state) {
    case "BEHIND":
      return { key: "ws.pr.mergeable.behind", tone: "warn" };
    case "BLOCKED":
      return { key: "ws.pr.mergeable.blocked", tone: "warn" };
    case "UNSTABLE":
      return { key: "ws.pr.mergeable.unstable", tone: "warn" };
    case "CLEAN":
    case "HAS_HOOKS":
      return { key: "ws.pr.mergeable.clean", tone: "ok" };
    default:
      return null;
  }
}

/** GitHub says its checks aren't all passing, and none of those read here
 *  fails or runs: one was cancelled, or they couldn't be read. (Not by GitHub's
 *  word alone: a check may finish between that read and the checks'.) */
export function unstable(pr: Pick<PrState, "merge_state">, checks: CheckRun[]): boolean {
  if (pr.merge_state !== "UNSTABLE") return false;
  const g = groupChecks(checks);
  return !g.fail.length && !g.pending.length && (!checks.length || checks.some((c) => c.bucket === "cancel"));
}

/** The pull request in a few words, for its folded line: what stands in the way
 *  first (a failing check, conflicts, changes asked for), then what still
 *  runs, then what it waits for (a review, its branch, the branch rules), else
 *  that the checks passed or simply its state. */
export function prSummary(pr: PrState, checks: CheckRun[]): { key: I18nKey; vars?: Record<string, string | number>; tone: Tone; busy?: boolean } {
  if (pr.state !== "OPEN") return prStateBadge(pr);
  const g = groupChecks(checks);
  if (g.fail.length) return { key: g.fail.length === 1 ? "ws.pr.sum.failOne" : "ws.pr.sum.fail", vars: { n: g.fail.length }, tone: "bad" };
  if (mergeBadge(pr)?.tone === "bad") return { key: "ws.pr.sum.conflicts", vars: { base: pr.base }, tone: "bad" };
  if (pr.review_decision === "CHANGES_REQUESTED") return { key: "ws.pr.sum.changes", tone: "bad" };
  if (g.pending.length) return { key: g.pending.length === 1 ? "ws.pr.sum.pendingOne" : "ws.pr.sum.pending", vars: { n: g.pending.length }, tone: "warn", busy: true };
  if (pr.draft) return prStateBadge(pr);
  if (pr.review_decision === "REVIEW_REQUIRED") return { key: "ws.pr.sum.review", tone: "warn" };
  if (pr.merge_state === "BEHIND") return { key: "ws.pr.sum.behind", vars: { base: pr.base }, tone: "warn" };
  if (pr.merge_state === "BLOCKED") return { key: "ws.pr.sum.blocked", tone: "warn" };
  if (unstable(pr, checks)) return { key: "ws.pr.sum.unstable", tone: "warn" };
  return g.pass.length ? { key: "ws.pr.sum.pass", tone: "ok" } : prStateBadge(pr);
}

/** Why "Merge…" can't be pressed at all, in words (else null): a turn is
 *  still writing, the pull request isn't open, or it is a draft. */
export function mergeBlock(pr: PrDetail, running: boolean, tr: Tr = tt): string | null {
  if (running) return tr("ws.pr.merge.busy");
  if (pr.state !== "OPEN") return tr("ws.pr.merge.closed", { state: tr(prStateBadge(pr).key) });
  if (pr.draft) return tr("ws.pr.merge.draft");
  return null;
}

/** What the merge dialog warns about — it still lets the person try: GitHub's
 *  own rules decide, and a merge they refuse comes back as gh's error. */
export function mergeWarnings(pr: PrDetail, checks: CheckRun[]): { key: I18nKey; vars?: Record<string, string | number> }[] {
  const g = groupChecks(checks);
  const out: { key: I18nKey; vars?: Record<string, string | number> }[] = [];
  if (g.fail.length) out.push({ key: "ws.pr.merge.warn.failing", vars: { n: g.fail.length } });
  if (g.pending.length) out.push({ key: "ws.pr.merge.warn.pending", vars: { n: g.pending.length } });
  if (unstable(pr, checks)) out.push({ key: "ws.pr.merge.warn.unstable" });
  if (pr.review_decision === "CHANGES_REQUESTED") out.push({ key: "ws.pr.merge.warn.changes" });
  if (pr.mergeable === "CONFLICTING" || pr.merge_state === "DIRTY") {
    out.push({ key: "ws.pr.merge.warn.conflicts", vars: { base: pr.base } });
  }
  return out;
}

/* ---------------------------------------------------------- errors */

const ERR_KEY: Record<string, I18nKey> = {
  missing: "ws.pr.err.missing",
  unauthenticated: "ws.pr.err.unauthenticated",
  "not-github": "ws.pr.err.notGithub",
  "no-pr": "ws.pr.err.noPr",
};

/** A github command's failure in words: a known `gh:<code>` is translated,
 *  anything else is gh's own text. */
const GL_ERR_KEY: Record<string, I18nKey> = {
  missing: "ws.gl.err.missing",
  unauthenticated: "ws.gl.err.unauthenticated",
  "not-github": "ws.gl.err.notGitlab",
  "no-pr": "ws.gl.err.noMr",
};

export function ghErrorText(e: unknown, tr: Tr = tt): string {
  const code = ghErrorCode(e);
  if (!code) return String(e).replace(/^Error:\s*/, "");
  return tr((isGitlabError(e) ? GL_ERR_KEY : ERR_KEY)[code]);
}

/** The line the panel shows instead of a pull request — null = nothing to
 *  say (a branch without a PR already has the "Pull request" button, and a
 *  repository that isn't on GitHub has no section at all). */
export function panelHint(status: PrPanelStatus, message: string | null, forge: "github" | "gitlab" = "github"): { key: I18nKey; vars?: Record<string, string> } | null {
  const gl = forge === "gitlab";
  switch (status) {
    case "missing":
      return { key: gl ? "ws.gl.hint.missing" : "ws.pr.hint.missing" };
    case "unauthenticated":
      return { key: gl ? "ws.gl.hint.unauthenticated" : "ws.pr.hint.unauthenticated" };
    case "error":
      return { key: "ws.pr.hint.error", vars: { error: message ?? "" } };
    default:
      return null;
  }
}

/* --------------------------------------------------------- prompts */

/** A code fence that the text can't close early. */
export function fenced(text: string, lang = ""): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
}

/** every line after the first indented by `pad` (a list item's body) */
function indent(text: string, pad: string): string {
  return stripInvisible(text).trim().split("\n").join(`\n${pad}`);
}

const NOTE_KEY: Record<string, I18nKey> = {
  external: "ws.pr.prompt.note.external",
  "same-run": "ws.pr.prompt.note.sameRun",
  budget: "ws.pr.prompt.note.budget",
  time: "ws.pr.prompt.note.time",
};

/** One request out of the failing checks: each with its link and the end of
 *  its log (what the run printed up to the failing step), or why there is
 *  no log. */
export function failingChecksPrompt(pr: Pick<PrDetail, "number">, failed: FailedCheck[], tr: Tr = tt): string {
  // names, workflows, links, logs and descriptions are written by whoever
  // owns the workflow: nothing a person can't see reaches the draft
  const items = failed.map((f, i) => {
    const workflow = stripInvisible(f.workflow);
    const link = stripInvisible(f.link);
    const head = `${i + 1}. ${stripInvisible(f.name)}${workflow ? ` (${workflow})` : ""}${link ? ` — ${link}` : ""}`;
    if (f.log) return `${head}\n${fenced(stripInvisible(f.log))}`;
    // a reason we know is translated; anything else is gh's own words
    const why = f.note ? (NOTE_KEY[f.note] ? tr(NOTE_KEY[f.note]) : stripInvisible(f.note)) : stripInvisible(f.description);
    return why ? `${head}\n   ${tr("ws.pr.prompt.checks.noLog", { why })}` : head;
  });
  return `${tr("ws.pr.prompt.checks.head", { n: pr.number })}\n\n${items.join("\n\n")}`;
}

/** A review path as the session's folder sees it: when the session works in a
 *  sub-folder of the repository, a path under it loses that prefix (a
 *  mention resolves inside the session's folder). */
export function pathInSession(path: string, root: string | null, workdir: string): string {
  if (!root) return path;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = norm(root);
  const w = norm(workdir);
  if (w.length > r.length && w.startsWith(`${r}/`)) {
    const prefix = `${w.slice(r.length + 1)}/`;
    if (path.startsWith(prefix)) return path.slice(prefix.length);
  }
  return path;
}

/** One request out of the open review threads and the reviewers' own texts,
 *  thread by thread as `@path (line N): comment` (lib/review.ts reviewPrompt's
 *  style: the file as an @mention the runner resolves, a numbered list).
 *  `outside` = the repository is one of the session's extra folders: its files
 *  go by their absolute path (lib/multi-repo.ts repoFile). */
export function reviewFeedbackPrompt(
  pr: Pick<PrDetail, "number">,
  fb: ReviewFeedback,
  where: { root: string | null; workdir: string; outside?: boolean },
  tr: Tr = tt
): string {
  const parts: string[] = [tr("ws.pr.prompt.review.head", { n: pr.number })];
  const threads = fb.threads.map((t, i) => {
    const file = where.outside && where.root ? repoFile(where.root, t.path) : pathInSession(t.path, where.root, where.workdir);
    const path = mentionToken(stripInvisible(file));
    const at =
      t.line == null
        ? ""
        : t.start_line != null && t.start_line < t.line
          ? ` (${tr("ws.pr.prompt.lines", { from: t.start_line, to: t.line })})`
          : ` (${tr("ws.pr.prompt.line", { n: t.line })})`;
    const replies = t.replies
      .map((r) => `\n   ${tr("ws.pr.prompt.reply", { author: stripInvisible(r.author) })} ${indent(r.body, "     ")}`)
      .join("");
    return `${i + 1}. ${path}${at}: ${indent(t.body, "   ")}${replies}`;
  });
  if (threads.length) parts.push(threads.join("\n\n"));
  if (fb.reviews.length) {
    const word = (state: string) => tr(state === "CHANGES_REQUESTED" ? "ws.pr.prompt.stateChanges" : "ws.pr.prompt.stateComment");
    parts.push(
      `${tr("ws.pr.prompt.reviews")}\n${fb.reviews.map((r) => `- ${stripInvisible(r.author)} (${word(r.state)}): ${indent(r.body, "  ")}`).join("\n")}`
    );
  }
  return parts.join("\n\n");
}
