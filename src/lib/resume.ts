import type { ChatMsg, Profile, Quota, Session } from "../api";
import { resetAtMs } from "@/components/usage-ui";
import { interactiveOnly } from "../providers";
import { lastRequestIndex } from "./requests";

// "Continue automatically at HH:MM" after a usage limit: the weaker twin of
// switching provider — waiting on the SAME account is allowed, the person
// only lets the app send the last request again once the limit has reset.
// Pure rules: when does a limit message say the limit resets, which armed
// sessions are due, and what is sent. Never for an interactive-only account
// (an OpenCode coding plan: a person must start every turn).

/** how long after the reset instant the request goes out */
export const RESUME_GRACE_MS = 30_000;
/** an arming this far past its time is dropped instead of fired */
export const RESUME_OVERDUE_MS = 12 * 3_600_000;
/** the furthest ahead a reset is trusted (the backend refuses more) */
export const RESUME_MAX_AHEAD_MS = 8 * 86_400_000;

/* ----------------------------------------------------------- durations */

function unitMs(u: string): number | null {
  const x = u.toLowerCase();
  if (x === "ms") return 1;
  if (/^d(ays?)?$/.test(x)) return 86_400_000;
  if (/^(h|hrs?|hours?)$/.test(x)) return 3_600_000;
  if (/^(m|mins?|minutes?)$/.test(x)) return 60_000;
  if (/^(s|secs?|seconds?)$/.test(x)) return 1000;
  return null;
}

// a number and its unit; the unit isn't followed by a letter ("1h25m30s" runs
// together, "5 months" is no duration)
// (the blanks before the separator and after it are one optional group and one
// run, never two adjacent `\s*`: a long run of blanks failing at the digit
// would cost time quadratic in its length)
const DURATION_TOKEN = /^(?:\s*(?:,|and|&))?\s*(\d+(?:\.\d+)?)\s*(ms|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/i;

/** "2 hours 14 minutes", "1h25m30s", "90 seconds", "34.5s", "2 days, 3 hours
 *  and 5 minutes" → ms; null when the text doesn't start with a duration. */
export function parseDuration(s: string): number | null {
  let rest = s;
  let total = 0;
  let n = 0;
  for (;;) {
    const m = DURATION_TOKEN.exec(rest);
    const u = m ? unitMs(m[2]) : null;
    if (!m || u == null) break;
    total += parseFloat(m[1]) * u;
    n++;
    rest = rest.slice(m[0].length);
  }
  return n ? Math.round(total) : null;
}

/* --------------------------------------------------------- clock times */

const MONTH =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const monthNo = (m: string) => ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m.slice(0, 3).toLowerCase()) + 1;
// 3pm · 3 pm · 3:10 PM · 3:10:05 · 15:00
const TIME = String.raw`(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(?:([ap])\.?m\b\.?)?`;
// Oct 6th, 2026 3:10 PM · Oct 8, 10am · Oct 8 at 10:30am · 8 Oct 10am
// Between the date and the time: [blanks ,] [blanks at|@] blanks. Each run of
// blanks sits behind a token that must follow it — three adjacent `\s*` with
// only optional tokens between them cost time cubic in a long run of blanks
// that fails at the time's digit.
const DATE_TIME = new RegExp(
  String.raw`^(?:(${MONTH})\.?\s+(\d{1,2})(?:st|nd|rd|th)?|(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH})\.?)(?:,?\s*(\d{4}))?(?:\s*,)?(?:\s*(?:at\b|@))?\s*${TIME}`,
  "i"
);
const TIME_ONLY = new RegExp(String.raw`^${TIME}`, "i");
const TZ_AFTER = /^\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+|UTC|GMT)\)/;

/** the zone name when the runtime knows it, else undefined (= this machine's) */
function knownZone(tz: string | undefined): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** the wall clock in `tz` at an instant: year, month (1–12), day, and the
 *  zone's offset from UTC (ms) */
function wall(epoch: number, tz: string | undefined) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(epoch));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return { y: n("year"), mo: n("month"), d: n("day"), offset: asUtc - Math.floor(epoch / 1000) * 1000 };
}

/** the instant a wall-clock time in `tz` happens (day overflow rolls over) */
function wallToEpoch(y: number, mo: number, d: number, h: number, mi: number, tz: string | undefined): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - wall(guess, tz).offset;
  // the offset at the result can differ across a clock change: once more
  return guess - wall(first, tz).offset;
}

/** `Mon D … time` / `time` at the start of `s` → the instant, in the
 *  zone named right after it (else this machine's). A bare time means its
 *  next occurrence at or after `now`; a date without a year is the next one
 *  too. null when `s` doesn't start with a time that is one (an am / pm or a
 *  colon says so — "resets 5" is not a time). */
function clockAt(s: string, now: number): number | null {
  const dm = DATE_TIME.exec(s);
  const tm = dm ?? TIME_ONLY.exec(s);
  if (!tm) return null;
  const o = dm ? 5 : 0; // the time's groups start after the date's five
  const [hRaw, minRaw, ap] = [tm[o + 1], tm[o + 2], tm[o + 3]];
  if (hRaw == null || (ap == null && minRaw == null)) return null;
  let h = Number(hRaw);
  const mi = minRaw == null ? 0 : Number(minRaw);
  if (ap) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ap.toLowerCase() === "p" ? 12 : 0);
  } else if (h > 23) return null;
  if (mi > 59) return null;
  const tz = knownZone(TZ_AFTER.exec(s.slice(tm[0].length))?.[1]);
  const here = wall(now, tz);
  if (!dm) {
    const today = wallToEpoch(here.y, here.mo, here.d, h, mi, tz);
    return today >= now - 30_000 ? today : wallToEpoch(here.y, here.mo, here.d + 1, h, mi, tz);
  }
  const month = monthNo(dm[1] ?? dm[4]);
  const day = Number(dm[2] ?? dm[3]);
  if (month < 1 || day < 1 || day > 31) return null;
  if (dm[5]) return wallToEpoch(Number(dm[5]), month, day, h, mi, tz);
  const thisYear = wallToEpoch(here.y, month, day, h, mi, tz);
  // a date this many hours back is next year's
  return thisYear >= now - 36 * 3_600_000 ? thisYear : wallToEpoch(here.y + 1, month, day, h, mi, tz);
}

/* ------------------------------------------------------ the limit text */

const ISO = /(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})?/;
const ISO_START = new RegExp(`^${ISO.source}`);

/** the instant of an ISO timestamp at the start of `s` / anywhere in it (no
 *  zone = this machine's) */
function isoAt(s: string, anywhere: boolean): number | null {
  const m = (anywhere ? ISO : ISO_START).exec(s);
  if (!m) return null;
  const t = Date.parse(`${m[1]}T${m[2]}${(m[3] ?? "").replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")}`);
  return Number.isFinite(t) ? t : null;
}

// the words that introduce the time: resets, will reset, try again, retry…
const TRIGGER = /\b(?:will\s+reset|resets?|try\s+again|retry|available\s+again|resumes?|renews?|until)\b[\s:·∙\-–—]*/gi;
const IN_AFTER = /^(?:in|after)\s+/i;

/** how much of a message is read: a CLI's error text is stored whole, and
 *  what says when a limit lifts is a short phrase at its start or its end */
const READ_MAX = 4000;

/** `text` as the parser reads it: runs of blanks folded to one (newlines stay,
 *  a duration ends at one), the middle of a very long text left out. */
function readable(text: string): string {
  const folded = text.replace(/[^\S\n]{2,}/g, " ");
  if (folded.length <= READ_MAX) return folded;
  const half = READ_MAX / 2;
  return `${folded.slice(0, half)}\n${folded.slice(-half)}`;
}

/** When does `text` — a usage-limit message — say the limit lifts? `now` is
 *  the moment the text was printed (a bare "resets 3pm" is the next 3pm
 *  after it, "in 2 hours" counts from it). Forms met in the CLIs: Claude
 *  "You've hit your limit · resets 5pm (Africa/Nairobi)" / "resets Oct 8,
 *  10am"; Codex "Try again at 3:10 PM." / "Try again at Oct 6th, 2026 3:10
 *  PM."; "try again in 2 hours 14 minutes", "retry after 90 seconds", "Please
 *  retry in 34.5s", "Your quota will reset after 1h25m30s", "in 3h", and ISO
 *  timestamps. The instant (epoch ms), or null when there is none, it isn't
 *  in the future or it is further than `RESUME_MAX_AHEAD_MS` away. */
export function parseResetAt(text: string, now: number): number | null {
  const at = findReset(readable(text), now);
  return at != null && at > now && at - now <= RESUME_MAX_AHEAD_MS ? at : null;
}

function findReset(text: string, now: number): number | null {
  for (const m of text.matchAll(TRIGGER)) {
    let rest = text.slice(m.index + m[0].length);
    const rel = IN_AFTER.exec(rest);
    if (rel) {
      const d = parseDuration(rest.slice(rel[0].length));
      if (d != null) return now + d;
      continue;
    }
    rest = rest.replace(/^(?:at|on)\s+/i, "");
    const t = isoAt(rest, false) ?? clockAt(rest, now);
    if (t != null) return t;
    const d = parseDuration(rest);
    if (d != null) return now + d;
  }
  // no introducing word: "… in 3h"
  const loose = /\b(?:in|after)\s+(\d[^\n]*)/i.exec(text);
  const d = loose ? parseDuration(loose[1]) : null;
  if (d != null) return now + d;
  // last resort: a timestamp somewhere in the text (one in the past — a log's
  // time stamp — is refused by the caller)
  return isoAt(text, true);
}

/* ----------------------------------------------------------- the quota */

/** The earliest FUTURE reset among the windows that are used up (100 %) in an
 *  account's last quota snapshot; null when none is. */
export function quotaResetAt(quota: Quota[] | null | undefined, now: number): number | null {
  let best: number | null = null;
  for (const w of quota ?? []) {
    if (w.used_percent < 100) continue;
    const at = resetAtMs(w.resets_at);
    if (at != null && at > now && at - now <= RESUME_MAX_AHEAD_MS && (best === null || at < best)) best = at;
  }
  return best;
}

/** When the limit lifts: what the message says (counted from when it was
 *  printed, `messageAt`), else the exhausted window of the account's quota
 *  snapshot. Only a time still ahead of `now` counts. */
export function resetCandidate(
  text: string,
  quota: Quota[] | null | undefined,
  messageAt: number,
  now: number
): number | null {
  const fromText = parseResetAt(text, messageAt);
  if (fromText != null && fromText > now) return fromText;
  return quotaResetAt(quota, now);
}

/** the time a request is armed for: the reset plus a moment's grace */
export const armTime = (resetAt: number) => resetAt + RESUME_GRACE_MS;

/** "15:00", or with the date when it isn't today ("Oct 8, 10:00") — in the
 *  UI language's clock */
export function fmtResumeTime(at: number, lang: string, now = Date.now()): string {
  const d = new Date(at);
  try {
    const time = d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === new Date(now).toDateString()) return time;
    return `${d.toLocaleDateString(lang, { month: "short", day: "numeric" })}, ${time}`;
  } catch {
    return d.toISOString();
  }
}

/* ------------------------------------------------------------ the queue */

/** the session's last message that isn't a second opinion — the usage-limit
 *  marker when the turn ended at a limit */
export function endsInUsageLimit(messages: ChatMsg[]): ChatMsg | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "agent" && m.kind === "second") continue;
    return m.role === "system" && m.kind === "usagelimit" ? m : null;
  }
  return null;
}

/** The request a resume sends again: the last user message, its attachments
 *  and where it sits (a retry cuts the transcript there and resends it). */
export function lastUserRequest(messages: ChatMsg[]): { index: number; text: string; attachments: string[] } | null {
  // the turn's request, not a line steered into it
  const i = lastRequestIndex(messages);
  return i < 0 ? null : { index: i, text: messages[i].text, attachments: messages[i].attachments ?? [] };
}

export interface ResumeContext {
  /** a turn is running in this session (App's runningRef) */
  running: (id: string) => boolean;
  /** a workflow owns this session (it pauses at a limit by itself) */
  busy: (id: string) => boolean;
  profiles: Profile[];
  /** the session is an automation / issue-queue run (nobody typed its request: it must
   *  never be sent again on a timer). Left out = none is. */
  unattended?: (id: string) => boolean;
}

/** Of the armed sessions: which to send now (`fire`) and which arming to
 *  forget (`drop`). The rest stay armed. A session fires when its time has
 *  come, it is idle, it still ends in the usage-limit marker and has a
 *  request to repeat. It is dropped when its account is gone or
 *  interactive-only or an automation / issue-queue run (never automatic), it is more than `RESUME_OVERDUE_MS`
 *  late, or it moved on (no marker any more, nothing to repeat). */
export function dueResumes(sessions: Session[], now: number, ctx: ResumeContext): { fire: Session[]; drop: Session[] } {
  const fire: Session[] = [];
  const drop: Session[] = [];
  for (const s of sessions) {
    if (s.resume_at == null) continue;
    const profile = ctx.profiles.find((p) => p.id === s.profile_id);
    if (!profile || interactiveOnly(profile) || ctx.unattended?.(s.id)) {
      drop.push(s);
      continue;
    }
    if (s.resume_at > now) continue;
    if (now - s.resume_at > RESUME_OVERDUE_MS || !endsInUsageLimit(s.messages) || !lastUserRequest(s.messages)) {
      drop.push(s);
      continue;
    }
    if (ctx.running(s.id) || ctx.busy(s.id)) continue;
    fire.push(s);
  }
  return { fire, drop };
}

/** Whether a session was made by an automation or the issue queue: the runner's
 *  live set, else a record in the runs inbox (which outlives a restart). */
export function runSessionIds(runs: { session_id?: string | null }[]): Set<string> {
  return new Set(runs.map((r) => r.session_id).filter((id): id is string => !!id));
}
