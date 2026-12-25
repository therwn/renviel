// One notification when an account's quota passes the warning line
// (quota-warn.ts QUOTA_WARN_AT, 80% of a window used): per account, window and
// reset, so a window that stays above it says nothing more, and the next one
// (after a reset) is a new crossing. Evaluated whenever the profile list
// changes: a turn ending refreshes it (its quota snapshot is saved by then),
// and so does anything else that re-reads the snapshots.
//
// Only when Settings → Notifications → Usage limit is on. App's `notify`
// stays silent while the window has focus (the chip beside the account button
// already says it), and the chime follows the same rule plus the sound
// setting. What is already over the line when the window opens is remembered
// without a word: that is not a crossing.
import { useEffect, useRef } from "react";
import type { Profile, Settings } from "../api";
import { tt } from "../i18n";
import { playChime } from "./chime";
import { evaluateWarnings, warnSentence } from "./quota-warn";

export function useQuotaWarnings(
  profiles: Profile[],
  /** the first profile listing has landed */
  loaded: boolean,
  settings: Pick<Settings, "notify_limit" | "notify_sound"> | null,
  notify: (title: string, body: string) => unknown
) {
  // the windows already at or above the line, in memory: a restart may
  // announce one again, never more often than that
  const seen = useRef<Set<string> | null>(null);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const limit = !!settings?.notify_limit;
  const sound = !!settings?.notify_sound;

  useEffect(() => {
    if (!loaded) return;
    const now = Date.now();
    const look = evaluateWarnings(seen.current, profiles, now);
    seen.current = look.seen;
    if (!limit || look.crossings.length === 0) return;
    for (const c of look.crossings) {
      void notifyRef.current(tt("quota.notify.title"), warnSentence(c.profile, c.window, now, undefined, profiles));
    }
    if (sound && !document.hasFocus()) playChime("limit");
  }, [profiles, loaded, limit, sound]);
}
