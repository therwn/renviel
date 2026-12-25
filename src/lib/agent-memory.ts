// What Renviel learns from how the person answers its suggestions (owner,
// 2026-11-30; kept to what changes something on 2026-12-02). One record per
// KIND of suggestion
// (lib/agents.ts SuggestTopic), not per character: turning down compact
// offers says nothing about recaps. Only from the person's answers — shown,
// accepted, "not now" — and nothing leaves the device; no model or account is
// involved, and every conclusion is a plain sentence the person can read and
// forget (Settings → Avatars → Suggestions).
//
// What it changes (only whether and when an optional suggestion comes, never
// what it says or does):
//  - turned down again and again, it backs off: 3 "not now"s in a row →
//    quiet for 2 h, then 8 h, 1 day, at most 3 days; one acceptance resets it
//    (`quietUntil`);
//  - "Don't suggest this again" stops that kind for good, until the person
//    turns it back on (`never`);
//  - one switch stops every optional suggestion (`suggestionsOn`);
//  - the compact offer learns the context fill the person likes to compact at
//    (`compactAt`): the middle of the fills they accepted at, nudged above the
//    ones they turned down, kept within 60–92 %; at 95 % and over it asks
//    whatever it learned, quiet or off.
// Suggestions that guard something (a permission, a usage limit, a folder's
// trust) or bring what was asked for (a message from another session, a task
// an agent proposed) always show; they still count.

import { OPTIONAL_TOPICS, type SuggestTopic } from "./agents";

export interface AgentRecord {
  shown: number;
  accepted: number;
  dismissed: number;
  /** "not now"s since the last acceptance */
  streak: number;
  /** quiet until (ms), 0 = not quiet */
  quietUntil: number;
  /** how many quiet spells in a row (the next one is longer) */
  spells: number;
  /** "Don't suggest this again" */
  never: boolean;
  /** context fill (%) at each accepted / turned-down compact offer, last 12 */
  acceptedAt: number[];
  declinedAt: number[];
  /** the last answer's time (ms) */
  last: number;
}

export type Outcome = "shown" | "accepted" | "dismissed";

export const QUIET_STEPS_MS = [2 * 3600e3, 8 * 3600e3, 24 * 3600e3, 72 * 3600e3] as const;
export const QUIET_AFTER = 3;
export const COMPACT_MIN = 60;
export const COMPACT_MAX = 92;
/** the offer's own line (lib/compact.ts AUTO_COMPACT_AT) until the person teaches another */
export const COMPACT_DEFAULT = 85;
const KEEP = 12;

export const emptyRecord = (): AgentRecord => ({ shown: 0, accepted: 0, dismissed: 0, streak: 0, quietUntil: 0, spells: 0, never: false, acceptedAt: [], declinedAt: [], last: 0 });

/** a record after one more outcome at `now` (`pct`: the context fill, for the compact offer) */
export function learn(r: AgentRecord, ev: Outcome, now: number, pct?: number): AgentRecord {
  const n: AgentRecord = { ...r, acceptedAt: [...r.acceptedAt], declinedAt: [...r.declinedAt] };
  if (ev === "shown") {
    n.shown++;
    return n;
  }
  n.last = now;
  if (ev === "accepted") {
    n.accepted++;
    n.streak = 0;
    n.spells = 0;
    n.quietUntil = 0;
    if (pct != null) n.acceptedAt = [...n.acceptedAt, Math.round(pct)].slice(-KEEP);
  } else {
    n.dismissed++;
    n.streak++;
    if (pct != null) n.declinedAt = [...n.declinedAt, Math.round(pct)].slice(-KEEP);
    if (n.streak >= QUIET_AFTER) {
      n.quietUntil = now + QUIET_STEPS_MS[Math.min(n.spells, QUIET_STEPS_MS.length - 1)];
      n.spells++;
      n.streak = 0;
    }
  }
  return n;
}

/** this kind of suggestion waits: backed off, or turned off for good */
export const isQuiet = (r: AgentRecord, now: number) => r.never || r.quietUntil > now;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

/** the context fill (%) the compact offer should start at for this person */
export function compactAt(r: AgentRecord): number {
  let at = COMPACT_DEFAULT;
  if (r.acceptedAt.length >= 2) at = median(r.acceptedAt) - 3;
  // turned down at a fill above it: not yet, there
  const declinedAbove = r.declinedAt.filter((p) => p >= at);
  if (declinedAbove.length >= 2) at = Math.max(at, median(declinedAbove) + 4);
  return Math.round(Math.min(COMPACT_MAX, Math.max(COMPACT_MIN, at)));
}

export type Fact = { kind: "quiet"; until: number } | { kind: "never" } | { kind: "compact"; at: number };

/** what has been learned about one kind, as facts the settings page words */
export function facts(r: AgentRecord, now: number, topic: SuggestTopic): Fact[] {
  const out: Fact[] = [];
  if (r.never) out.push({ kind: "never" });
  else if (r.quietUntil > now) out.push({ kind: "quiet", until: r.quietUntil });
  if (topic === "context" && (r.acceptedAt.length >= 2 || r.declinedAt.length >= 2)) out.push({ kind: "compact", at: compactAt(r) });
  return out;
}

// ---- the store: one record per kind, in this window's localStorage, shared
// by the app's windows through the storage event

export const MEMORY_KEY = "renviel-agent-memory";
type Store = Partial<Record<SuggestTopic, AgentRecord>>;
const EVENT = "renviel-agent-memory";

/** the characters' names before 2026-12-02: their records move to their kind */
const OLD_NAMES: Record<string, SuggestTopic> = {
  Mira: "context",
  Echo: "reminders",
  Rio: "checks",
  Orbit: "automations",
  Bora: "handoff",
  Sol: "usage",
  Zuzu: "security",
  Duo: "second",
};
const TOPICS = new Set<string>(["context", "reminders", "checks", "brief", "notes", "automations", "handoff", "usage", "security", "second"]);

export function loadMemory(): Store {
  try {
    const raw = JSON.parse(localStorage.getItem(MEMORY_KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return {};
    const out: Store = {};
    for (const [k, v] of Object.entries(raw as Record<string, Partial<AgentRecord>>)) {
      const key = (TOPICS.has(k) ? k : OLD_NAMES[k]) as SuggestTopic | undefined;
      if (!key || !v || typeof v !== "object") continue;
      const e = emptyRecord();
      out[key] = {
        ...e,
        ...v,
        never: v.never === true,
        acceptedAt: Array.isArray(v.acceptedAt) ? v.acceptedAt.filter((x) => typeof x === "number").slice(-KEEP) : [],
        declinedAt: Array.isArray(v.declinedAt) ? v.declinedAt.filter((x) => typeof x === "number").slice(-KEEP) : [],
      };
      delete (out[key] as Partial<AgentRecord> & { hours?: unknown }).hours;
    }
    return out;
  } catch {
    return {};
  }
}

function save(s: Store) {
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(s));
  } catch {
    /* it learns again next run */
  }
  window.dispatchEvent(new Event(EVENT));
}

export const recordOf = (topic: SuggestTopic): AgentRecord => loadMemory()[topic] ?? emptyRecord();

/** one more outcome for this kind of suggestion */
export function remember(topic: SuggestTopic, ev: Outcome, pct?: number, now = Date.now()): void {
  const s = loadMemory();
  s[topic] = learn(s[topic] ?? emptyRecord(), ev, now, pct);
  save(s);
}

/** "Don't suggest this again", or back on */
export function setNever(topic: SuggestTopic, never: boolean): void {
  const s = loadMemory();
  s[topic] = { ...(s[topic] ?? emptyRecord()), never, quietUntil: never ? s[topic]?.quietUntil ?? 0 : 0, streak: 0 };
  save(s);
}

/** the sessions where the person answered the notes offer
 *  (lib/suggest-notes.ts): learned about that kind, so Forget clears it too */
export const NOTES_ANSWERED_KEY = "renviel-notes-offered";

/** forget one kind, or everything */
export function forget(topic?: SuggestTopic): void {
  if (!topic || topic === "notes") {
    try {
      localStorage.removeItem(NOTES_ANSWERED_KEY);
    } catch {
      /* nothing stored */
    }
  }
  if (!topic) return save({});
  const s = loadMemory();
  delete s[topic];
  save(s);
}

// ---- the one switch for every optional suggestion

export const SUGGEST_KEY = "renviel-suggestions";

export function suggestionsOn(): boolean {
  try {
    return localStorage.getItem(SUGGEST_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setSuggestionsOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(SUGGEST_KEY);
    else localStorage.setItem(SUGGEST_KEY, "off");
  } catch {
    /* this run only */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** may an optional suggestion of this kind show now? (the switch, then its own record) */
export function mayOffer(topic: SuggestTopic, now = Date.now()): boolean {
  if ((OPTIONAL_TOPICS as readonly string[]).includes(topic) && !suggestionsOn()) return false;
  return !isQuiet(recordOf(topic), now);
}

/** called when anything here changes (this window or another) */
export function onMemory(fn: () => void): () => void {
  const st = (e: StorageEvent) => (e.key === MEMORY_KEY || e.key === SUGGEST_KEY) && fn();
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", st);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", st);
  };
}
