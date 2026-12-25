// `/compact` (Chat's context ring, the / menu, the offer above the composer).
// Claude Code and Codex compact themselves — Claude's own `/compact`, Codex's
// `thread/compact/start` (run_turn); every other CLI gets Renviel's: its
// thread is let go and the next turn starts a fresh one from a handoff note
// (main.rs compact_session). Nothing compacts without the person's yes (owner
// 2026-10-18): past 85% the composer OFFERS it before a message goes, and the
// CLIs' own automatic compaction is off unless Settings → Advanced allows it.
import type { Provider } from "../api";

/** the CLIs that compact a conversation themselves */
export const NATIVE_COMPACT: readonly Provider[] = ["claude", "codex"];
export const compactsNatively = (p: Provider | null | undefined) => !!p && NATIVE_COMPACT.includes(p);

/** how full the context must be before the composer offers to compact */
export const AUTO_COMPACT_AT = 0.85;

/** Whether sending this message should first ask "compact before sending?":
 *  a thread to compact, a fresh context reading past the line, and the offer
 *  switched on (default). A `/compact` the person typed is that already. */
export function shouldOfferCompact(o: {
  cliSession: string | null | undefined;
  used: number | null | undefined;
  window: number | null | undefined;
  /** the reading is another model's (Chat's `ctx.stale`) */
  stale?: boolean;
  offer: boolean | undefined;
  text: string;
  /** the line, a fraction (default AUTO_COMPACT_AT): the context agent learns
   *  the person's own (lib/agent-memory.ts compactAt) */
  at?: number;
}): boolean {
  if (o.offer === false || !o.cliSession || o.stale) return false;
  if (!o.used || !o.window || o.window <= 0) return false;
  if (o.text.trim() === "/compact") return false;
  return o.used / o.window >= (o.at ?? AUTO_COMPACT_AT);
}

/** a session idle this long reads its whole context again (Claude's prompt
 *  cache lasts an hour) */
export const IDLE_RESEND_MS = 3600_000;
/** …and is worth the offer from this many context tokens */
export const IDLE_BIG_TOKENS = 50_000;

/** Why the composer offers to compact before this message goes, or null:
 *  "full" past `AUTO_COMPACT_AT` (any CLI), "idle" for a big Claude
 *  subscription session whose last turn is over an hour old (its 5-hour limit
 *  pays for reading it all again). Only an offer: nothing compacts by itself. */
export function compactOfferReason(o: Parameters<typeof shouldOfferCompact>[0] & {
  provider: Provider | null | undefined;
  /** the account bills by subscription (`auth_kind` "oauth") */
  subscription: boolean;
  /** the last row's time, ms (0 = none) */
  lastAt: number;
  now: number;
}): "full" | "idle" | null {
  if (shouldOfferCompact(o)) return "full";
  if (o.offer === false || !o.cliSession || o.stale || o.text.trim() === "/compact") return null;
  if (o.provider !== "claude" || !o.subscription || !o.lastAt) return null;
  if ((o.used ?? 0) < IDLE_BIG_TOKENS) return null;
  return o.now - o.lastAt > IDLE_RESEND_MS ? "idle" : null;
}
