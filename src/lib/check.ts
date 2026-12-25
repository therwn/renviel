import type { ChatMsg, CheckResult, ProjectCheck, Session } from "../api";
import type { I18nKey } from "../i18n";

// The verification gate, pure side: which check belongs to a session, how a
// result reads, and the message that hands a failure back to the agent. The
// runner is src-tauri/src/check.rs (a command Renviel runs after the turn; its
// exit code decides, not the model). Everything here is DOM-free and tested.

type T = (k: I18nKey, v?: Record<string, string | number>) => string;

/** the folder a session's check is filed under: its own `workdir`, or for a
 *  session on its own branch the folder it started in (`worktree.origin`, else
 *  the repository) — a check set on the main checkout also serves its branch
 *  sessions. Mirror of check.rs `repo_key`. */
export function checkKey(s: Pick<Session, "workdir" | "worktree">): string {
  const w = s.worktree;
  return w ? (w.origin ?? w.repo) : s.workdir;
}

const windowsLike = (p: string) => p.startsWith("\\\\") || /^[A-Za-z]:/.test(p);

/** A path as it is compared: no trailing separators, and a Windows path
 *  ignores case and the kind of slash. Mirror of check.rs `norm_path`. */
export function normPath(p: string): string {
  const t = p.trim();
  let s = t.replace(/[\\/]+$/, "");
  if (!s && t) s = t[0];
  return windowsLike(s) ? s.replaceAll("/", "\\").toLowerCase() : s;
}

/** the check filed under `key` — the same folder spelled another way counts */
export function findCheck(checks: Record<string, ProjectCheck> | null | undefined, key: string): ProjectCheck | null {
  if (!checks) return null;
  const hit = checks[key] ?? Object.entries(checks).find(([k]) => normPath(k) === normPath(key))?.[1];
  return hit && hit.command.trim() ? hit : null;
}

/** `checks` with `key`'s entry set (or, with null, removed) — any other
 *  spelling of the same folder goes, so the folder keeps one entry */
export function withCheck(
  checks: Record<string, ProjectCheck> | null | undefined,
  key: string,
  check: ProjectCheck | null,
): Record<string, ProjectCheck> {
  const want = normPath(key);
  const next = Object.fromEntries(Object.entries(checks ?? {}).filter(([k]) => normPath(k) !== want));
  if (check && check.command.trim()) next[key] = { command: check.command.trim(), auto: !!check.auto };
  return next;
}

export type CheckState = "passed" | "failed" | "timeout" | "error" | "skipped";

/** how a result ended: it was not run (the mode asks before each action), it ran
 *  out of time, it never started, it passed or it failed */
export function checkState(r: Pick<CheckResult, "ok" | "timed_out" | "error" | "skipped">): CheckState {
  if (r.skipped) return "skipped";
  if (r.timed_out) return "timeout";
  if (r.error) return "error";
  return r.ok ? "passed" : "failed";
}

/** "12s" / "1m 5s" (the turn footer's own words) */
export function fmtCheckTime(ms: number, t: T): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? t("chat.turn.sec", { n: s }) : t("chat.turn.min", { m: Math.floor(s / 60), s: s % 60 });
}

/** the chip's words: "Check passed · 12s", "Check failed (exit 1)", "Check timed out" */
export function checkLabel(r: CheckResult, t: T): string {
  switch (checkState(r)) {
    case "passed":
      return t("check.passed", { time: fmtCheckTime(r.ms, t) });
    case "timeout":
      return t("check.timedOut");
    case "error":
      return t("check.couldNotStart");
    case "skipped":
      return t("check.skipped");
    default:
      return r.code == null ? t("check.failedNoCode") : t("check.failed", { code: r.code });
  }
}

/** the session's latest turn: the last message that carries a summary and is
 *  not a second opinion's (-1 = none yet) */
export function latestTurnIndex(messages: ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.turn && !(m.role === "agent" && m.kind === "second")) return i;
  }
  return -1;
}

/** what the check said after the session's latest turn */
export function latestCheck(messages: ChatMsg[]): CheckResult | null {
  const i = latestTurnIndex(messages);
  return i >= 0 ? (messages[i].turn?.check ?? null) : null;
}

/** the end of the output from a line start, at most `max` characters */
export function tailForAgent(tail: string, max = 6000): string {
  const text = tail.trim();
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  const nl = cut.indexOf("\n");
  // a cut inside a line: start at the next one (a single huge line keeps its end)
  return nl >= 0 && text[text.length - max - 1] !== "\n" ? cut.slice(nl + 1) : cut;
}

/** What goes to the agent when its work failed the check, in the UI language:
 *  the command, how it ended, the end of the output and what happens next.
 *  The person sends it ("Send to the agent" only fills the composer); a goal
 *  loop sends it itself, with `marker` ("Goal loop · attempt 2/5") on a line of its own. */
export function checkFailureMessage(r: CheckResult, t: T, marker?: string): string {
  const head =
    checkState(r) === "timeout"
      ? t("check.msg.timedOut", { cmd: r.command, time: fmtCheckTime(r.ms, t) })
      : r.code == null
        ? t("check.msg.failedNoCode", { cmd: r.command })
        : t("check.msg.failed", { cmd: r.command, code: r.code });
  const tail = tailForAgent(r.tail);
  // the output in a fence longer than any run of backticks inside it
  const fence = "`".repeat(Math.max(3, ...[...tail.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  const parts = [head + (tail ? `\n\n${fence}\n${tail}\n${fence}` : ""), t("check.msg.fix")];
  return (marker ? [`_${marker}_`, ...parts] : parts).join("\n\n");
}

/** the words for an error the check commands reject with (`check:none`…), or
 *  null for any other */
export function checkErrorKey(err: unknown): I18nKey | null {
  const m = /check:(none|busy|no-turn|interactive|read-only|asks)\b/.exec(String(err));
  switch (m?.[1]) {
    case "asks":
      return "check.err.asks";
    case "none":
      return "check.err.none";
    case "busy":
      return "check.err.busy";
    case "no-turn":
      return "check.err.noTurn";
    case "interactive":
      return "check.err.interactive";
    case "read-only":
      return "check.err.readOnly";
    default:
      return null;
  }
}

/** the "Set up a check…" offer is shown once per project: once it is closed
 *  (or a check exists) it stays away. Per viewer, in localStorage. */
const OFFER_KEY = "renviel-check-offer";

export function offerDismissed(key: string): boolean {
  try {
    const raw = localStorage.getItem(OFFER_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) && list.some((k) => typeof k === "string" && normPath(k) === normPath(key));
  } catch {
    return false;
  }
}

export function dismissOffer(key: string) {
  try {
    const raw = localStorage.getItem(OFFER_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    const keys = Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : [];
    if (!keys.some((k) => normPath(k) === normPath(key))) localStorage.setItem(OFFER_KEY, JSON.stringify([...keys, key].slice(-200)));
  } catch {
    /* storage unavailable: the offer comes back, nothing breaks */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OFFER_EVENT));
}

/** fired when an offer is closed, so the other turn footers (memoised: they
 *  draw again only on their own props) look again */
export const OFFER_EVENT = "renviel-check-offer";
