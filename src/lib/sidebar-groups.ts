// Which sidebar groups are folded, per viewer (localStorage "profileGroups").
// One map for both kinds of group: a provider's accounts (key = the provider
// id) and a folder's sessions (key = "dir:<folder>"). A value is stored only
// once the person toggles that group: true = closed, false = open. A group
// nobody touched takes its kind's default: provider groups start closed
// (owner 2026-11-13, so the sessions show on the first screen), folders open.

export const GROUPS_KEY = "profileGroups";

export type GroupState = Record<string, boolean>;

/** whether a group is open: what the person chose, else the kind's default */
export function groupOpen(state: GroupState, key: string, defaultOpen: boolean): boolean {
  const closed = state[key];
  return typeof closed === "boolean" ? !closed : defaultOpen;
}

/** the state after the person toggles one group (the others are untouched) */
export function toggleGroupState(state: GroupState, key: string, defaultOpen: boolean): GroupState {
  return { ...state, [key]: groupOpen(state, key, defaultOpen) };
}

/** a provider's account group starts closed; a folder's sessions start open */
export function groupDefaultOpen(key: string): boolean {
  return key.startsWith("dir:");
}

/** the stored map, with anything that isn't a boolean dropped */
export function parseGroups(raw: string | null): GroupState {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: GroupState = {};
    for (const [k, b] of Object.entries(v)) if (typeof b === "boolean") out[k] = b;
    return out;
  } catch {
    return {};
  }
}

export function loadGroups(): GroupState {
  try {
    return parseGroups(localStorage.getItem(GROUPS_KEY));
  } catch {
    return {};
  }
}

export function saveGroups(state: GroupState): void {
  try {
    localStorage.setItem(GROUPS_KEY, JSON.stringify(state));
  } catch {
    /* private window or blocked storage: the choice lasts this run only */
  }
}
