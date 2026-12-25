import { dec } from "./locale-number";
import type { Profile, Provider, TerminalSession } from "../api";
import { foldCase, foldIncludes } from "./search";

/** the accounts a terminal session can be continued with: the signed-in ones */
export const importTargets = (profiles: Profile[]): Profile[] => profiles.filter((p) => p.account_hint);

/** The account an import goes to. `choice` is an account id or "auto": the
 *  first signed-in account of the session's own provider (its CLI resumes its
 *  own transcript), else the first signed-in account (another provider
 *  continues from a handoff note). `home` = the account the chat's folder
 *  starts on by default: it goes before the others of its provider, and
 *  before all when none of the session's own provider is signed in. */
export function importTarget(row: Pick<TerminalSession, "provider">, profiles: Profile[], choice: string, home: Profile | null = null): Profile | null {
  const ok = importTargets(profiles);
  if (choice !== "auto") return ok.find((p) => p.id === choice) ?? null;
  if (home?.account_hint && home.provider === row.provider) return home;
  return ok.find((p) => p.provider === row.provider) ?? (home?.account_hint ? home : null) ?? ok[0] ?? null;
}

/** "native": the account's CLI continues the very same session;
 *  "note": another provider carries on from a handoff note */
export function importMode(row: Pick<TerminalSession, "provider">, target: Profile | null, native = true): "native" | "note" {
  return native && target && target.provider === row.provider ? "native" : "note";
}

/** title / folder search (case and Turkish dotted-I folded, like every search box) and a provider filter */
export function filterSessions(list: TerminalSession[], query: string, provider: "all" | Provider): TerminalSession[] {
  const q = foldCase(query.trim()); // folded once, not per row
  return list.filter((s) => (provider === "all" || s.provider === provider) && (!q || foldIncludes(`${s.title} ${s.cwd}`, q)));
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${dec((bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0))} MB`;
  return `${dec((bytes / (1024 * 1024 * 1024)).toFixed(1))} GB`;
}
