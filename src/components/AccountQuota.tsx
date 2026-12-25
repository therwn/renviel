// The quota snapshot of an account, close at hand: a meter line in the chat's
// account menu and a tick under the sidebar's account rows. Both read the
// snapshot the profile carries (what the last turn reported, or Codex's last
// live read), never a live call, and say so; an account with no windows shows
// nothing, never a 100%. (At 80% used the composer's Usage button wears a dot.)
import { useSyncExternalStore } from "react";
import type { Profile, UsageStats } from "../api";
import { currentLang, useT } from "../i18n";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { barColor, quotaSourceNote, resetAtMs, windowLabel, windowLeft } from "./usage-ui";
import { fmtResumeTime } from "@/lib/resume";
import { liveWindows, tightestWindow } from "@/lib/quota-warn";

type Tr = ReturnType<typeof useT>;

// One clock for every meter on screen. They only need to notice that a
// window's reset time has passed, so they re-render twice a minute, and the
// interval exists only while one is mounted.
const TICK_MS = 30_000;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  timer ??= setInterval(() => listeners.forEach((f) => f()), TICK_MS);
  return () => {
    listeners.delete(fn);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
};
const bucket = () => Math.floor(Date.now() / TICK_MS);
/** epoch ms now; the component renders again when the half minute turns */
export function useClock(): number {
  useSyncExternalStore(subscribe, bucket);
  return Date.now();
}

/** where the numbers come from, in the words the usage views use. Codex's
 *  snapshot may be a live read from earlier, so it says "last known" rather
 *  than claiming a refresh that was never tried here. */
export function snapshotNote(profile: Pick<Profile, "provider" | "quota">, tr: Tr): string | null {
  if (!profile.quota?.length) return null;
  if (profile.provider === "codex") return tr("quota.lastKnown");
  const stats: UsageStats = { quota: profile.quota, quota_live: false, today_tokens: 0, yesterday_tokens: 0, month_tokens: 0, daily: [] };
  return quotaSourceNote(stats, profile.provider, tr);
}

/** a window's reset as the UI language's clock: "17:40", "Oct 8, 10:00"; null = unknown */
export const resetWords = (resetsAt: string | null | undefined, now: number): string | null => {
  const at = resetAtMs(resetsAt);
  return at === null ? null : fmtResumeTime(at, currentLang(), now);
};

/** the account menu's line: the tightest window as a thin bar and "% left";
 *  the tooltip lists every window with its reset time */
export function QuotaLine({ profile, className }: { profile: Profile; className?: string }) {
  const t = useT();
  const now = useClock();
  // an account that isn't signed in has no standing: whatever it left is history
  const windows = profile.account_hint ? liveWindows(profile.quota, now) : [];
  const w = windows[0];
  if (!w) return null;
  const left = windowLeft(w, now);
  const note = snapshotNote(profile, t);
  const rows = windows.map((x) => {
    const time = resetWords(x.resets_at, now);
    const vars = { window: windowLabel(x, t), left: Math.round(windowLeft(x, now)) };
    return time ? t("quota.rowReset", { ...vars, time }) : t("quota.row", vars);
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* pointer-events-auto: a disabled menu item (the account in use, or
            any while a turn runs) passes none down, and the tooltip needs one */}
        <div data-quota-line className={cn("pointer-events-auto flex w-full items-center gap-2 pl-4", className)}>
          <span aria-hidden className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/10">
            <span className="block h-full rounded-full" style={{ width: `${left}%`, backgroundColor: barColor(left) }} />
          </span>
          <span aria-hidden className="shrink-0 text-caption tabular-nums text-muted-foreground">
            {t("tray.left", { n: Math.round(left) })}
          </span>
          {/* the same, with its window and reset, for a screen reader */}
          <span className="sr-only">{rows[0]}</span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-72">
        {rows.map((r, i) => (
          <div key={i}>{r}</div>
        ))}
        {note && <div className="mt-1 opacity-70">{note}</div>}
      </TooltipContent>
    </Tooltip>
  );
}
