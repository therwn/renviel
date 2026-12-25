import { useSyncExternalStore } from "react";
import type { PanelId } from "./layout";

/**
 * The editor's explorer (EditorView) and the Files dock panel draw the same
 * tree of the session's folder. With both open, the editor showed it twice,
 * at the left and in the right dock. While the
 * editor is on screen the Files tab steps aside (the layout's `hide` filter:
 * nothing in the saved layout changes, so it is back in the Agent view), and
 * in the editor "Files" means the explorer: the ⌘K entry toggles it. The
 * explorer stays because it is the fuller tree (new file / folder, the
 * editor's changed-file marks) on the side an editor puts it.
 */

const KEY = "renviel-explorer";

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

let open: boolean | null = null;
const subs = new Set<() => void>();

/** Whether the editor shows its explorer (remembered per viewer). */
export function explorerOpen(): boolean {
  if (open === null) open = read();
  return open;
}

export function setExplorerOpen(v: boolean | ((was: boolean) => boolean)): void {
  const next = typeof v === "function" ? v(explorerOpen()) : v;
  if (next === open) return;
  open = next;
  try {
    localStorage.setItem(KEY, next ? "1" : "0");
  } catch {
    /* not remembered */
  }
  for (const f of subs) f();
}

function subscribe(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}

export function useExplorerOpen(): [boolean, typeof setExplorerOpen] {
  return [useSyncExternalStore(subscribe, explorerOpen, explorerOpen), setExplorerOpen];
}

/** The dock panels the main view keeps out of sight: the Files tab while the
 *  editor (with its own tree) is on screen. */
export function hiddenByView(editorShown: boolean): PanelId[] {
  return editorShown ? ["files"] : [];
}

/** A panel toggle (⌘K) asked for in the editor: "files" is the explorer there. */
export function togglesExplorer(p: PanelId, editorShown: boolean): boolean {
  return p === "files" && editorShown;
}
