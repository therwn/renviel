import { useSyncExternalStore } from "react";

// "Seen" ticks of the "All diffs" page (components/AllDiffs.tsx), per session
// and viewer. A tick holds what was read, not the file's name: the hash of the
// file's diff. A change that moves on is unseen again by itself, and the same
// change counts as seen in every scope that shows it.

export const SEEN_STORE = "renviel-diff-seen";
/** the newest this many sessions keep their ticks, each this many */
export const MAX_SESSIONS = 50;
export const MAX_SEEN = 500;

type Entry = { s: string; h: string[] };

/** cyrb53: 53 bits of a string, enough to tell a file's diffs apart */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** What a tick on this file remembers: its diff. git's `index` line names
 *  objects in as many digits as a repository needs, so it is left out where the
 *  lines tell the change. A binary file's diff has none, a cut one not all of
 *  them, a file git doesn't track may have no diff at all: there the line stays
 *  and `stamp` (what the list knows of the file's version) counts too. A cut
 *  one says so in its last line, or by `cut`. */
export function diffHash(id: string, text: string, stamp = "", cut = false): string {
  const told = !cut && /^@@ /m.test(text) && !text.endsWith("\n… (diff truncated)\n");
  return hash(`${id}\0${told ? text.replace(/^index [0-9a-f]+\.\.[0-9a-f]+.*$/m, "") : `${text}\0${stamp}`}`);
}

/** The stored entries, newest session first; anything unreadable is none. */
export function parseSeen(raw: string | null): Entry[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (e): e is Entry => !!e && typeof e === "object" && typeof (e as Entry).s === "string" && Array.isArray((e as Entry).h) && (e as Entry).h.every((x) => typeof x === "string"),
    );
  } catch {
    return [];
  }
}

/** The stored value with `sid`'s ticks set (its entry moves to the front, or
 *  goes when there is none). */
export function withSeen(raw: string | null, sid: string, seen: Iterable<string>): string {
  const h = [...new Set(seen)].slice(-MAX_SEEN);
  const rest = parseSeen(raw).filter((e) => e.s !== sid);
  return JSON.stringify((h.length ? [{ s: sid, h }, ...rest] : rest).slice(0, MAX_SESSIONS));
}

const cache = new Map<string, ReadonlySet<string>>();
const subs = new Set<() => void>();
const NONE: ReadonlySet<string> = new Set();

export function seenOf(sid: string): ReadonlySet<string> {
  let s = cache.get(sid);
  if (!s) {
    try {
      s = new Set(parseSeen(localStorage.getItem(SEEN_STORE)).find((e) => e.s === sid)?.h ?? []);
    } catch {
      s = NONE;
    }
    cache.set(sid, s);
  }
  return s;
}

export function markSeen(sid: string, h: string, on: boolean): void {
  const next = new Set(seenOf(sid));
  // a new tick goes last, so the oldest leave first
  next.delete(h);
  if (on) next.add(h);
  cache.set(sid, next);
  try {
    localStorage.setItem(SEEN_STORE, withSeen(localStorage.getItem(SEEN_STORE), sid, next));
  } catch {
    /* storage refused: the ticks last while the app runs */
  }
  subs.forEach((f) => f());
}

export function useSeen(sid: string): ReadonlySet<string> {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => seenOf(sid),
    () => NONE,
  );
}
