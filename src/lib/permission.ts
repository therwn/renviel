import type { ChatMsg, Provider, Settings } from "../api";
import { isReadOnlyPerm, providerSpec, readOnlyPermOf } from "../providers";

// Cursor's headless `-p` mode has no way to ask: a tool that needs a go-ahead
// (shell, web search / fetch) is declined and the model says it "was rejected".
// The runner records that as a `system/permission` row (text = the CLI's own
// one-line record of what it wanted, detail = "web" | "shell" | "other") and
// the chat shows a card at the end of the turn. "Allow and retry" sends the
// SAME request again with Cursor's `--force` for that one turn only
// (`perm_override`); the stored setting is never changed.

/** the override that raises (Cursor, the card below) */
export const PERM_OVERRIDE = "force" as const;
/** the override that lowers: the provider's read-only mode for one turn
 *  ("Suggest notes from this session", lib/suggest-notes.ts) */
export const READ_ONLY_TURN = "read-only" as const;
/** what a send may carry (main.rs `resolve_perm_override`) */
export type PermOverride = typeof PERM_OVERRIDE | typeof READ_ONLY_TURN;

/** The permission mode a session's turns run in: the account's (Settings, else
 *  the provider's default), or its read-only one while the session only reads
 *  (`Session.read_only`; main.rs `Session::only_reads`). */
export function permModeFor(settings: Settings | null | undefined, provider: Provider, session?: { read_only?: boolean } | null): string {
  const own = settings?.permissions?.[provider] || providerSpec(provider).defaultPerm;
  return session?.read_only && !isReadOnlyPerm(provider, own) ? (readOnlyPermOf(provider) ?? own) : own;
}

export type PermissionKind = "web" | "shell" | "other";

export interface PermissionCard {
  kind: PermissionKind;
  /** the CLI's own one-line record of the request ("" when it gave none) */
  detail: string;
  /** index of the card's row in the transcript */
  index: number;
  /** key for "Not now" (the row's time) */
  key: number;
  /** whether "Allow and retry" is offered */
  canAllow: boolean;
}

/** modes where the agent may not change anything: only the explanation shows */
const READ_ONLY_MODES = new Set(["ask", "plan"]);

const kindOf = (d: string | null | undefined): PermissionKind => (d === "web" || d === "shell" ? d : "other");

/** The card for a session, or null: the transcript ends at a permission row
 *  (a second opinion and the hidden summary row don't count), nothing runs,
 *  and the account is Cursor's. `mode` = the account's effective permission
 *  (settings, else the provider default). Allow is offered only for Cursor in a
 *  mode that can still change: never read-only (ask / plan), and not when
 *  everything is allowed already (force). */
export function permissionCard(
  messages: readonly ChatMsg[],
  o: { running: boolean; provider: Provider; mode: string },
): PermissionCard | null {
  if (o.running || o.provider !== "cursor") return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "agent" && m.kind === "second") continue;
    if (m.role === "system" && m.kind === "turn") continue;
    if (m.role === "system" && m.kind === "permission") {
      return {
        kind: kindOf(m.detail),
        detail: m.text,
        index: i,
        key: m.ts,
        canAllow: !READ_ONLY_MODES.has(o.mode) && o.mode !== PERM_OVERRIDE,
      };
    }
    return null;
  }
  return null;
}
