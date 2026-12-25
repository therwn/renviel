// Settings → Usage aggregation. Activity is dated per message, not per
// session: `updated_at` also moves on undo / truncate / switch / second
// opinion, and a session's lifetime totals don't belong to the day it was
// last touched — reopening a 3-week-old session used to put all of its
// messages and tokens on today's bar.
//
// Every event also knows WHO ran it. A session that switched accounts
// (Codex → Claude after a limit) spent its tokens on both, so a turn is
// attributed to the account that answered it — the reply carries its own
// provider + account label, and a reply without one (an error, a usage
// limit, a tools-only turn) belongs to whoever was in charge at that point
// of the transcript: the target of the latest switch divider before it.
import { dec } from "./locale-number";
import type { ChatMsg, Profile, Session } from "../api";
import { turnCost } from "./pricing";
import { msgProvider } from "./msg-provider";

/** compact token count — 1234 → "1.2k", 1234567 → "1.2M" */
export function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${dec((n / 1_000_000).toFixed(1))}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${dec((n / 1_000).toFixed(1))}k`;
  return String(n);
}

/** the account in charge at some point of a transcript (null = the
 *  session's own profile — resolved by the caller) */
interface Who {
  provider: string | null;
  label: string | null;
}
const NOBODY: Who = { provider: null, label: null };

/** the `from` / `to` of a switch divider (`system/switch`, JSON in `text`) */
function switchOf(m: ChatMsg): { from: Who; to: Who } | null {
  if (m.role !== "system" || m.kind !== "switch") return null;
  try {
    const j = JSON.parse(m.text) as { from?: Partial<Who>; to?: Partial<Who> };
    const who = (x?: Partial<Who>): Who => ({ provider: x?.provider ?? null, label: x?.label ?? null });
    return { from: who(j.from), to: who(j.to) };
  } catch {
    return null;
  }
}

/** one dated unit of activity: a user message, or a finished turn (its
 *  TurnMeta rides on the reply — the only per-turn token record) */
interface UsageEvent extends Who {
  /** epoch ms */
  ts: number;
  user: boolean;
  tokens: number;
  model: string | null;
  /** USD at API list prices (lib/pricing.ts), null = no listed price */
  cost: number | null;
  /** how long the agent worked (ms) — a turn's duration */
  ms: number;
}

export function sessionEvents(s: Session): UsageEvent[] {
  const out: UsageEvent[] = [];
  // before the first switch, the account in charge is that switch's `from`
  let who: Who = s.messages.map(switchOf).find((x) => x)?.from ?? NOBODY;
  for (const m of s.messages) {
    const sw = switchOf(m);
    // the account that wrote this reply (a second opinion is another
    // account's, and doesn't take over the session)
    const p = msgProvider(m);
    const own: Who | null = p ? { provider: p, label: m.profile_label ?? null } : null;
    if (sw) who = sw.to;
    else if (own && m.kind !== "second") who = own;
    // a fork starts with a copy of its parent's transcript — original ts and
    // TurnMeta (tokens) included — which the parent (or the fork it was
    // copied from) already counts. Copied messages predate the fork, its
    // own ones can't; the fork's session totals start at 0 for the same
    // reason (main.rs fork_session). A tie in the second is taken as copied:
    // a reply landing as you fork beats typing and sending within it.
    if (s.forked_from && m.ts <= s.created_at) continue;
    if (m.role === "user") {
      out.push({ ...who, ts: m.ts * 1000, user: true, tokens: 0, model: null, cost: null, ms: 0 });
    } else if (m.turn) {
      out.push({
        ...(own ?? who),
        ts: m.ts * 1000,
        user: false,
        tokens: (m.turn.tokens_in ?? 0) + (m.turn.tokens_out ?? 0),
        model: m.turn.model?.trim() || null,
        cost: turnCost(m.turn, m.ts * 1000),
        ms: m.turn.duration_ms ?? 0,
      });
    }
  }
  return out;
}

/** An account's key in a breakdown: "<provider>|p:<profile id>" for one that
 *  is still here, "<provider>|g:<label>" for one that isn't. The provider
 *  prefix lets a stacked chart colour by provider without a lookup. */
export const accountKey = (provider: string | null, who: string) => `${provider ?? "?"}|${who}`;
export const keyProvider = (key: string) => key.slice(0, key.indexOf("|"));

/** Which breakdown key an event counts under. */
export type Attribute = (s: Session, who: Who) => string;

/** by provider only (what a caller without accounts to hand gets) */
const byProvider: Attribute = (_s, who) => who.provider ?? "?";

/** By account: the reply's own account when it still exists (matched by
 *  provider + label), else the session's profile — when it is that
 *  provider's, or the event names none (a renamed account's old replies
 *  land on the account they belong to) — else the account that is gone. */
export function accountAttribution(profiles: Pick<Profile, "id" | "provider" | "label">[]): Attribute {
  return (s, who) => {
    const named = who.label != null ? profiles.find((p) => p.provider === who.provider && p.label === who.label) : undefined;
    if (named) return accountKey(named.provider, `p:${named.id}`);
    const own = profiles.find((p) => p.id === s.profile_id);
    if (own && (who.provider == null || own.provider === who.provider)) return accountKey(own.provider, `p:${own.id}`);
    return accountKey(who.provider, `g:${who.label ?? ""}`);
  };
}

/** local midnight `n` calendar days from the day of `ms` (setDate, not
 *  n × 24 h, so DST days stay whole) */
export function dayStart(ms: number, n = 0): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

const dayKey = (ms: number) => new Date(ms).toDateString();

/** what one breakdown key did inside a session's window */
export interface Share {
  tokens: number;
  cost: number;
  msgs: number;
}

export interface SessionUsage {
  session: Session;
  /** user messages sent in the window */
  msgs: number;
  tokens: number;
  /** tokens per model (`fallbackModel` for turns that reported none) */
  models: Map<string, number>;
  /** USD per model (priced turns only) */
  modelCost: Map<string, number>;
  /** the provider that ran a model's latest turn here (null = unknown) */
  modelOwner: Map<string, string | null>;
  /** USD at API list prices of the turns that have one */
  cost: number;
  /** the tokens behind `cost` (the rest has no listed price) */
  priced: number;
  /** what each account (see `Attribute`) did */
  by: Map<string, Share>;
  /** how long the agent worked (ms) */
  ms: number;
  /** local days with activity */
  days: Set<string>;
  /** earliest activity in the window (epoch ms) */
  first: number;
  /** latest activity in the window (epoch ms) */
  last: number;
}

/** The tokens a session recorded that no dated turn carries (totals
 *  backfilled from the CLI thread before per-turn tracking, turns since
 *  truncated away). */
const undated = (s: Session, events: UsageEvent[]) =>
  Math.max(0, (s.tokens_in ?? 0) + (s.tokens_out ?? 0) - events.reduce((n, e) => n + e.tokens, 0));

/** Every session with activity in [from, to) (epoch ms) and what it did
 *  there. All time (from = -Infinity) also counts the tokens no turn
 *  carries — totals backfilled from the CLI thread before per-turn
 *  tracking, turns since truncated away — which have no date. */
export function usageInWindow(
  sessions: Session[],
  from: number,
  to: number,
  fallbackModel: (s: Session) => string,
  attribute: Attribute = byProvider,
  keep?: (key: string) => boolean
): SessionUsage[] {
  const out: SessionUsage[] = [];
  for (const s of sessions) {
    const all = sessionEvents(s);
    // `keep` narrows to some accounts (the provider filter): a session that
    // switched providers counts only what the kept ones did
    const evs = all.filter((e) => e.ts >= from && e.ts < to && (!keep || keep(attribute(s, e))));
    if (!evs.length && !(from === -Infinity && undated(s, all) > 0 && (!keep || keep(attribute(s, NOBODY))))) continue;
    const u: SessionUsage = {
      session: s,
      msgs: 0,
      tokens: 0,
      models: new Map(),
      modelCost: new Map(),
      modelOwner: new Map(),
      cost: 0,
      priced: 0,
      by: new Map(),
      ms: 0,
      days: new Set(),
      first: evs.reduce((m, e) => Math.min(m, e.ts), Infinity),
      last: evs.reduce((m, e) => Math.max(m, e.ts), -Infinity),
    };
    // a session that has only undated tokens (all time) has no event to date it
    if (!evs.length) u.first = u.last = s.updated_at * 1000;
    const share = (key: string): Share => {
      let x = u.by.get(key);
      if (!x) u.by.set(key, (x = { tokens: 0, cost: 0, msgs: 0 }));
      return x;
    };
    const addTokens = (model: string, n: number, owner: string | null) => {
      u.tokens += n;
      u.models.set(model, (u.models.get(model) ?? 0) + n);
      u.modelOwner.set(model, owner);
    };
    for (const e of evs) {
      u.days.add(dayKey(e.ts));
      const key = attribute(s, e);
      if (e.user) {
        u.msgs++;
        share(key).msgs++;
      } else {
        const model = e.model ?? fallbackModel(s);
        addTokens(model, e.tokens, e.provider);
        share(key).tokens += e.tokens;
        u.ms += e.ms;
        if (e.cost != null) u.modelCost.set(model, (u.modelCost.get(model) ?? 0) + e.cost);
      }
      if (e.cost != null) {
        u.cost += e.cost;
        u.priced += e.tokens;
        share(key).cost += e.cost;
      }
    }
    if (from === -Infinity) {
      const extra = undated(s, all);
      const key = attribute(s, NOBODY);
      // no date, no turn: the session's own account gets them
      if (extra > 0 && (!keep || keep(key))) {
        addTokens(fallbackModel(s), extra, null);
        share(key).tokens += extra;
      }
    }
    out.push(u);
  }
  return out;
}

/** One row of a "where it went" list. */
export interface Slice {
  key: string;
  tokens: number;
  cost: number;
  /** sessions that did something under this key */
  sessions: number;
  msgs: number;
  /** the provider it belongs to (null = unknown) — its colour */
  provider: string | null;
}

const byTokens = (a: Slice, b: Slice) => b.tokens - a.tokens || b.sessions - a.sessions || b.msgs - a.msgs;

/** Accounts: what each key of `SessionUsage.by` did. */
export function accountSlices(usage: SessionUsage[]): Slice[] {
  const m = new Map<string, Slice>();
  for (const u of usage) {
    for (const [key, v] of u.by) {
      const e = m.get(key) ?? { key, tokens: 0, cost: 0, sessions: 0, msgs: 0, provider: keyProvider(key) };
      e.tokens += v.tokens;
      e.cost += v.cost;
      e.msgs += v.msgs;
      e.sessions++;
      m.set(key, e);
    }
  }
  return [...m.values()].sort(byTokens);
}

/** The `n` sessions that used the most tokens in the window (ties: the more recent). */
export function topSessions(usage: SessionUsage[], n: number): SessionUsage[] {
  return usage
    .filter((u) => u.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || b.last - a.last)
    .slice(0, n);
}
