// What an account's quota snapshot says about running out: the tightest window
// still in force, the warning at 80% used, and the bookkeeping that lets one
// crossing notify once. Pure (no DOM, no React): the account menu, the chip
// beside the account button, the sidebar's tick and App's notification all
// read this.
//
// A snapshot is not a live read: it is the last turn's report (or Codex's last
// live read). A window whose reset time has passed has started over since, so
// it is history: never a warning and never "the tightest" (usage-ui
// `windowExpired`). A snapshot with no windows says nothing: no 100%, no bar.
import type { Profile, Quota } from "../api";
import { resetAtMs, windowExpired, windowLeft } from "../components/usage-ui";
import { currentLang, tt } from "../i18n";
import { providerAccountName } from "./account-name";
import { fmtResumeTime } from "./resume";

/** the share of a window used (0..1) from which an account is worth a warning */
export const QUOTA_WARN_AT = 0.8;

// 80 / 100 and 0.8 can differ in the last bit; "exactly 80%" must warn
const EPS = 1e-9;

/** a window's used share, 0..1; null when the snapshot has no usable number */
function usedShare(w: Quota): number | null {
  const u = Number(w.used_percent);
  return Number.isFinite(u) ? Math.min(1, Math.max(0, u / 100)) : null;
}

/** most used first; the window that frees up later first among equals (both
 *  used up: the later reset is the one that decides), then the longer one */
const tighter = (a: Quota, b: Quota): number =>
  (usedShare(b)! - usedShare(a)!) ||
  (resetAtMs(b.resets_at) ?? 0) - (resetAtMs(a.resets_at) ?? 0) ||
  b.window_minutes - a.window_minutes;

/** the windows still in force at `now` (epoch ms), tightest first */
export function liveWindows(quota: readonly Quota[] | null | undefined, now = Date.now()): Quota[] {
  return (quota ?? []).filter((w) => usedShare(w) !== null && !windowExpired(w, now)).sort(tighter);
}

/** the live window with the least room left, null when the snapshot holds none */
export function tightestWindow(quota: readonly Quota[] | null | undefined, now = Date.now()): Quota | null {
  return liveWindows(quota, now)[0] ?? null;
}

/** every live window at or above the threshold, tightest first */
export function quotaWarnings(quota: readonly Quota[] | null | undefined, now = Date.now()): Quota[] {
  return liveWindows(quota, now).filter((w) => usedShare(w)! >= QUOTA_WARN_AT - EPS);
}

/** the tightest live window of the account that is at or above the threshold
 *  (QUOTA_WARN_AT), else null. `now` = epoch ms; a window past its `resets_at`
 *  counts as reset, so an old snapshot never warns about a window that is over. */
export function quotaWarning(profile: { quota?: readonly Quota[] | null }, now = Date.now()): Quota | null {
  return quotaWarnings(profile.quota, now)[0] ?? null;
}

/** one account's warning window of one reset: what a notification is kept
 *  under, so it is sent once per window and reset. The reset is rounded to the
 *  minute (a provider restating it by seconds is the same window). */
export function warnKey(profileId: string, w: Quota): string {
  const at = resetAtMs(w.resets_at);
  return `${profileId}|${w.window_minutes}|${at === null ? "" : Math.round(at / 60_000)}`;
}

/** every warning of every signed-in account right now, as `warnKey`s */
export function warningKeys(profiles: readonly Profile[], now = Date.now()): string[] {
  return profiles.flatMap((p) => (p.account_hint ? quotaWarnings(p.quota, now).map((w) => warnKey(p.id, w)) : []));
}

export interface Crossing {
  profile: Profile;
  window: Quota;
  key: string;
}

/** the signed-in accounts with a warning window not in `seen` yet — at most
 *  one per account (its tightest new window). `seen` is only read. */
export function newCrossings(profiles: readonly Profile[], seen: ReadonlySet<string>, now = Date.now()): Crossing[] {
  const out: Crossing[] = [];
  for (const profile of profiles) {
    if (!profile.account_hint) continue;
    const window = quotaWarnings(profile.quota, now).find((w) => !seen.has(warnKey(profile.id, w)));
    if (window) out.push({ profile, window, key: warnKey(profile.id, window) });
  }
  return out;
}

/** One look at the profiles for the notification bookkeeping. `seen` = the
 *  windows already at or above the line (null = the very first look, which only
 *  remembers: what the app opens to is not a crossing). Returns the memory to
 *  keep and the crossings to announce. Everything over the line is remembered
 *  whether or not it is announced, so switching notifications on later never
 *  announces what was crossed long before. */
export function evaluateWarnings(
  seen: ReadonlySet<string> | null,
  profiles: readonly Profile[],
  now = Date.now()
): { seen: Set<string>; crossings: Crossing[] } {
  const next = new Set(seen ?? []);
  const crossings = seen === null ? [] : newCrossings(profiles, seen, now);
  for (const key of warningKeys(profiles, now)) next.add(key);
  return { seen: next, crossings };
}

/** "Claude · Work", "Claude · me@x.dev" (`account-name.ts`) */
export const accountName = (
  p: Pick<Profile, "provider" | "label"> & { account_hint?: string | null },
  all?: readonly (Pick<Profile, "provider" | "label"> & { account_hint?: string | null })[]
): string => providerAccountName(p, all);

/** "Claude · Work: 12% left, resets 17:40" — only the facts of the snapshot,
 *  and nothing about what to do next */
export function warnSentence(
  p: Pick<Profile, "provider" | "label"> & { account_hint?: string | null },
  w: Quota,
  now = Date.now(),
  lang: string = currentLang(),
  all?: readonly (Pick<Profile, "provider" | "label"> & { account_hint?: string | null })[]
): string {
  const name = accountName(p, all);
  const left = Math.round(windowLeft(w, now));
  const at = resetAtMs(w.resets_at);
  return at === null
    ? tt("quota.warn.noReset", { name, left })
    : tt("quota.warn.tip", { name, left, time: fmtResumeTime(at, lang, now) });
}
