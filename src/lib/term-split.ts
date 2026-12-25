// The terminal panel's tabs and its split (lib/terminals.ts keeps the shells;
// these rules decide which ones are on screen). Pure, so they are tested.
//
// A split shows two shells at once (`pair`, left/top first); `active` is the
// one the toolbar acts on and the keyboard goes to, and it is always one of
// the pair while there is one. Closing the split leaves both shells running
// (the second as a tab).

export type TermList = {
  ids: string[];
  active: string | null;
  /** the two shells on screen side by side, or null for one */
  pair: [string, string] | null;
};

/** a new shell: it joins the list and shows — in the active pane when split */
export function withNew<L extends TermList>(l: L, id: string): L {
  const pair = l.pair ? (l.pair.map((x) => (x === l.active ? id : x)) as [string, string]) : null;
  return { ...l, ids: [...l.ids, id], active: id, pair };
}

/** the split button: splits with a new shell (`id`), or closes the split */
export function toggleSplit<L extends TermList>(l: L, id: string): L {
  if (l.pair) return { ...l, pair: null };
  if (!l.active) return withNew(l, id);
  return { ...l, ids: [...l.ids, id], active: id, pair: [l.active, id] };
}

/** a tab or a pane picked: a pane takes the focus; a tab that isn't on
 *  screen replaces the shell in the active pane */
export function select<L extends TermList>(l: L, id: string): L {
  if (!l.ids.includes(id) || l.active === id) return l;
  if (l.pair && !l.pair.includes(id)) {
    return { ...l, active: id, pair: l.pair.map((x) => (x === l.active ? id : x)) as [string, string] };
  }
  return { ...l, active: id };
}

/** a shell ended: out of the list; a split it was half of closes, and the
 *  other half keeps the focus */
export function without<L extends TermList>(l: L, id: string): L {
  if (!l.ids.includes(id)) return l;
  const at = l.ids.indexOf(id);
  const ids = l.ids.filter((x) => x !== id);
  if (l.pair?.includes(id)) {
    const other = l.pair[0] === id ? l.pair[1] : l.pair[0];
    return { ...l, ids, pair: null, active: other };
  }
  return { ...l, ids, active: l.active === id ? (ids[Math.min(at, ids.length - 1)] ?? null) : l.active };
}
