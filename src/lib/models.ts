import { useEffect, useState, useSyncExternalStore } from "react";
import { api, type ModelInfo, type Profile, type Provider, type Settings } from "../api";
import { providerSpec } from "../providers";
import type { I18nKey } from "../i18n";

// Model catalogs for the composer picker, ⌘K and Settings → Models.

/** A listing spawns the provider CLI as that account (seconds, sometimes
 *  the network) — reuse it per account for a while. Empty or failed
 *  listings aren't kept, so the next open retries. */
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; list: Promise<ModelInfo[]> }>();
/** the last list each account gave, shown while it is read again */
const last = new Map<string, ModelInfo[]>();

/** The catalog as `profileId`'s account sees it (no profile: the first
 *  signed-in one of the provider, see main::list_models). */
export function loadModels(provider: Provider, profileId?: string | null): Promise<ModelInfo[]> {
  const key = `${provider}\n${profileId ?? ""}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.list;
  const drop = () => {
    if (cache.get(key)?.list === list) cache.delete(key);
  };
  const list: Promise<ModelInfo[]> = api.listModels(provider, profileId ?? undefined).then(
    (ms) => {
      if (!ms.length) drop();
      // (an answer from before the account signed in again names nothing)
      else if (cache.get(key)?.list === list) last.set(key, ms);
      return ms;
    },
    (e) => {
      drop();
      throw e;
    },
  );
  cache.set(key, { at: Date.now(), list });
  return list;
}

/** An account's models for a view: at once the list it gave last (this run's,
 *  else the one kept on disk for the installed CLI: api.lastModels starts
 *  nothing), then what its CLI says now, which can take seconds. The model in
 *  use so has its name from the first moment. Returns the way to stop. */
export function watchModels(provider: Provider, profileId: string, show: (list: ModelInfo[]) => void): () => void {
  let stopped = false;
  let read = false;
  const before = last.get(`${provider}\n${profileId}`);
  let seen = before;
  if (seen) show(seen);
  // signed in again in this run: the kept list is from before
  else if (!versions.has(profileId))
    void api.lastModels(profileId).then(
      (list) => {
        if (stopped || read || !list.length) return;
        seen = list;
        show(seen);
      },
      () => {},
    );
  loadModels(provider, profileId).then(
    (list) => {
      read = true;
      if (!stopped) show(list);
    },
    () => {
      read = true;
      if (!stopped) show(seen ?? []);
    },
  );
  return () => {
    stopped = true;
  };
}

/** Several accounts' lists for one view ("More models"): the kept ones at once
 *  (nothing is started for those), then each account's CLI asked in turn, one
 *  at a time, so opening a menu never starts a CLI per account together.
 *  Stops asking when the view closes. */
export function watchModelLists(accounts: readonly Pick<Profile, "id" | "provider">[], show: (id: string, list: ModelInfo[]) => void): () => void {
  let stopped = false;
  const seen = new Map<string, ModelInfo[]>();
  const give = (id: string, list: ModelInfo[]) => {
    seen.set(id, list);
    if (!stopped) show(id, list);
  };
  const kept = accounts.map(async (a) => {
    const before = last.get(`${a.provider}\n${a.id}`);
    if (before) return give(a.id, before);
    // signed in again in this run: the kept list is from before
    if (versions.has(a.id)) return;
    const list = await api.lastModels(a.id).catch(() => []);
    if (list.length) give(a.id, list);
  });
  void (async () => {
    await Promise.all(kept);
    // those with nothing to show yet first
    for (const a of [...accounts].sort((x, y) => Number(seen.has(x.id)) - Number(seen.has(y.id)))) {
      if (stopped) return;
      const list = await loadModels(a.provider, a.id).catch(() => []);
      give(a.id, list.length ? list : (seen.get(a.id) ?? []));
    }
  })();
  return () => {
    stopped = true;
  };
}

const versions = new Map<string, number>();
const watchers = new Set<() => void>();

/** An account signed in, or to one more service: what it was listed before is
 *  no longer its list, and whoever shows it reads it again. */
export function forgetModels(profileId: string) {
  // (a list without an account is the first signed-in one's)
  for (const m of [cache, last]) for (const key of [...m.keys()]) if (key.endsWith(`\n${profileId}`) || key.endsWith("\n")) m.delete(key);
  versions.set(profileId, (versions.get(profileId) ?? 0) + 1);
  watchers.forEach((f) => f());
}

/** changes when `profileId`'s models are to be read again */
export function useModelsVersion(profileId: string | null | undefined): number {
  return useSyncExternalStore(
    (f) => {
      watchers.add(f);
      return () => watchers.delete(f);
    },
    () => versions.get(profileId ?? "") ?? 0,
  );
}

/** The catalog of `provider` as `profileId` sees it, for a view that shows
 *  the model in use (null = loading, or no account). */
export function useAccountModels(provider: Provider | null | undefined, profileId: string | null | undefined): ModelInfo[] | null {
  const key = provider && profileId ? `${provider}\n${profileId}` : "";
  const [got, setGot] = useState<{ key: string; list: ModelInfo[] } | null>(null);
  const at = useModelsVersion(profileId);
  useEffect(() => {
    if (!provider || !profileId) return;
    return watchModels(provider, profileId, (list) => setGot({ key, list }));
  }, [key, provider, profileId, at]);
  return got?.key === key && key ? got.list : null;
}

/** The model a session's CLI setup names (main::session_configured_model):
 *  `{model: null}` = something picks that can't be named, null = nothing. */
export type Configured = { model: string | null } | null | undefined;

const configuredCache = new Map<string, { at: number; got: Promise<{ model: string | null } | null> }>();

/** What the session's account and folder settings name, read again when the
 *  session's account or folder changes (and after 30 s). undefined while it
 *  is read. */
export function useConfiguredModel(sessionId: string | null | undefined, profileId: string | null | undefined, workdir: string | null | undefined): Configured {
  const key = sessionId ? `${sessionId}\n${profileId ?? ""}\n${workdir ?? ""}` : "";
  const [got, setGot] = useState<{ key: string; v: { model: string | null } | null } | null>(null);
  useEffect(() => {
    if (!key || !sessionId) return;
    let hit = configuredCache.get(key);
    if (!hit || Date.now() - hit.at > 30_000) {
      hit = { at: Date.now(), got: api.sessionConfiguredModel(sessionId).catch(() => null) };
      configuredCache.set(key, hit);
    }
    let stale = false;
    void hit.got.then((v) => !stale && setGot({ key, v }));
    return () => {
      stale = true;
    };
  }, [key, sessionId]);
  return got?.key === key ? got.v : undefined;
}

/** Test hook — forget every cached listing. */
export function clearModelCache() {
  cache.clear();
  last.clear();
  versions.clear();
}

/** Weakest to strongest, for a set put together from several lists; thinking
 *  off comes first. */
const EFFORT_ORDER = ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/**
 * A level that turns the model's thinking off, shown as "Off": Renviel's
 * "off" for Claude (only on a model its CLI lists with `supportsThinkingOff`,
 * sent as `MAX_THINKING_TOKENS=0`), Pi's own `--thinking off`, and the "none"
 * of Codex and Copilot (where the model's list holds it). Never a level
 * a list lacks: the pickers only ever show a model's own levels.
 */
export function isThinkingOff(level: string | null | undefined): boolean {
  const v = (level ?? "").toLowerCase();
  return v === "off" || v === "none";
}

/** Codex's day-long mode of work, sent where a level goes (catalog.rs
 *  CODEX_PERSISTENT). Never one of a model's levels here: offered on its own
 *  once it is on in Settings, on a model that lists it. */
export const PERSISTENT = "persistent";

type PersistentSettings = Pick<Settings, "codex_persistent" | "codex_live"> & { permissions?: Settings["permissions"] };

/** Whether the chat may offer it: the switch, and a turn that can be steered
 *  and stopped (engine::effort_for_model has the same rule) */
export function persistentAllowed(s: PersistentSettings | null | undefined): boolean {
  return !!s?.codex_persistent && (s.codex_live !== false || s.permissions?.codex === "supervised");
}

/** Whether a session with `effort` runs in it, on `model` */
export function runsPersistent(effort: string | null | undefined, allowed: boolean, model: ModelInfo | undefined): boolean {
  return effort === PERSISTENT && allowed && !!model?.persistent;
}

/** The name a level is shown by; null = a level of the model's own (shown
 *  as the CLI spells it). Both spellings of thinking off read "Off". */
export function effortNameKey(level: string | null | undefined): I18nKey | null {
  if (isThinkingOff(level)) return "chat.effort.name.off";
  switch ((level ?? "").toLowerCase()) {
    case "minimal":
      return "chat.effort.name.minimal";
    case "low":
      return "chat.effort.name.low";
    case "medium":
      return "chat.effort.name.medium";
    case "high":
      return "chat.effort.name.high";
    case "xhigh":
      return "chat.effort.name.xhigh";
    case "max":
      return "chat.effort.name.max";
    case "ultra":
      return "chat.effort.name.ultra";
    case PERSISTENT:
      return "chat.effort.name.persistent";
    default:
      return null;
  }
}

/** A level as people read it: through effortNameKey, or as the CLI spells it.
 *  The composer's picker, Settings → Models → Default effort and Settings →
 *  History all name a level this way, so thinking off reads "Off" in each. */
export function effortLabel(level: string | null | undefined, t: (key: I18nKey) => string): string {
  const key = effortNameKey(level);
  return key ? t(key) : (level ?? "");
}

/** The model that answered, as people say it, from its id alone (a turn keeps
 *  the id; the account's list may have changed since): "claude-opus-5-6" →
 *  "Opus 5.6", "gpt-6.3-astra" → "GPT-6.3-Astra", "grok-4.7" → "Grok 4.7".
 *  Another vendor's id stays. */
export function modelName(id: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{6,})?(?:\[[^\]]*\])?$/i.exec(id.trim());
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  if (/^gpt-[\w.-]+$/i.test(id)) return id.replace(/^gpt/i, "GPT").replace(/-([a-z])/g, (_, c: string) => `-${c.toUpperCase()}`);
  const grok = /^grok-(\d+(?:\.\d+)*)$/i.exec(id.trim());
  if (grok) return `Grok ${grok[1]}`;
  return id;
}

/** The model in use as the composer's button, the overview and Settings name
 *  it, with its version: Claude Code lists its aliases bare ("Opus") and says
 *  what one runs today at the head of the description ("Opus 5.6 · For …").
 *  The list's own rows keep the bare name (the alias moves on with the next
 *  version; the row with the version stays on it). */
export function modelInUse(info: Pick<ModelInfo, "display_name" | "description"> | undefined, slug: string): string {
  // a row that only repeats its id (an endpoint's model, one a settings file names)
  if (!info || info.display_name === slug) return modelName(slug);
  // "Opus" + "Opus 5.6 · For …"; an older CLI's "Opus (1M context)" + "Opus 5 with 1M context · …"
  const [family, ...rest] = info.display_name.split(" ");
  const [head] = info.description.split(" · ");
  if (/^\d/.test(rest[0] ?? "") || !head.startsWith(`${family} `)) return info.display_name;
  const version = /^(\d+(?:\.\d+)*)(?: with .*)?$/.exec(head.slice(family.length + 1));
  return version ? [family, version[1], ...rest].join(" ") : info.display_name;
}

/** Where a list's unnamed default sits (no session, Settings or model level):
 *  the middle of the levels that think, so a leading Off doesn't move it. */
export function middleEffortIndex(options: string[]): number {
  const on = options.filter((e) => !isThinkingOff(e));
  if (!on.length) return 0;
  return options.indexOf(on[Math.floor(Math.max(1, on.length - 1) / 2)]);
}

/**
 * Effort levels that can be picked when `model` runs (the session's pick or
 * the Settings default; null = whatever model the CLI defaults to):
 * - a listed model → its own levels (codex supported_reasoning_levels,
 *   opencode variants, the provider's flag set for static catalogs)
 * - a set model the list doesn't hold (saved from an older list, or typed) →
 *   the provider's flag set plus every level a listed model takes, except
 *   Claude's Off (`onlyWhereListed`). The
 *   backend sends ANY level for a model it doesn't know
 *   (engine::applied_effort), so the picker has to show what is being sent
 *   and let the person change it; it once offered only what every listed
 *   model takes, which on Claude is nothing (Haiku has no levels): no effort
 *   control, while the saved effort still went out
 * - no model picked, and the CLI's listing names its default (claude,
 *   grok: `cli_default`) → that model's levels
 * - no model picked otherwise → only the levels EVERY listed model takes, so
 *   the pick is valid whichever model the CLI falls back to
 * - no list (the CLI couldn't enumerate) → the provider's flag set
 * `models` null = still loading → nothing known yet.
 */
/** The model a turn of this account runs when its session picks none
 *  (engine::model_for_profile): an endpoint account's own model, else the
 *  Settings default of its provider; null = the CLI picks its own. What the
 *  pickers, the context ring and the compact offer compare against. */
export function defaultModelFor(
  profile: Pick<Profile, "provider" | "endpoint"> | undefined,
  models: Settings["models"] | undefined,
): string | null {
  if (!profile) return null;
  if (profile.endpoint) return profile.endpoint.model?.trim() || null;
  return models?.[profile.provider]?.trim() || null;
}

/**
 * The model the pickers show as selected (there is no "Auto" row), always
 * the one the turn runs:
 * `effective` (the session's pick, else the Settings default or an endpoint's
 * own model, see `defaultModelFor`), else the row the account's listing marks
 * (`cli_default`: the CLI's own default, or the model its own setup names, see
 * catalog::configured_model), which the turn sends or the CLI runs by itself,
 * else `lastRun`, the model the CLI reported for the session's last turn
 * (`session.last_model`: a list that marks none, such as OpenCode's or
 * Copilot's, runs the CLI's own pick, which Renviel can't know before it ran;
 * the same for a setup that can't be named, and until a first list is read).
 * null = nothing to name: no turn ran yet, and the list is loading, is empty
 * or marks none ("Chosen by the CLI").
 * A list's first row is never shown as selected: nothing would send it.
 */
export function shownModel(
  effective: string | null | undefined,
  models: ModelInfo[] | null,
  lastRun?: string | null,
  configured?: Configured,
): string | null {
  if (effective) return effective;
  // the session's CLI setup (a project's .claude/settings.json or
  // .codex/config.toml) runs before the listing's mark
  if (configured) return configured.model ?? (lastRun || null);
  return models?.find((m) => m.cli_default)?.slug ?? (lastRun || null);
}

/**
 * The model a turn really asks for (engine::model_for_profile): `effective`,
 * else the CLI-marked row, which the backend then sends; an unmarked first
 * row is only shown (sending it would pick a model the CLI wouldn't), so it
 * counts as unknown here. What the context ring compares a reading against.
 */
export function runModel(effective: string | null | undefined, models: ModelInfo[] | null, configured?: Configured): string | null {
  if (effective) return effective;
  if (configured) return configured.model;
  return models?.find((m) => m.cli_default)?.slug || null;
}

/** The effort level the pickers show for `model`: the session's, else the
 *  Settings default, else the model's own default level, each only when the
 *  model takes it; else the middle of its levels (a model that names no
 *  default of its own). null = the model has no level to show. */
export function shownEffort(
  options: string[],
  session: string | null | undefined,
  settings: string | null | undefined,
  modelDefault: string | null | undefined,
): string | null {
  const has = (e: string | null | undefined): e is string => !!e && options.includes(e);
  if (has(session)) return session;
  if (has(settings)) return settings;
  if (has(modelDefault)) return modelDefault;
  return options[middleEffortIndex(options)] ?? null;
}

/** Whose levels a session may pick from: the model shown, but where the CLI's
 *  own setup picks one that can't be named the turn asks for none, and only
 *  the levels every listed model takes are sent (engine::effort_for_model):
 *  the last turn's model is a name there, not a promise. */
export function effortModel(effective: string | null | undefined, shown: string | null, configured?: Configured): string | null {
  return !effective && configured && !configured.model ? null : shown;
}

export function effortOptionsFor(
  provider: Provider,
  models: ModelInfo[] | null,
  model: string | null,
): string[] {
  const spec = providerSpec(provider);
  if (!spec.effort || !models) return [];
  const own = model ? models.find((m) => m.slug === model) : undefined;
  if (own) return own.efforts;
  const flags = spec.effortFallback ?? [];
  if (!models.length) return [...flags];
  // Claude's Off is Renviel's own level, valid only on a model whose listing
  // allows it: never offered for a model nobody listed (engine::effort_for_model
  // drops it there too, since an always-thinking model would keep thinking)
  if (model) return orderEfforts([...flags, ...models.flatMap((m) => m.efforts)]).filter((e) => !onlyWhereListed(provider, e));
  const byDefault = models.find((m) => m.cli_default);
  if (byDefault) return byDefault.efforts;
  const [first, ...rest] = models;
  return first.efforts.filter((e) => rest.every((m) => m.efforts.includes(e)));
}

/** A level Renviel adds itself to a model the CLI lists as able to take it
 *  (catalog::parse_claude_models: Claude's `off`), so it can't be guessed
 *  for a model the list doesn't hold. Pi's `off` and the `none` of Codex and
 *  Copilot are the CLIs' own levels and pass like any other. */
function onlyWhereListed(provider: Provider, level: string): boolean {
  return provider === "claude" && level === "off";
}

/** Each level once, weakest first; a level outside the usual scale (a
 *  model's own, like grok's "deep") keeps its place after them. */
function orderEfforts(levels: string[]): string[] {
  const rank = (e: string) => {
    const i = EFFORT_ORDER.indexOf(e);
    return i < 0 ? EFFORT_ORDER.length : i;
  };
  return [...new Set(levels)].sort((a, b) => rank(a) - rank(b));
}

/**
 * The id the picker's box offers to use as typed: any non-empty id without
 * whitespace or leading `-` that isn't a listed model already (a listed one has its own
 * row). A CLI's list can lag behind what the CLI accepts (a new model, a
 * dated id, another alias), so typing is always possible, not only when the
 * CLI listed nothing. `models` null = still loading → nothing yet.
 */
export function typedModelId(models: ModelInfo[] | null, query: string): string | null {
  const id = query.trim();
  // an id that starts with `-` would be one more option on the CLI's command line
  if (!models || !id || /\s/.test(id) || id.startsWith("-")) return null;
  return models.some((m) => m.slug === id) ? null : id;
}

/**
 * The model that will run (`effective` = the session's pick, else the
 * Settings default) when the CLI's own list doesn't hold it: saved from an
 * older list, or typed. It stays selected and is sent as it is; the picker
 * only says so. Never while loading or when the CLI listed nothing (then
 * nothing can be "missing from the list").
 */
export function unlistedModel(models: ModelInfo[] | null, effective: string | null | undefined): string | null {
  if (!models || !models.length || !effective) return null;
  return models.some((m) => m.slug === effective) ? null : effective;
}

// ---- favourite models (Settings `model_favorites`, the picker's star)

/** how many models may be starred (model.rs FAVORITES_MAX) */
export const FAVORITES_MAX = 30;

type Favorites = Settings["model_favorites"];

/** is this provider's model starred? */
export function isFavorite(favs: Favorites, provider: Provider, slug: string): boolean {
  return (favs ?? []).some((f) => f.provider === provider && f.model === slug);
}

/** The list with the star flipped: a newly starred model goes last (the
 *  Favourites section keeps the order they were starred in); past
 *  FAVORITES_MAX the oldest star goes. An id that could never be sent (a
 *  leading `-`, whitespace) is never starred. */
export function toggleFavorite(favs: Favorites, provider: Provider, slug: string): NonNullable<Favorites> {
  const list = favs ?? [];
  if (isFavorite(list, provider, slug)) return list.filter((f) => !(f.provider === provider && f.model === slug));
  if (!slug || slug.startsWith("-") || /\s/.test(slug) || slug.length > 200) return list;
  return [...list, { provider, model: slug }].slice(-FAVORITES_MAX);
}

/** The starred models of `provider` the list holds, in the order they were
 *  starred (a star whose model the CLI no longer lists isn't shown). */
export function favoriteModels(favs: Favorites, provider: Provider, list: ModelInfo[] | null): ModelInfo[] {
  if (!list?.length) return [];
  const out: ModelInfo[] = [];
  for (const f of favs ?? []) {
    if (f.provider !== provider) continue;
    const m = list.find((x) => x.slug === f.model);
    if (m && !out.includes(m)) out.push(m);
  }
  return out;
}
