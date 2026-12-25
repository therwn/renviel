// Review threads in the pull-request inbox (components/PrInboxThreads.tsx,
// backend pr_inbox.rs): where a thread sits, what a failed write says, and
// the confirm line a write waits for. Replying and resolving are the
// person's own clicks; no agent tool reaches them.
import { tt } from "../i18n";
import { ghErrorText } from "./pr";
import type { PrThread } from "../api";

/** `path:line`, `path:start–line` for a range, the bare path without a line */
export function threadPlace(t: Pick<PrThread, "path" | "line" | "start_line">): string {
  if (t.line == null) return t.path;
  if (t.start_line != null && t.start_line !== t.line) return `${t.path}:${t.start_line}–${t.line}`;
  return `${t.path}:${t.line}`;
}

/** open threads (not resolved) */
export function openCount(threads: readonly PrThread[]): number {
  return threads.filter((t) => !t.resolved).length;
}

/** A failed read or write in words: the thread check's own code, else the
 *  usual gh text (`gh:<code>` translated, gh's own words otherwise). */
export function threadErrorText(e: unknown): string {
  const s = String(e);
  if (s.includes("pr:thread-elsewhere")) return tt("pri.thread.elsewhere");
  if (replyPending(s)) return tt("pri.thread.pending");
  return ghErrorText(s);
}

/** The reply was written into the person's own pending review on GitHub:
 *  saved there, but nobody else sees it until that review is submitted. Not
 *  "sent", and not to be sent again (it would be there twice). */
export function replyPending(e: unknown): boolean {
  return String(e).includes("pr:reply-pending");
}

export type ThreadWrite = "reply" | "resolve" | "unresolve";

/** The confirm dialog's line for a write, naming the repository and number */
export function threadConfirm(what: ThreadWrite, repo: string, n: number): string {
  const key = what === "reply" ? "pri.thread.confirmReply" : what === "resolve" ? "pri.thread.confirmResolve" : "pri.thread.confirmUnresolve";
  return tt(key, { repo, n });
}
