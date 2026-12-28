import { dec, uiLocale } from "@/lib/locale-number";
import { Quota, UsageStats } from "../api";
import { tt, I18nKey } from "../i18n";

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

export function fmtTokens(n: number): string {
  if (n >= 1e9) return `${dec((n / 1e9).toFixed(1))}B`;
  if (n >= 1e6) return `${dec((n / 1e6).toFixed(1))}M`;
  if (n >= 1e3) return `${dec((n / 1e3).toFixed(1))}K`;
  return String(n);
}

/** epoch ms of a window's reset (stored as epoch s or ms), null = unknown */
export function resetAtMs(resets_at?: string | null): number | null {
  const t = Number(resets_at);
  if (!Number.isFinite(t) || t <= 0) return null;
  return t > 1e12 ? t : t * 1000;
}

/** Quotas are snapshots — the last turn's, or codex's last live read. Once
 *  a window's reset time has passed, its used_percent is history: the
 *  window started over and nothing newer has been seen. */
export function windowExpired(w: Quota, now = Date.now()): boolean {
  const at = resetAtMs(w.resets_at);
  return at !== null && at <= now;
}

/** % of the window still available — a window that reset since the
 *  snapshot counts as full (it must not rank as the tightest account) */
export function windowLeft(w: Quota, now = Date.now()): number {
  return windowExpired(w, now) ? 100 : Math.max(0, Math.min(100, 100 - w.used_percent));
}

/** time until the reset — null when unknown or already passed (see windowExpired) */
export function resetIn(resets_at?: string | null, tr: Tr = tt): string | null {
  const at = resetAtMs(resets_at);
  if (at === null) return null;
  const ms = at - Date.now();
  if (ms <= 0) return null;
  if (ms < 6e4) return tr("usage.now");
  const h = Math.floor(ms / 3.6e6);
  const m = Math.floor((ms % 3.6e6) / 6e4);
  if (h >= 24) return tr("usage.dh", { d: Math.floor(h / 24), h: h % 24 });
  if (h > 0) return tr("usage.hm", { h, m });
  return tr("usage.m", { m });
}

export function windowLabel(w: Quota, tr: Tr = tt): string {
  // no length named (Grok Build's free plan)
  if (w.window_minutes <= 0) return tr("usage.window.plan");
  if (w.window_minutes >= 28 * 1440) return tr("usage.window.monthly");
  if (w.window_minutes >= 10080) return tr("usage.window.weekly");
  if (w.window_minutes >= 1440) return tr("usage.window.daily");
  return tr("usage.window.session", { h: Math.round(w.window_minutes / 60) });
}

export function barColor(remaining: number): string {
  if (remaining <= 20) return "var(--destructive)";
  if (remaining <= 50) return "var(--warn)";
  return "var(--ok)";
}

/** what a non-live quota is: a live read (Codex, Grok Build) failed, or (every other
 *  provider) the snapshot the last turn left behind */
export function quotaSourceNote(stats: UsageStats, provider: string, tr: Tr = tt): string | null {
  if (!stats.quota?.length || stats.quota_live) return null;
  return tr(provider === "codex" || provider === "grok" ? "usage.stale" : "usage.fromLastTurn");
}

/** Quota → "5h %42 · 04:33" for the account menu. Windows that reset since
 *  the snapshot are left out (their old % would read as current); a reset
 *  on another day carries its date — a weekly window's clock alone reads
 *  as today. */
export function fmtQuota(q?: Quota[] | null, now = Date.now()): string | null {
  const live = (q ?? []).filter((w) => !windowExpired(w, now));
  if (!live.length) return null;
  const today = new Date(now).toDateString();
  return live
    .map((w) => {
      const win =
        w.window_minutes <= 0
          ? tt("usage.window.plan")
          : w.window_minutes >= 1440
          ? tt("chat.quota.days", { n: Math.round(w.window_minutes / 1440) })
          : w.window_minutes >= 60
            ? tt("chat.quota.hours", { n: Math.round(w.window_minutes / 60) })
            : tt("chat.quota.minutes", { n: w.window_minutes });
      // "42%" in English, "%42" in Turkish
      let s = `${win} ${tt("chat.quota.percent", { n: Math.round(w.used_percent) })}`;
      const at = resetAtMs(w.resets_at);
      if (at !== null) {
        const d = new Date(at);
        const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        s +=
          d.toDateString() === today
            ? ` · ${time}`
            : ` · ${d.toLocaleDateString(uiLocale(), { month: "short", day: "numeric" })} ${time}`;
      }
      return s;
    })
    .join("  |  ");
}

/** fixed per-provider hues — readable on both themes, stable across views */
const PROVIDER_HUE: Record<string, number> = {
  codex: 160,
  claude: 22,
  opencode: 45,
  copilot: 280,
  grok: 0,
  pi: 110,
  antigravity: 220,
};
/** `shift` (degrees) moves the hue — accounts of one provider stay in its colour family */
export const provColor = (p: string, a = 1, shift = 0) => `hsl(${((PROVIDER_HUE[p] ?? 200) + shift + 360) % 360} 70% 58% / ${a})`;
