import type { Provider, Settings } from "../api";
import { isReadOnlyPerm, providerSpec, readOnlyPermOf } from "../providers";

/** The one turn's permission a send may carry instead of the account's setting
 *  (main.rs `resolve_perm_override`): it only lowers, to the provider's
 *  read-only mode ("Suggest notes from this session", lib/suggest-notes.ts) */
export const READ_ONLY_TURN = "read-only" as const;
export type PermOverride = typeof READ_ONLY_TURN;

/** The permission mode a session's turns run in: the account's (Settings, else
 *  the provider's default), or its read-only one while the session only reads
 *  (`Session.read_only`; main.rs `Session::only_reads`). */
export function permModeFor(settings: Settings | null | undefined, provider: Provider, session?: { read_only?: boolean } | null): string {
  const own = settings?.permissions?.[provider] || providerSpec(provider).defaultPerm;
  return session?.read_only && !isReadOnlyPerm(provider, own) ? (readOnlyPermOf(provider) ?? own) : own;
}
