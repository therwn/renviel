import { stripInvisible } from "./untrusted";
import { ISSUE_BODY_MAX, ISSUE_COMMENTS_MAX, ISSUE_COMMENT_MAX } from "./issues";
import type { LinearDetail } from "../api";
import { tt, type I18nKey } from "../i18n";

// Linear issues → the composer (LinearDialog.tsx over linear.rs): the prompt an
// issue becomes and how a failed call reads. Nothing here sends anything: the
// prompt goes into the message for the person to read and send. The issue text
// is third-party text, so it loses invisible characters like a GitHub issue's.

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

function cap(text: string, max: number): { text: string; cut: boolean } {
  const t = stripInvisible(text).trim();
  if (t.length <= max) return { text: t, cut: false };
  return { text: `${t.slice(0, max).trimEnd()}…`, cut: true };
}

const indent = (text: string, pad: string) => stripInvisible(text).split("\n").join(`\n${pad}`);

/** "Work on Linear issue ENG-123: title", its address, status / priority /
 *  labels, the text (cut like a GitHub issue's) and the newest few comments. */
export function linearPrompt(i: LinearDetail, tr: Tr = tt): string {
  const parts: string[] = [];
  const head = [
    tr("ws.linear.prompt.head", { id: stripInvisible(i.identifier), title: stripInvisible(i.title) }),
    stripInvisible(i.url),
  ];
  head.push(tr("ws.linear.prompt.meta", { state: stripInvisible(i.state), priority: stripInvisible(i.priority || "") || "—" }));
  if (i.labels.length) head.push(tr("ws.issue.prompt.labels", { labels: i.labels.map(stripInvisible).join(", ") }));
  parts.push(head.join("\n"));
  const body = cap(i.description, ISSUE_BODY_MAX);
  if (body.text) parts.push(body.cut ? `${body.text}\n${tr("ws.issue.prompt.cut", { n: ISSUE_BODY_MAX })}` : body.text);
  const comments = i.comments
    .map((c) => ({ author: stripInvisible(c.author), body: cap(c.body, ISSUE_COMMENT_MAX).text }))
    .filter((c) => c.body)
    .slice(-ISSUE_COMMENTS_MAX);
  if (comments.length) {
    parts.push(`${tr("ws.issue.prompt.comments")}\n${comments.map((c) => `- ${c.author}: ${indent(c.body, "  ")}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

/** the part after `linear:` of a rejected command, or null */
export function linearErrorCode(e: unknown): string | null {
  const m = /linear:([^\n]*)/.exec(String(e));
  return m ? m[1].trim() : null;
}

/** a failed Linear call in the person's words */
export function linearErrorText(e: unknown, tr: Tr = tt): string {
  const code = linearErrorCode(e);
  if (code === null) return String(e).replace(/^Error:\s*/, "");
  if (code === "no-key") return tr("ws.linear.err.noKey");
  if (code === "rejected") return tr("ws.linear.err.rejected");
  if (code === "rate-limited") return tr("ws.linear.err.rate");
  if (code === "key-format") return tr("ws.linear.err.format");
  if (code.startsWith("unreachable:")) return tr("ws.linear.err.unreachable", { error: code.slice("unreachable:".length) });
  if (code.startsWith("http:")) return tr("ws.linear.err.http", { code: code.slice("http:".length) });
  return code;
}

/** does the failure mean the saved key is no good (ask for a new one)? */
export const linearKeyBad = (e: unknown): boolean => ["no-key", "rejected"].includes(linearErrorCode(e) ?? "");
