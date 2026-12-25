import type { SetupSyncStatus } from "../api";
import { resolveLang } from "../i18n";

/** "CLAUDE.md, skills (12 files), hooks": what the person's own setup holds
 *  (setup_sync.rs `Status.items`; a single-file item has no count) */
export function itemsLabel(items: SetupSyncStatus["items"], filesWord: (n: number) => string): string {
  return items.map((i) => (i.files > 1 ? `${i.name} (${filesWord(i.files)})` : i.name)).join(", ");
}

/** the time of the last change, in the UI language's locale (an English UI
 *  on a Turkish Mac must not print Turkish dates) */
export function syncedWhen(ms: number, language?: string | null, now = Date.now()): string {
  const d = new Date(ms);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return d.toLocaleString(resolveLang(language), sameDay ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" });
}
