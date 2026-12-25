import { stripInvisible } from "./untrusted";
import type { IssueDetail, IssueForge, IssueRow } from "../api";
import { tt, type I18nKey } from "../i18n";

// GitHub and GitLab issues → sessions (IssuesDialog.tsx over github.rs /
// gitlab.rs): the prompt an issue becomes, the branch and title of a session
// started from one, and how old an issue reads. Nothing here sends anything:
// the prompt goes into the composer (or into the new session's saved draft)
// for the person to read and send.

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** the issue text that goes into the prompt, in characters */
export const ISSUE_BODY_MAX = 6000;
/** comments that go along (the newest) and what each keeps */
export const ISSUE_COMMENTS_MAX = 3;
export const ISSUE_COMMENT_MAX = 600;

function cap(text: string, max: number): { text: string; cut: boolean } {
  const t = stripInvisible(text).trim();
  if (t.length <= max) return { text: t, cut: false };
  return { text: `${t.slice(0, max).trimEnd()}…`, cut: true };
}

/** a list item's body: every line after the first indented by `pad` */
const indent = (text: string, pad: string) => stripInvisible(text).split("\n").join(`\n${pad}`);

/** The forge's name as people write it (a brand: the same in every language). */
export function forgeName(f: IssueForge | undefined): string {
  return f === "gitlab" ? "GitLab" : "GitHub";
}

/** The issues' forge. `host` is the folder's origin as GitInfo names it
 *  (`gitops::info`, the same test the backend's `on_gitlab` makes before it
 *  lists GitLab's issues), so an empty list, a failed one or one still loading
 *  knows it too; without it (not read yet, or unreadable) the rows the backend
 *  answered say it (one repository's, so they agree), and no rows = GitHub. */
export function issuesForge(rows: readonly IssueRow[] | null, host?: string | null): IssueForge {
  return host === "gitlab" || rows?.some((r) => r.forge === "gitlab") ? "gitlab" : "github";
}

/** Whether ticked issues can go to the issue queue: it reads them through
 *  `gh` (issue_queue.rs), so GitHub's only. */
export const queueable = (f: IssueForge) => f === "github";

/** The request an issue makes: "Work on GitHub issue #N: title" (GitLab for
 *  a GitLab issue), its address, its labels, the text (cut at `ISSUE_BODY_MAX`, with a note and the link to
 *  read the rest) and the newest few comments — what the thread has settled
 *  since the first post is often what the work is. */
export function issuePrompt(i: IssueDetail, tr: Tr = tt): string {
  const parts: string[] = [];
  // every field is somebody else's text: title, labels and authors too
  const head = [tr("ws.issue.prompt.head", { forge: forgeName(i.forge), n: i.number, title: stripInvisible(i.title) }), stripInvisible(i.url)];
  if (i.labels.length) head.push(tr("ws.issue.prompt.labels", { labels: i.labels.map(stripInvisible).join(", ") }));
  parts.push(head.join("\n"));
  const body = cap(i.body, ISSUE_BODY_MAX);
  if (body.text) parts.push(body.cut ? `${body.text}\n${tr("ws.issue.prompt.cut", { n: ISSUE_BODY_MAX })}` : body.text);
  const comments = i.comments
    .map((c) => ({ author: stripInvisible(c.author), body: cap(c.body, ISSUE_COMMENT_MAX).text }))
    .filter((c) => c.body)
    .slice(-ISSUE_COMMENTS_MAX);
  if (comments.length) {
    parts.push(
      `${tr("ws.issue.prompt.comments")}\n${comments.map((c) => `- ${c.author}: ${indent(c.body, "  ")}`).join("\n")}`
    );
  }
  return parts.join("\n\n");
}

/** What a session started from an issue is called: `#N title`. */
export function issueSessionTitle(number: number, title: string): string {
  const t = `#${number} ${stripInvisible(title).replace(/\s+/g, " ").trim()}`;
  return t.length > 80 ? `${t.slice(0, 79).trimEnd()}…` : t;
}

/** The stem of the branch (`renviel/<stem>`) an issue starts on. The backend
 *  makes it branch-safe (`gitops::slug`: ASCII letters, digits and dashes, at
 *  most 40 characters) — an all-symbol title just leaves `issue-<n>`. */
export function issueBranchName(number: number, title: string): string {
  return `issue-${number} ${title}`;
}

/** How long ago `iso` was, as the unit and a negative count `Intl.
 *  RelativeTimeFormat` takes (−3 days); null when it isn't a date. */
export function agoParts(iso: string, now = Date.now()): { n: number; unit: "minute" | "hour" | "day" | "month" | "year" } | null {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const min = Math.max(0, Math.round((now - at) / 60_000));
  // (0 stays 0, not -0)
  const ago = (n: number) => (n === 0 ? 0 : -n);
  if (min < 60) return { n: ago(min), unit: "minute" };
  if (min < 60 * 24) return { n: ago(Math.round(min / 60)), unit: "hour" };
  const days = Math.round(min / (60 * 24));
  if (days < 30) return { n: ago(days), unit: "day" };
  if (days < 365) return { n: ago(Math.round(days / 30)), unit: "month" };
  return { n: ago(Math.round(days / 365)), unit: "year" };
}

/** "3 days ago" / "3 gün önce" in the UI language. */
export function agoText(iso: string, lang: string, now = Date.now()): string {
  const p = agoParts(iso, now);
  if (!p) return "";
  try {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "short" }).format(p.n, p.unit);
  } catch {
    return "";
  }
}
