// The right and bottom docks open and close at once (owner, 2026-11-15: the
// terminal and the other panels must appear and go without a slide). A dock
// is mounted only while it shows, and react-resizable-panels keeps its size
// per set of panels (the groups' `autoSaveId`). The groups' ids changed with
// this (`renviel-dock-h2` / `-v2`): the sliding docks of before saved every
// closed layout with the dock at 0. So a dock's first size under the new ids
// is the one the person last gave it then (`renviel-dock-size:<id>`), else
// the default.

/** a saved size (percent of the group), when it is one a dock can take */
export function parseDockSize(raw: string | null, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 10 && v <= 80 ? v : fallback;
}

/** the size a dock opens at the first time its panel set shows */
export function savedDockSize(id: "right" | "bottom", fallback: number): number {
  try {
    return parseDockSize(localStorage.getItem(`renviel-dock-size:${id}`), fallback);
  } catch {
    return fallback;
  }
}
