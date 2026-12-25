import type { Provider } from "../api";

// Steering = a message typed while the agent works joins the RUNNING turn
// instead of waiting for it to end (the queue card's "Steer" button). Which
// turns take mid-way input is one rule, here: App passes `onSteerQueued` to the
// chat only when `canSteer` says yes, and the card shows the button for text-only
// messages (lib/queue.ts canSteerItem). A provider that learns to be steered is
// switched on in this function and in the backend's `steer_turn`, nowhere else.

export interface SteerContext {
  /** a turn runs in the session */
  running: boolean;
  /** the provider of the account the session uses */
  provider: Provider | undefined;
  /** the parts of Settings the rule reads */
  settings: { codex_live?: boolean; claude_live_steer?: boolean; permissions?: Record<string, string> } | null;
}

/** Can the turn that runs in this session take a message mid-way?
 *  Codex: through its app-server (`turn/steer`) — every Codex turn unless
 *  Settings → Advanced → "Live answers" is off, and a Supervised one always
 *  (codex_rpc.rs). Claude: only when the experimental "take messages into a
 *  running turn" setting started the turn in live-steering mode
 *  (`claude_live_steer`, claude_steer.rs). The backend has the last word:
 *  `steer_turn` refuses a turn that isn't one of those and the chat shows why.
 *  The other CLIs have no equivalent yet. */
export function canSteer(ctx: SteerContext): boolean {
  if (!ctx.running) return false;
  if (ctx.provider === "codex") {
    return ctx.settings?.codex_live !== false || ctx.settings?.permissions?.codex === "supervised";
  }
  if (ctx.provider === "claude") return ctx.settings?.claude_live_steer === true;
  return false;
}

/** What Enter does while a turn runs (Settings → Chat, `follow_up`): "queue"
 *  waits for the turn to end, "steer" adds the message to the running turn. */
export type FollowUp = "queue" | "steer";

/** Where a message typed while a turn runs goes: the person's default, or the
 *  other one with ⌘Enter / Ctrl+Enter (`invert`). Adding to the turn needs a
 *  turn that takes mid-way input (`steerable` = canSteer) and a text-only
 *  message (the backend's `steer_turn` takes text); anything else is queued,
 *  so nothing is lost. */
export function followUpAction(o: {
  pref: FollowUp | string | null | undefined;
  invert: boolean;
  steerable: boolean;
  hasAttachments: boolean;
}): FollowUp {
  const want: FollowUp = (o.pref === "steer") !== o.invert ? "steer" : "queue";
  return want === "steer" && o.steerable && !o.hasAttachments ? "steer" : "queue";
}
