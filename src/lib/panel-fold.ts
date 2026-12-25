import { useCallback, useState } from "react";

// Sections of the Tasks panel that start folded (owner, 2026-11-15: the
// scheduled tasks and workflows under what runs now were open with all their
// text and crowded the panel). Which ones the person opened is kept per viewer.

const KEY = "renviel-tasks-open";

/** the ids the person left open (a missing or broken entry: none) */
export function readOpen(raw: string | null): Set<string> {
  try {
    const v = JSON.parse(raw ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 20) : []);
  } catch {
    return new Set();
  }
}

/** the list to store after `id` was opened or closed */
export function nextOpen(open: Set<string>, id: string, on: boolean): string[] {
  const next = new Set(open);
  if (on) next.add(id);
  else next.delete(id);
  return [...next].sort();
}

function load(): Set<string> {
  try {
    return readOpen(localStorage.getItem(KEY));
  } catch {
    return new Set();
  }
}

/** [open, toggle] for one foldable section; closed until the person opens it */
export function usePanelFold(id: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => load().has(id));
  const toggle = useCallback(() => {
    setOpen((was) => {
      const on = !was;
      try {
        localStorage.setItem(KEY, JSON.stringify(nextOpen(load(), id, on)));
      } catch {
        // no storage (a private window): it folds again next time
      }
      return on;
    });
  }, [id]);
  return [open, toggle];
}
