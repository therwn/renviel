// The composer's one picker for the account, its model and the effort (one
// short menu since 2026-12-25). The pure parts: which accounts show and in
// what order, which models the menu and "More models" list, and what a pick
// does (switch first, then the model, or the model alone).
import type { ModelInfo, Profile, Provider } from "../api";
import { PROVIDERS, providerName } from "../providers";
import { accountName } from "./account-name";
import { modelInUse, runModel, typedModelId } from "./models";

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

/** The accounts in the order the menu lists them. */
export function pickerOrder(groups: readonly PickerGroup[]): Profile[] {
  return groups.flatMap((g) => g.accounts);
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

/** the short menu's models at most (keys 1 to 4) */
export const QUICK_MAX = 4;
/** a list shorter than this needs no "last used": its first rows say it all */
export const RECENT_FROM = 6;

/**
 * The menu's first rows: at most QUICK_MAX models of the session's account.
 * The starred ones come first, then the one in use, the last few used (long
 * lists only: the first four of OpenCode's hundreds say nothing) and the CLI's
 * order fill the rest. Drawn starred first, else in the CLI's order, so a row
 * stays where it was after a pick.
 */
export function quickModels(list: ModelInfo[], starred: ModelInfo[], shown: string | null, recent: string[]): ModelInfo[] {
  const inUse = list.find((m) => m.slug === shown);
  const used = list.length < RECENT_FROM ? [] : recent.map((s) => list.find((m) => m.slug === s)).filter((m): m is ModelInfo => !!m);
  const stars = starred.slice(0, inUse && !starred.slice(0, QUICK_MAX).includes(inUse) ? QUICK_MAX - 1 : QUICK_MAX);
  const picked = [...new Set([...stars, ...(inUse ? [inUse] : []), ...used, ...list])].slice(0, QUICK_MAX);
  return [...stars, ...list.filter((m) => picked.includes(m) && !stars.includes(m))];
}

/** an account shows this many of its models under "More models"… */
export const GROUP_MAX = 4;
/** …and this many of those a search finds */
const FOUND_MAX = 50;

export interface MoreRow {
  key: string;
  account: Profile;
  /** a model to pick, an id to send as typed, or the account's other rows */
  kind: "model" | "typed" | "rest";
  slug: string;
  model?: ModelInfo;
  /** "rest": how many are left out */
  count?: number;
}
export interface MoreGroup {
  account: Profile;
  /** null while its list is read */
  list: ModelInfo[] | null;
  rows: MoreRow[];
}

/** An account as the menu's headings name it, "Claude · Work"; the provider
 *  alone once when the account wears its name. */
export const accountTitle = (p: Profile) => [...new Set([providerName(p.provider), accountName(p)])].join(" · ");

/**
 * "More models": every account's models under its name, the session's own
 * account first and without what the short menu already shows. A long list is
 * cut (another account's models stay in sight) until its "Show more" is
 * picked; an account alone is cut only while it is searched. A search looks in
 * every account and keeps the ones still being read; each of its words is in
 * the model's id or name, or starts a word of the account's heading ("grok
 * build", "copilot opus"; "gpt" isn't every model of a "ChatGPT" account). A typed id comes after
 * what was found, for the session's own account, and for one that lists
 * nothing (typing is the only way there) when it reads like an id, not a plain
 * word; found nowhere, for every account.
 */
export function moreModels(
  accounts: readonly { account: Profile; list: ModelInfo[] | null; starred: ModelInfo[] }[],
  opts: { currentId: string; quick: readonly string[]; query: string; expanded: ReadonlySet<string> },
): { groups: MoreGroup[]; typed: MoreRow[] } {
  const q = opts.query.trim().toLowerCase();
  const sorted = [...accounts].sort((a, b) => Number(b.account.id === opts.currentId) - Number(a.account.id === opts.currentId));
  const groups = sorted.map(({ account, list, starred }): MoreGroup => {
    const all = [...starred, ...(list ?? []).filter((m) => !starred.includes(m))];
    const own = account.id === opts.currentId;
    const title = accountTitle(account).toLowerCase().split(/\s+/);
    const words = q.split(/\s+/).filter((w) => !title.some((x) => x.startsWith(w)));
    const left = q
      ? all.filter((m) => {
          const name = `${m.slug} ${m.display_name} ${modelInUse(m, m.slug) ?? ""}`.toLowerCase();
          return words.every((w) => name.includes(w));
        })
      : all.filter((m) => !own || !opts.quick.includes(m.slug));
    // one row more than the cut is shown as it is: "Show 1 more" takes its place
    const most = q ? FOUND_MAX : accounts.length > 1 ? GROUP_MAX : Infinity;
    const cut = !opts.expanded.has(account.id) && left.length > most + 1 ? most : left.length;
    const rows: MoreRow[] = left.slice(0, cut).map((m) => ({ key: `${account.id}:${m.slug}`, account, kind: "model", slug: m.slug, model: m }));
    if (left.length > cut) rows.push({ key: `${account.id}::rest`, account, kind: "rest", slug: "", count: left.length - cut });
    return { account, list, rows };
  });
  const found = groups.some((g) => g.rows.length > 0);
  const typed = !q
    ? []
    : sorted.flatMap(({ account, list }): MoreRow[] => {
        const id = !found || account.id === opts.currentId || (list?.length === 0 && /[-/\d]/.test(q)) ? typedModelId(list, opts.query) : null;
        return id ? [{ key: `${account.id}::typed`, account, kind: "typed", slug: id }] : [];
      });
  return { groups: q ? groups.filter((g) => g.rows.length > 0 || g.list === null) : groups, typed };
}

/** A row that stays on its version, next to one of the same name that moves on:
 *  Claude lists "Opus" (whatever is newest, named "Opus 5.6" here) and "Opus
 *  5.6" itself. The menu says which is which. */
export function isFixedVersion(m: ModelInfo, list: ModelInfo[] | null): boolean {
  const name = modelInUse(m, m.slug);
  return m.display_name === name && !!list?.some((o) => o !== m && o.display_name !== name && modelInUse(o, o.slug) === name);
}
