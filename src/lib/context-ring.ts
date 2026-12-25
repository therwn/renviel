// The composer's circle under the send button (components/ContextRing.tsx):
// the session's context use as the outer ring and the account's tightest
// limit window as a thinner arc inside it. Pure: what each part shows, its
// tone and the words a tooltip and a screen reader get. Nothing here invents
// a number: no reading = an empty ring, no live window = no inner arc (never
// a 100%). A quota is a snapshot (the last turn's report, or Codex's last
// live read): lib/quota-warn decides which windows still count.
import type { Quota } from "../api";
import type { I18nKey } from "../i18n";
import { liveWindows, QUOTA_WARN_AT } from "./quota-warn";
import { windowLeft } from "../components/usage-ui";

export type RingTone = "muted" | "warn" | "bad";

/** context share (0..1) → tone, the thresholds the ring had before */
export function contextTone(share: number): RingTone {
  return share > 0.9 ? "bad" : share > 0.75 ? "warn" : "muted";
}

/** % left of a window → tone: used up = bad, from QUOTA_WARN_AT used = warn */
export function limitTone(left: number): RingTone {
  if (left <= 0) return "bad";
  return left <= (1 - QUOTA_WARN_AT) * 100 + 1e-9 ? "warn" : "muted";
}

/** CLIs that never report a context reading: the panel says so instead of
 * waiting for a number that won't come. None now (Kiro, which printed plain
 * text, went on 2026-11-26) */
const NO_CONTEXT_READING: ReadonlySet<string> = new Set<string>();

export function reportsContext(provider: string | null | undefined): boolean {
  return !provider || !NO_CONTEXT_READING.has(provider);
}

export interface RingContext {
  used: number;
  window: number;
  stale: boolean;
}

export interface RingState {
  /** a reading of the session's context; null = not measured yet */
  ctx: (RingContext & { share: number; pct: number; tone: RingTone }) | null;
  /** the model's window when nothing was measured yet (its catalog's), else null */
  unmeasuredWindow: number | null;
  /** the live windows of the account, tightest first ([] = no data) */
  windows: Quota[];
  /** the tightest one, as the inner arc shows it; null = no arc */
  limit: { window: Quota; usedShare: number; left: number; tone: RingTone } | null;
}

export function ringState(input: {
  ctx: RingContext | null;
  unmeasuredWindow?: number | null;
  quota?: readonly Quota[] | null;
  /** an account that isn't signed in has no standing: its windows are history */
  signedIn: boolean;
  now?: number;
}): RingState {
  const now = input.now ?? Date.now();
  const c = input.ctx && input.ctx.window > 0 && input.ctx.used >= 0 ? input.ctx : null;
  const ctx = c
    ? (() => {
        const share = Math.min(1, c.used / c.window);
        return { ...c, share, pct: Math.round((c.used / c.window) * 100), tone: contextTone(c.used / c.window) };
      })()
    : null;
  const windows = input.signedIn ? liveWindows(input.quota, now) : [];
  const w = windows[0];
  const limit = w
    ? (() => {
        const left = windowLeft(w, now);
        return { window: w, usedShare: Math.min(1, Math.max(0, (100 - left) / 100)), left, tone: limitTone(left) };
      })()
    : null;
  return {
    ctx,
    unmeasuredWindow: ctx ? null : input.unmeasuredWindow && input.unmeasuredWindow > 0 ? input.unmeasuredWindow : null,
    windows,
    limit,
  };
}

/** the stroke length of an arc of `share` (0..1) on a circle of radius `r` */
export function arcDash(share: number, r: number): string {
  const c = 2 * Math.PI * r;
  const s = Math.min(1, Math.max(0, share));
  return `${(s * c).toFixed(2)} ${c.toFixed(2)}`;
}

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** what the circle says in one line (tooltip and aria-label): the context,
 *  then the account's tightest limit */
export function ringLabel(
  s: RingState,
  tr: Tr,
  fmt: { tokens: (n: number) => string; window: (w: Quota) => string; reset: (w: Quota) => string | null }
): string {
  const ctxPart = s.ctx
    ? tr(s.ctx.stale ? "chat.ring.ctxStale" : "chat.ring.ctx", {
        pct: s.ctx.pct,
        used: fmt.tokens(s.ctx.used),
        window: fmt.tokens(s.ctx.window),
      })
    : s.unmeasuredWindow
      ? tr("chat.ring.ctxUnmeasured", { window: fmt.tokens(s.unmeasuredWindow) })
      : tr("chat.ring.ctxNone");
  let limPart: string;
  if (s.limit) {
    const vars = { window: fmt.window(s.limit.window), left: Math.round(s.limit.left) };
    const time = fmt.reset(s.limit.window);
    limPart = time ? tr("chat.ring.limitReset", { ...vars, time }) : tr("chat.ring.limit", vars);
  } else limPart = tr("chat.ring.limitNone");
  return `${ctxPart} · ${limPart}`;
}
