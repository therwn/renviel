import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { Profile, Provider, Session } from "../api";
import { currentLang, tt } from "../i18n";
import {
  changedRanges,
  changeKey,
  CODEX_REVIEW,
  CLAUDE_REVIEW,
  parseClaudeReview,
  MAX_QUESTION_FILES,
  nativeReviewer,
  parseCodexReview,
  parseReviewReply,
  reviewerCandidates,
  reviewerName,
  reviewQuestion,
  type ParsedReview,
  type ReviewFile,
} from "./diff-review";
import type { DiffReviewApi } from "./diff-review-api";
import { addFindings, addReviewRun } from "./review";
import { sessionFiles } from "./session-history";

// Runs the diff review for App (one hook, like the workflow runner): the
// question goes out as a second opinion, the answer is read back when its
// `done` arrives and its findings land beside the person's own comments
// (lib/review.ts). Nothing is sent to the session's agent: a finding reaches
// a message only when the person picks it and adds the list to the draft.

export interface ReviewDeps {
  getSession: (sid: string) => Promise<Session | null>;
  sessionDiff: (sid: string, path: string, folder?: string | null) => Promise<string>;
  /** App's second opinion with a question; throws when it can't start.
   *  `native` = a Codex account reviews with Codex's own reviewer
   *  (`review/start`; the backend falls back to the question) */
  startSecond: (sid: string, profileId: string, question: string, native?: boolean, minor?: boolean) => Promise<void>;
  /** resolves with `done`'s ok for `key` (registered before the start) */
  waitDone: (key: string) => { promise: Promise<boolean>; cancel: () => void };
  /** epoch seconds */
  now: () => number;
  lang: () => "en" | "tr";
}

export type ReviewOutcome =
  | { kind: "findings" | "plain"; parsed: ParsedReview; reply: number }
  /** stopped, failed, or no answer came */
  | { kind: "unfinished" }
  /** the session was deleted meanwhile */
  | { kind: "gone" };

/** One review from the question to its findings: the changed files with
 *  their changed lines (each file's session_diff), the question, the second
 *  opinion and its `done`, the reply read back from the transcript (the
 *  newest second opinion since the start: one runs at a time). Throws when it
 *  couldn't start. */
export async function reviewChanges(d: ReviewDeps, session: Session, reviewer: Profile, minor = false): Promise<ReviewOutcome> {
  const files = sessionFiles(session);
  if (!files.length) throw new Error(tt("dr.nothing"));
  const diffs = await Promise.all(
    files
      .slice(0, MAX_QUESTION_FILES)
      .map((f) => (f.status === "D" ? Promise.resolve("") : d.sessionDiff(session.id, f.path, f.folder).catch(() => "")))
  );
  const list: ReviewFile[] = files.map((f, i) => ({
    path: changeKey(f),
    status: f.status,
    added: f.added,
    removed: f.removed,
    ranges: diffs[i] ? changedRanges(diffs[i]) : [],
  }));
  const since = d.now();
  // registered before the start: a fast refusal's `done` can't be missed
  const done = d.waitDone(`${session.id}::second`);
  try {
    await d.startSecond(session.id, reviewer.id, reviewQuestion(list, d.lang()), nativeReviewer(reviewer), minor);
  } catch (e) {
    done.cancel();
    throw e;
  }
  const ok = await done.promise;
  const s = await d.getSession(session.id);
  if (!s) return { kind: "gone" };
  const reply = [...s.messages].reverse().find((m) => m.role === "agent" && m.kind === "second" && m.ts >= since);
  // a stopped or failed review keeps what it wrote as a plain second opinion
  if (!ok || !reply?.text.trim()) return { kind: "unfinished" };
  const extra = [...new Set([...files.flatMap((f) => (f.folder ? [f.folder] : [])), ...(s.extra_dirs ?? [])])];
  const roots = { workdir: s.workdir, extra };
  // Codex's own reviewer answers in its rendered format; a fallback to the
  // question (an older codex, no git folder) answers like any reviewer
  const parsed =
    reply.detail === CODEX_REVIEW
      ? parseCodexReview(reply.text, roots)
      : reply.detail === CLAUDE_REVIEW ? parseClaudeReview(reply.text, roots) : parseReviewReply(reply.text, roots);
  return { kind: parsed.json ? "findings" : "plain", parsed, reply: reply.ts };
}

const runId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** what one review's outcome leaves behind: findings, the run record under
 *  its card, and the toast's words (null = say nothing) */
export function settleReview(sid: string, reviewer: Profile, out: ReviewOutcome): { text: string; found: number } | null {
  if (out.kind === "gone") return null;
  const name = reviewerName(reviewer);
  if (out.kind === "unfinished") return { text: tt("dr.unfinished"), found: 0 };
  const id = runId();
  const who = { id, profile: reviewer.id, provider: reviewer.provider, reviewer: name };
  if (out.kind === "findings") addFindings(sid, who, out.parsed.findings);
  const n = out.parsed.findings.length;
  addReviewRun(sid, { ...who, reply: out.reply, status: out.kind, count: n, dropped: out.parsed.dropped });
  const text =
    out.kind === "plain"
      ? tt("dr.done.plain", { reviewer: name })
      : n === 0
        ? tt("dr.done.none", { reviewer: name })
        : n === 1
          ? tt("dr.done.foundOne", { reviewer: name })
          : tt("dr.done.found", { reviewer: name, n });
  return { text, found: n };
}

export interface DiffReviewHost {
  profiles: Profile[];
  /** App's second opinions on the wire, per session (one at a time) */
  seconds: Record<string, unknown>;
  startSecond: ReviewDeps["startSecond"];
  waitDone: ReviewDeps["waitDone"];
  getSession: ReviewDeps["getSession"];
  sessionDiff: ReviewDeps["sessionDiff"];
  stopSecond: (sid: string) => void;
  /** the Changes panel on that session */
  show: (sid: string) => void;
  /** the review couldn't start (a folder not trusted, the account refused…) */
  onStartError: (sid: string, e: unknown) => void;
}

/** App's side of the diff review: the context the Changes panel and the
 *  second-opinion card read (lib/diff-review-api.ts). */
export function useDiffReview(host: DiffReviewHost): DiffReviewApi {
  const hostRef = useRef(host);
  hostRef.current = host;
  const [running, setRunning] = useState<Record<string, { provider: Provider; reviewer: string }>>({});
  const runningRef = useRef(new Set<string>());
  // reviews the person stopped: no "didn't finish" toast for those
  const stopped = useRef(new Set<string>());

  const start = useCallback((session: Session, profileId: string, minor?: boolean) => {
    const h = hostRef.current;
    const reviewer = h.profiles.find((p) => p.id === profileId);
    const sid = session.id;
    if (!reviewer || runningRef.current.has(sid)) return;
    runningRef.current.add(sid);
    stopped.current.delete(sid);
    setRunning((r) => ({ ...r, [sid]: { provider: reviewer.provider, reviewer: reviewerName(reviewer) } }));
    const deps: ReviewDeps = {
      getSession: (id) => hostRef.current.getSession(id),
      sessionDiff: (id, path, folder) => hostRef.current.sessionDiff(id, path, folder),
      startSecond: (id, pid, q, native, m) => hostRef.current.startSecond(id, pid, q, native, m),
      waitDone: (key) => hostRef.current.waitDone(key),
      now: () => Math.floor(Date.now() / 1000),
      lang: currentLang,
    };
    void reviewChanges(deps, session, reviewer, minor)
      .then(
        (out) => {
          const said = settleReview(sid, reviewer, out);
          if (!said || (out.kind === "unfinished" && stopped.current.has(sid))) return;
          if (!said.found) toast.info(said.text);
          else
            toast.success(said.text, {
              action: { label: tt("dr.done.show"), onClick: () => hostRef.current.show(sid) },
            });
        },
        (e) => hostRef.current.onStartError(sid, e)
      )
      .finally(() => {
        runningRef.current.delete(sid);
        setRunning(({ [sid]: _done, ...rest }) => rest);
      });
  }, []);

  const stop = useCallback((sid: string) => {
    stopped.current.add(sid);
    hostRef.current.stopSecond(sid);
  }, []);
  // stable, so the chat's cards don't redraw when a review starts or ends
  const show = useCallback((sid: string) => hostRef.current.show(sid), []);

  const { profiles, seconds } = host;
  return useMemo<DiffReviewApi>(
    () => ({
      candidates: (session) => reviewerCandidates(profiles, session),
      running: (sid) => running[sid] ?? null,
      secondBusy: (sid) => sid in seconds,
      start,
      stop,
      show,
    }),
    [profiles, seconds, running, start, stop, show]
  );
}
