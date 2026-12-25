// Sessions with no project (scratch.rs): each lives in its own folder under
// `~/.renviel/scratch/`. The sidebar gathers them in one "No project" group
// instead of a space per folder. Settings → Data lists the ones left behind
// (components/ScratchSettings.tsx) and moves them to the Trash.

import type { DiskSize } from "./worktree-options";

/** Is this a "no project" folder? (`<home>/.renviel/scratch/<name>`, either separator) */
export function isScratch(workdir: string): boolean {
  return /[\\/]\.renviel[\\/]scratch[\\/][^\\/]+[\\/]?$/.test(workdir);
}

/** scratch.rs `Leftover`: a scratch folder that still holds files and that no
 *  live session or switched-on automation uses. `archived` = the titles of the
 *  archived sessions that worked in it, `automations` = the switched-off
 *  automations set to run in it (both empty: its session was deleted). */
export interface ScratchLeftover {
  path: string;
  name: string;
  archived: string[];
  automations: string[];
}

/** scratch.rs `Trashed` */
export interface ScratchTrashed {
  removed: string[];
  failed: number;
  /** why the first one that stayed did */
  error: string | null;
}

/** The sizes counted so far, added up: `capped` when one of them was, or
 *  when some aren't counted yet (`undefined`) or couldn't be (`null`). */
export function totalSize(paths: string[], sizes: Record<string, DiskSize | null | undefined>): DiskSize {
  let bytes = 0;
  let capped = false;
  for (const p of paths) {
    const s = sizes[p];
    if (!s) capped = true;
    else {
      bytes += s.bytes;
      capped ||= s.capped;
    }
  }
  return { bytes, capped };
}

/** The archived sessions among `rows`, each title once: the confirm names
 *  them, since they can't go on until their folder is back. */
export function archivedTitles(rows: ScratchLeftover[]): string[] {
  return [...new Set(rows.flatMap((r) => r.archived))].sort();
}

/** The switched-off automations among `rows`, each name once: switched back
 *  on, their runs fail until the folder is back. */
export function automationNames(rows: ScratchLeftover[]): string[] {
  return [...new Set(rows.flatMap((r) => r.automations ?? []))].sort();
}
