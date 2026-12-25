// The composer's one picker for the account and its model (2026-11-14:
// both are chosen in one place): the accounts grouped by
// provider on one side, the browsed account's models and the effort on the
// other. The pure parts: which accounts show, in what order, and what a pick
// does (switch first, then the model, or the model alone).
import type { ModelInfo, Profile, Provider } from "../api";
import { PROVIDERS } from "../providers";
import { runModel } from "./models";

export interface PickerGroup {
  provider: Provider;
  accounts: Profile[];
}

/**
 * The accounts the picker lists, grouped by provider in the app's provider
 * order (an unknown provider last), each group in the given order: every
 * signed-in account, and the session's own even when it isn't signed in (it
 * is the one in use). The account menu listed the same ones.
 */
export function pickerGroups(profiles: readonly Profile[], currentId: string | null | undefined): PickerGroup[] {
  const shown = profiles.filter((p) => p.id === currentId || !!p.account_hint);
  const rank = (p: Provider) => {
    const i = PROVIDERS.findIndex((s) => s.id === p);
    return i < 0 ? PROVIDERS.length : i;
  };
  const groups: PickerGroup[] = [];
  for (const p of shown) {
    const g = groups.find((x) => x.provider === p.provider);
    if (g) g.accounts.push(p);
    else groups.push({ provider: p.provider, accounts: [p] });
  }
  return groups.sort((a, b) => rank(a.provider) - rank(b.provider));
}

/** The accounts in the order the keyboard walks them (↑ / ↓). */
export function pickerOrder(groups: readonly PickerGroup[]): Profile[] {
  return groups.flatMap((g) => g.accounts);
}

/** One step through `order` from `id` (wrapping), or the first. */
export function stepAccount(order: readonly Profile[], id: string | null | undefined, delta: number): Profile | null {
  if (!order.length) return null;
  const i = order.findIndex((p) => p.id === id);
  if (i < 0) return order[0];
  return order[(i + delta + order.length) % order.length];
}

export interface PickPlan {
  /** switch the session to this account first (the usual handoff), or none */
  switchTo: string | null;
  /** then the session's model; null = the account's default (what it runs
   *  when the session picks none) */
  model: string | null;
}

/**
 * What picking `slug` among `target`'s models does. The session's own
 * account: the model is set. Another account: the session switches to it
 * (refused mid-turn by the switch itself) and then ALWAYS takes a model, since
 * the switch alone may leave one behind: an account of the same provider keeps
 * the session's model and effort (main.rs `switch_provider`), and going back to
 * the account a switch came from restores that account's. The picked model is
 * set, or null when it is the one the target runs anyway (`targetDefault`, its
 * Settings default or endpoint model, else the row its listing marks): the
 * session then follows that default, as a plain switch to it does.
 */
export function pickPlan(
  target: Pick<Profile, "id">,
  currentId: string | null | undefined,
  slug: string,
  targetDefault: string | null,
  targetModels: ModelInfo[] | null,
): PickPlan {
  if (target.id === currentId) return { switchTo: null, model: slug };
  return { switchTo: target.id, model: runModel(targetDefault, targetModels) === slug ? null : slug };
}
