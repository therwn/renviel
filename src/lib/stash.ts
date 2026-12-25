// Stashed drafts (⌘⇧S: ⌘S is the editor's): a draft set
// aside from the composer, to bring back later into this or any other session.
// Per viewer, in localStorage `renviel-stash` (a convenience, like the drafts
// themselves): newest first, at most STASH_MAX, the oldest dropped past that.
// Nothing here sends anything: a restored draft lands in the composer.

export interface StashedDraft {
  id: string;
  text: string;
  /** absolute file paths, as the composer held them */
  attachments: string[];
  /** when it was stashed (ms) */
  at: number;
  /** the title of the session it came from, for the list */
  from?: string;
}

export const STASH_KEY = "renviel-stash";
export const STASH_MAX = 20;
/** a stashed text past this is cut (a draft is never this long in practice) */
export const STASH_TEXT_MAX = 100_000;
const ATTACHMENTS_MAX = 20;

type Store = Pick<Storage, "getItem" | "setItem">;

function storage(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** A path a restored draft may carry: absolute (a POSIX path or a Windows
 *  drive / UNC path), no `..` component, no control characters. The stash is
 *  the viewer's own storage, but what it holds is read back as attachments a
 *  turn will send: a value that isn't a plain absolute path is dropped. */
export function plainAttachment(p: unknown): p is string {
  if (typeof p !== "string" || !p || p.length > 4096) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) return false;
  const absolute = p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p);
  if (!absolute) return false;
  return !p.split(/[\\/]/).some((part) => part === "..");
}

/** the stash as stored, cleaned: unknown shapes and bad paths are left out */
export function loadStash(store: Store | null = storage()): StashedDraft[] {
  if (!store) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(store.getItem(STASH_KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: StashedDraft[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const r = x as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.text !== "string") continue;
    const attachments = Array.isArray(r.attachments) ? r.attachments.filter(plainAttachment).slice(0, ATTACHMENTS_MAX) : [];
    if (!r.text.trim() && !attachments.length) continue;
    out.push({
      id: r.id,
      text: r.text.slice(0, STASH_TEXT_MAX),
      attachments,
      at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : 0,
      from: typeof r.from === "string" ? r.from.slice(0, 200) : undefined,
    });
    if (out.length >= STASH_MAX) break;
  }
  return out;
}

function save(list: StashedDraft[], store: Store | null): boolean {
  if (!store) return false;
  try {
    store.setItem(STASH_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

let seq = 0;
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Sets a draft aside. Null when there is nothing to keep (or no storage);
 *  `dropped` = the stash was full and its oldest draft went. */
export function stashDraft(
  draft: { text: string; attachments: string[]; from?: string },
  store: Store | null = storage(),
  now = Date.now()
): { item: StashedDraft; dropped: boolean } | null {
  const attachments = draft.attachments.filter(plainAttachment).slice(0, ATTACHMENTS_MAX);
  if (!draft.text.trim() && !attachments.length) return null;
  const item: StashedDraft = {
    id: newId(),
    text: draft.text.slice(0, STASH_TEXT_MAX),
    attachments,
    at: now,
    from: draft.from?.slice(0, 200) || undefined,
  };
  const before = loadStash(store);
  const list = [item, ...before].slice(0, STASH_MAX);
  if (!save(list, store)) return null;
  return { item, dropped: before.length >= STASH_MAX };
}

/** takes a draft out of the stash (null = it is gone already) */
export function takeStashed(id: string, store: Store | null = storage()): StashedDraft | null {
  const list = loadStash(store);
  const item = list.find((x) => x.id === id) ?? null;
  if (item) save(list.filter((x) => x.id !== id), store);
  return item;
}

/** removes a draft without restoring it */
export function removeStashed(id: string, store: Store | null = storage()): void {
  const list = loadStash(store);
  if (list.some((x) => x.id === id)) save(list.filter((x) => x.id !== id), store);
}

/** What the composer holds once a stashed draft comes back: its text after
 *  what is already typed (a blank line between), its attachments added once. */
export function restoreInto(
  current: { text: string; attachments: string[] },
  item: Pick<StashedDraft, "text" | "attachments">
): { text: string; attachments: string[] } {
  const a = current.text.replace(/\s+$/, "");
  const text = a ? (item.text.trim() ? `${a}\n\n${item.text}` : current.text) : item.text;
  const attachments = [...current.attachments];
  for (const p of item.attachments) if (!attachments.includes(p)) attachments.push(p);
  return { text, attachments };
}

/** the list's first line of a stashed draft */
export function stashPreview(item: Pick<StashedDraft, "text" | "attachments">, max = 60): string {
  const line = item.text.replace(/\s+/g, " ").trim();
  if (!line) return "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
