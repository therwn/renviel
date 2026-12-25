// Pictures for agents (image_gen.rs): small pure helpers for the settings and the question.
import type { Profile } from "../api";
import { accountLine } from "./account-name";

/** an account as the person knows it, with its sign-in when the name isn't
 *  it already (`account-name.ts accountLine`) */
export function accountName(p: Pick<Profile, "provider" | "label" | "account_hint">, all?: readonly Pick<Profile, "provider" | "label" | "account_hint">[]): string {
  return accountLine(p, all);
}

/** the accounts that can make pictures: Codex, signed in, not with an API key
 *  (Codex offers no image tool there; the backend refuses one too) */
export function imageAccounts<P extends Pick<Profile, "provider" | "account_hint" | "auth_kind">>(profiles: P[]): P[] {
  return profiles.filter((p) => p.provider === "codex" && !!p.account_hint && p.auth_kind !== "apikey");
}
