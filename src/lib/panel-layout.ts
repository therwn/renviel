// The resizable panels (components/ui/resizable.tsx, react-resizable-panels 4)
// keep a group's layout per set of panels it shows, under
// `react-resizable-panels:<autoSaveId>:<panel ids in order>`. Version 3 kept
// all sets of a group under one key, `react-resizable-panels:<autoSaveId>`,
// as `{ "<ids sorted, comma-joined>": { layout: [percent per panel, in
// order] } }`. A set with nothing saved yet under the new key starts from
// what v3 saved for it, so the sizes people gave the docks, the editor's
// explorer and the side-by-side pane survive the upgrade.
import { Fragment, isValidElement, type ElementType, type ReactNode } from "react";

/** v4 reads a bare number as pixels; the app's sizes are percent */
export function percent(n: number | undefined): string | undefined {
  return n == null ? undefined : `${n}%`;
}

/** The ids of the panels a group renders, in order: its children that are
 *  `panel` elements, also inside fragments (a dock's handle and panel come in
 *  one `<>…</>`). */
export function panelIdsOf(children: ReactNode, panel: ElementType): string[] {
  const out: string[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!isValidElement(node)) return;
    const props = node.props as { id?: unknown; children?: ReactNode };
    if (node.type === Fragment) walk(props.children);
    else if (node.type === panel && typeof props.id === "string") out.push(props.id);
  };
  walk(children);
  return out;
}

const PREFIX = "react-resizable-panels:";

/** the key v4 saves a set's layout under */
export function layoutKey(id: string, panelIds: string[]): string {
  return PREFIX + [id, ...panelIds].join(":");
}

/** What v3 saved for this set of panels (`raw` = its group's entry), as a v4
 *  layout (panel id → percent), or null. */
export function v3Layout(raw: string | null, panelIds: string[]): Record<string, number> | null {
  if (!raw || panelIds.length === 0) return null;
  try {
    const all = JSON.parse(raw) as unknown;
    if (all === null || typeof all !== "object" || Array.isArray(all)) return null;
    const key = [...panelIds].sort((a, b) => a.localeCompare(b)).join(",");
    const entry = (all as Record<string, unknown>)[key] as { layout?: unknown } | undefined;
    const layout = entry?.layout;
    if (!Array.isArray(layout) || layout.length !== panelIds.length) return null;
    if (!layout.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) return null;
    const out: Record<string, number> = {};
    panelIds.forEach((p, i) => (out[p] = layout[i] as number));
    return out;
  } catch {
    return null;
  }
}

type Store = Pick<Storage, "getItem" | "setItem">;

/** The storage a group's `useDefaultLayout` reads and writes: localStorage,
 *  with v3's layout for this set of panels standing in until v4 saved one.
 *  Never throws (a store that does reads as empty). */
export function layoutStorage(id: string, panelIds: string[], store?: Store): Store {
  const own = layoutKey(id, panelIds);
  const backing = (): Store | null => {
    try {
      return store ?? globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  };
  return {
    getItem(key) {
      try {
        const s = backing();
        if (!s) return null;
        const v = s.getItem(key);
        if (v != null || key !== own) return v;
        const old = v3Layout(s.getItem(PREFIX + id), panelIds);
        return old ? JSON.stringify(old) : null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        backing()?.setItem(key, value);
      } catch {
        // full or unavailable: the layout just isn't kept
      }
    },
  };
}
