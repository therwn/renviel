// The Settings page stages its edits in a copy of the settings taken when it
// opened, and stays mounted while hidden (a session over it). Meanwhile other
// places save settings too (the composer's mode menu, a starred model, the
// transcript view, a folder's account, workflows, a project's check). Saving
// that whole old copy put all of those back. So the copy is rebased: what the
// person changed on the page is laid over the latest settings, and every other
// field shows (and is saved as) its latest value. AGENTS.md → Settings as a page.

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const plain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** `staged` was made from `base`; `latest` is what the settings are now.
 *  Returns `latest` with the person's changes (staged vs. base) on top:
 *  key by key, into plain objects too (a mode changed for one provider on the
 *  page, another provider's changed in the composer: both stay). A key the
 *  page removed stays removed; lists are taken whole. */
export function rebaseSettings<T extends object>(staged: T, base: T, latest: T): T {
  return merge(staged, base, latest) as T;
}

function merge(staged: unknown, base: unknown, latest: unknown): unknown {
  if (same(staged, base)) return latest;
  if (!plain(staged) || !plain(base) || !plain(latest)) return staged;
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(latest), ...Object.keys(staged), ...Object.keys(base)])) {
    const v = merge(staged[k], base[k], latest[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
