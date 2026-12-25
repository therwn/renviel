// The circle under the send button (owner, 2026-11-15): the session's context
// use as the outer ring and the account's tightest limit window as a thinner
// arc inside it, always there (empty and dimmed until a reply measured the
// context; no arc while the account has no live window). A click opens the
// numbers: the context with "Compact now", every limit window with its reset,
// the plan and credits when known, and a door to Settings → Usage. It reads
// what the session and the profile carry (snapshots), never a live call.
// The rules are lib/context-ring.ts.
import { useState } from "react";
import { ChevronRight, Minimize2 } from "lucide-react";
import type { Profile } from "../api";
import { useT } from "../i18n";
import { uiLocale } from "@/lib/locale-number";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { arcDash, reportsContext, ringLabel, ringState, type RingContext, type RingTone } from "@/lib/context-ring";
import { AUTO_COMPACT_AT } from "@/lib/compact";
import { barColor, fmtTokens, windowLabel, windowLeft } from "./usage-ui";
import { resetWords, snapshotNote, useClock } from "./AccountQuota";

const TONE_TEXT: Record<RingTone, string> = {
  muted: "text-muted-foreground",
  warn: "text-warn",
  bad: "text-destructive",
};
// the inner arc: the foreground while it is fine, so it reads apart from the
// context ring's muted stroke; the status colours past the warning
const LIMIT_STROKE: Record<RingTone, string> = {
  muted: "var(--foreground)",
  warn: "var(--warn)",
  bad: "var(--destructive)",
};
const CTX_BAR: Record<RingTone, string> = { muted: "bg-foreground", warn: "bg-warn", bad: "bg-destructive" };

// the circle's geometry (viewBox 20): the context ring outside, the limit arc inside
const R_CTX = 8;
const R_LIM = 4.25;

export function ContextRing({
  ctx,
  unmeasuredWindow,
  profile,
  provider,
  running,
  canCompact,
  autoCompact,
  onCompact,
  onOpenUsage,
  className,
}: {
  ctx: RingContext | null;
  unmeasuredWindow: number | null;
  profile: Profile | undefined;
  provider: string;
  running: boolean;
  /** the session has a CLI thread to compact */
  canCompact: boolean;
  autoCompact?: boolean;
  onCompact: () => void;
  /** Settings → Usage; absent = no door (a session window) */
  onOpenUsage?: () => void;
  className?: string;
}) {
  const t = useT();
  const now = useClock();
  const [open, setOpen] = useState(false);
  const s = ringState({
    ctx,
    unmeasuredWindow,
    quota: profile?.quota,
    signedIn: !!profile?.account_hint,
    now,
  });
  const label = ringLabel(s, t, {
    tokens: (n) => n.toLocaleString(uiLocale()),
    window: (w) => windowLabel(w, t),
    reset: (w) => resetWords(w.resets_at, now),
  });
  const ctxDim = !s.ctx || s.ctx.stale;
  const note = profile && s.windows.length ? snapshotNote(profile, t) : null;
  // "plus" → "Plus" (the CLI reports it lower case; not the locale's upper case: i → İ)
  const planRaw = profile?.plan_type?.trim();
  const plan = planRaw ? planRaw.charAt(0).toUpperCase() + planRaw.slice(1) : undefined;
  const credits = profile?.credits_balance?.trim();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-context-ring
          title={label}
          aria-label={label}
          className={cn(
            "relative flex size-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            TONE_TEXT[s.ctx && !s.ctx.stale ? s.ctx.tone : "muted"],
            className
          )}
        >
          <svg viewBox="0 0 20 20" className="size-5 -rotate-90" aria-hidden>
            {/* the context: track + used share; dimmed until measured, or
                when the reading is the previous model's */}
            <g opacity={ctxDim ? 0.5 : 1}>
              <circle cx="10" cy="10" r={R_CTX} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
              {s.ctx && (
                <circle
                  cx="10"
                  cy="10"
                  r={R_CTX}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeDasharray={arcDash(s.ctx.share, R_CTX)}
                />
              )}
            </g>
            {/* the account's tightest limit window: how much of it is used */}
            {s.limit && (
              <g>
                <circle cx="10" cy="10" r={R_LIM} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.5" />
                <circle
                  cx="10"
                  cy="10"
                  r={R_LIM}
                  fill="none"
                  stroke={LIMIT_STROKE[s.limit.tone]}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeDasharray={arcDash(s.limit.usedShare, R_LIM)}
                />
              </g>
            )}
          </svg>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 p-3" data-context-ring-panel>
        {/* the context */}
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-body font-medium">{t("chat.context")}</span>
          {s.ctx && (
            <span className="text-caption tabular-nums text-muted-foreground">
              {t("chat.compact.usage", { used: fmtTokens(s.ctx.used), window: fmtTokens(s.ctx.window), pct: s.ctx.pct })}
            </span>
          )}
        </div>
        {s.ctx ? (
          <>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/10">
              <div className={cn("h-full rounded-full", CTX_BAR[s.ctx.tone])} style={{ width: `${s.ctx.share * 100}%` }} />
            </div>
            {s.ctx.stale && (
              <p className="mt-2 text-caption leading-snug text-muted-foreground">
                {t("chat.contextStaleTip", {
                  used: s.ctx.used.toLocaleString(uiLocale()),
                  window: s.ctx.window.toLocaleString(uiLocale()),
                  pct: s.ctx.pct,
                })}
              </p>
            )}
          </>
        ) : (
          <p className="mt-1.5 text-label leading-snug text-muted-foreground">
            {!reportsContext(provider)
              ? t("chat.ring.notReported")
              : s.unmeasuredWindow
              ? t("chat.ring.notMeasuredWindow", { window: s.unmeasuredWindow.toLocaleString(uiLocale()) })
              : t("chat.ring.notMeasured")}
          </p>
        )}
        <p className="mt-2.5 text-label leading-snug text-muted-foreground">
          {t(provider === "claude" ? "chat.compact.how.claude" : provider === "codex" ? "chat.compact.how.codex" : "chat.compact.how.renviel")}{" "}
          {autoCompact === false ? t("chat.compact.autoOff") : t("chat.compact.autoOn", { pct: Math.round(AUTO_COMPACT_AT * 100) })}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="mt-3 h-8 w-full gap-1.5 text-label"
          disabled={running || !canCompact}
          onClick={onCompact}
        >
          <Minimize2 className="size-3.5" />
          {t("chat.compact.now")}
        </Button>

        {/* the account's limits */}
        <div className="mt-3 border-t border-border pt-3" data-ring-limits>
          <div className="text-body font-medium">{t("chat.ring.limits")}</div>
          {s.windows.length ? (
            <ul className="mt-2 space-y-2">
              {s.windows.map((w, i) => {
                const left = Math.round(windowLeft(w, now));
                const time = resetWords(w.resets_at, now);
                return (
                  <li key={i}>
                    <div className="flex items-baseline justify-between gap-2 text-label">
                      <span>{windowLabel(w, t)}</span>
                      <span className="tabular-nums text-muted-foreground">{t("tray.left", { n: left })}</span>
                    </div>
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-foreground/10">
                      <div className="h-full rounded-full" style={{ width: `${left}%`, backgroundColor: barColor(left) }} />
                    </div>
                    {time && (
                      <div className="mt-0.5 text-caption text-muted-foreground">{t("quota.resetsAt", { time })}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-label leading-snug text-muted-foreground">{t("chat.ring.noLimits")}</p>
          )}
          {(plan || credits) && (
            <p className="mt-2 text-label text-muted-foreground">
              {[plan && t("chat.ring.plan", { plan }), credits && t("chat.ring.credits", { n: credits })]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {note && <p className="mt-1.5 text-caption leading-snug text-muted-foreground">{note}</p>}
          {onOpenUsage && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-2 h-7 w-full justify-between px-2 text-label"
              onClick={() => {
                setOpen(false);
                onOpenUsage();
              }}
            >
              {t("chat.ring.usage")}
              <ChevronRight className="size-3.5 opacity-70" />
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
