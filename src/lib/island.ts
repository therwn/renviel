// The notch island's data (macOS; island.rs shows it, components/NotchIsland.tsx
// draws it). Pure: the main window turns its attention map into the list the
// island shows (`islandFeed`), the island counts and orders it.
import type { Profile, Provider, Session } from "../api";
import type { Attention, AttentionReason } from "./attention";
import { attentionRank } from "./attention";
import { tightestWindow } from "./quota-warn";
import { lastActivity, type Activity } from "./session-row";
import { uniqueAccountName } from "./account-name";
import { sessionTitle } from "@/lib/session-title";

export type IslandState = "running" | "needs-you" | "error";

export interface IslandItem {
  session_id: string;
  title: string;
  /** the account's name */
  label: string;
  provider: Provider;
  state: IslandState;
  reason: AttentionReason | null;
}

/** What the island offers while nothing runs, by where the person is:
 *  `setup` = no signed-in account yet (a first launch), `start` = accounts but
 *  no session yet, `idle` = in use, nothing running right now. */
export type IdleKind = "setup" | "start" | "idle";

/** a signed-in account and its tightest limit window (a snapshot, never a live read) */
export interface IslandAccount {
  provider: Provider;
  label: string;
  /** used share of the tightest live window, 0–100; null = no limit data */
  used: number | null;
  window_minutes: number | null;
  resets_at: string | null;
}

export interface IslandRecent {
  session_id: string;
  title: string;
  provider: Provider;
  label: string;
  /** last activity, epoch ms */
  at: number;
}

export interface IslandIdle {
  kind: IdleKind;
  accounts: IslandAccount[];
  recent: IslandRecent[];
}

export interface IslandFeed {
  items: IslandItem[];
  /** what to offer while `items` is empty (null before the lists loaded) */
  idle: IslandIdle | null;
}

/** island.rs `Geometry`: where the pill sits (points) */
export interface IslandGeometry {
  pill_w: number;
  pill_h: number;
  /** the hardware notch in the pill's middle (0 = a screen without one) */
  notch_w: number;
  /** the first-launch pill: wider wings for the icon and the name */
  setup_pill_w: number;
  win_w: number;
  win_h: number;
}

export interface IslandView {
  feed: IslandFeed;
  geometry: IslandGeometry | null;
  expanded: boolean;
}

/** island.rs MAX_ITEMS / MAX_ACCOUNTS / MAX_RECENT */
export const ISLAND_MAX_ITEMS = 30;
export const ISLAND_MAX_ACCOUNTS = 6;
export const ISLAND_MAX_RECENT = 3;

const SHOWN: readonly string[] = ["needs-you", "error", "running"];

/** An account's name as the sidebar shows it (`account-name.ts accountName`):
 *  an auto-named account ("Anthropic", "Anthropic 2") by its sign-in (the
 *  email), a name the person gave as it is; the label too when another
 *  account in `all` would read the same (`uniqueAccountName`). */
export function islandAccountName(
  p: Pick<Profile, "provider" | "label" | "account_hint"> & { id?: string },
  all?: readonly (Pick<Profile, "provider" | "label" | "account_hint"> & { id?: string })[]
): string {
  return uniqueAccountName(p, all);
}

/** The sessions worth following, the loudest first (what waits on the person,
 *  then what failed, then what runs), the most recently active first within a
 *  state. A session whose account is gone is left out (nothing to name). */
export function islandFeed(
  sessions: readonly (Pick<Session, "id" | "title" | "profile_id" | "updated_at"> & Activity)[],
  profiles: readonly Pick<Profile, "id" | "provider" | "label" | "account_hint" | "quota">[],
  byId: ReadonlyMap<string, Attention>,
  now = Date.now()
): IslandFeed {
  const byProfile = new Map(profiles.map((p) => [p.id, p]));
  const items = sessions
    .map((s) => ({ s, a: byId.get(s.id), p: byProfile.get(s.profile_id) }))
    .filter((x) => x.a && x.p && SHOWN.includes(x.a.state))
    .sort((x, y) => attentionRank(x.a!.state) - attentionRank(y.a!.state) || y.s.updated_at - x.s.updated_at)
    .slice(0, ISLAND_MAX_ITEMS)
    .map(({ s, a, p }) => ({
      session_id: s.id,
      title: sessionTitle(s.title),
      label: islandAccountName(p!, profiles),
      provider: p!.provider,
      state: a!.state as IslandState,
      reason: a!.reason,
    }));
  return { items, idle: islandIdle(sessions, profiles, now) };
}

/** The idle scenario: which one the person is in, their accounts' tightest limits
 *  and the sessions they last worked in. */
export function islandIdle(
  sessions: readonly (Pick<Session, "id" | "title" | "profile_id" | "updated_at"> & Activity)[],
  profiles: readonly Pick<Profile, "id" | "provider" | "label" | "account_hint" | "quota">[],
  now = Date.now()
): IslandIdle {
  const signedIn = profiles.filter((p) => !!p.account_hint);
  const kind: IdleKind = !signedIn.length ? "setup" : !sessions.length ? "start" : "idle";
  const accounts = signedIn.slice(0, ISLAND_MAX_ACCOUNTS).map((p) => {
    const w = tightestWindow(p.quota, now);
    return {
      provider: p.provider,
      label: islandAccountName(p, profiles),
      used: w ? Math.min(100, Math.max(0, Number(w.used_percent))) : null,
      window_minutes: w?.window_minutes ?? null,
      resets_at: w?.resets_at ?? null,
    };
  });
  const byProfile = new Map(profiles.map((p) => [p.id, p]));
  const recent = sessions
    .map((s) => ({ s, p: byProfile.get(s.profile_id), at: lastActivity(s) }))
    .filter((x) => x.p)
    .sort((a, b) => b.at - a.at)
    .slice(0, ISLAND_MAX_RECENT)
    .map(({ s, p, at }) => ({ session_id: s.id, title: sessionTitle(s.title), provider: p!.provider, label: islandAccountName(p!, profiles), at }));
  return { kind, accounts, recent };
}

export interface IslandCounts {
  "needs-you": number;
  error: number;
  running: number;
  /** the loudest state present, null for an empty feed */
  top: IslandState | null;
}

export function islandCounts(items: readonly Pick<IslandItem, "state">[]): IslandCounts {
  const c: IslandCounts = { "needs-you": 0, error: 0, running: 0, top: null };
  for (const i of items) c[i.state]++;
  c.top = c["needs-you"] ? "needs-you" : c.error ? "error" : c.running ? "running" : null;
  return c;
}

/** the states present, loudest first (one dot each on the pill) */
export const islandStates = (c: IslandCounts): IslandState[] =>
  (["needs-you", "error", "running"] as const).filter((s) => c[s] > 0);

/** "4:05" / "1:02:09" */
export function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
