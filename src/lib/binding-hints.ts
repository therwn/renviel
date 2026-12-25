// The hints that name one of the app's shortcuts (tooltips, menus, the
// editor's empty page) read it from here, so a shortcut moved or turned off in
// Settings → Shortcuts is named as it is now (lib/keybindings.ts). The window's
// host (App, a session window) hands in the settings' map.
import { useSyncExternalStore } from "react";
import { bindingLabel, type BindingId } from "./keybindings";

let shown: Readonly<Record<string, string>> | undefined;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

/** the saved map the hints follow (`Settings.keybindings`) */
export function setShownBindings(saved: Readonly<Record<string, string>> | undefined): void {
  if (saved === shown) return;
  shown = saved;
  for (const f of subs) f();
}

/** a shortcut's label as it works now: ⌘K, Ctrl+Alt+A, "" when it is off */
export function useBindingLabel(id: BindingId): string {
  const saved = useSyncExternalStore(subscribe, () => shown, () => shown);
  return bindingLabel(saved, id);
}

/** "Search (⌘K)" as it is, "Search" for a shortcut that is off (its label "") */
export const dropEmptyKey = (text: string): string => text.replace(/\s*\(\s*\)/g, "").trim();
