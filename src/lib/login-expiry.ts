// When an account's CLI sign-in ends, as Claude Code reports it on every turn
// (`credential_expires_at`, kept as Profile.login_expires_at). The account
// rows warn ahead of it instead of the first turn after failing.
import type { I18nKey } from "../i18n";

/** how many days ahead the rows start to warn */
export const LOGIN_WARN_DAYS = 10;

/** Whole days until the sign-in ends (0 = today, negative = ended), or null
 *  when it is unknown, far off, or the account isn't signed in. */
export function loginEndsIn(p: { login_expires_at?: number | null; account_hint?: string | null }, now = Date.now()): number | null {
  const at = p.login_expires_at;
  if (!at || !p.account_hint) return null;
  const days = Math.floor((at * 1000 - now) / 86_400_000);
  return days <= LOGIN_WARN_DAYS ? days : null;
}

/** the warning's words */
export function loginEndText(days: number, t: (k: I18nKey, v?: Record<string, string | number>) => string): string {
  if (days < 0) return t("login.ended");
  if (days === 0) return t("login.endsToday");
  return t(days === 1 ? "login.endsInOne" : "login.endsIn", { n: days });
}
