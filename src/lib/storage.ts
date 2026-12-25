// Settings → Storage's one bar (StoragePage.tsx): Renviel's own data, each
// provider's accounts summed, the CLIs Renviel installed; largest first.
import type { DiskUsage, Provider } from "../api";
import type { I18nKey } from "../i18n";
import { providerName } from "../providers";

export interface Slice {
  key: string;
  bytes: number;
  color: string;
  opacity?: number;
  label?: string;
}

/** each provider's colour in the storage charts (its brand's hue, readable on
 *  both themes); Renviel's own data and the CLIs are greys */
export const STORAGE_COLORS: Record<Provider | "app" | "cli", string> = {
  claude: "#d97757",
  codex: "#10a37f",
  opencode: "#f59e0b",
  copilot: "#8b5cf6",
  cursor: "#0ea5e9",
  grok: "#ec4899",
  pi: "#6366f1",
  antigravity: "#3b82f6",
  app: "#8a8a93",
  cli: "#5f5f67",
};

export function storageSlices(u: DiskUsage, T: (k: I18nKey) => string): Slice[] {
  const out = new Map<string, Slice>();
  const put = (key: string, bytes: number, label: string) => {
    const s = out.get(key);
    if (s) s.bytes += bytes;
    else out.set(key, { key, bytes, label, color: STORAGE_COLORS[key as keyof typeof STORAGE_COLORS] ?? "#8a8a93" });
  };
  for (const a of u.areas) {
    if (a.kind === "app") put("app", a.bytes, T("storage.app"));
    else if (a.kind === "cli") put("cli", a.bytes, T("storage.cli"));
    else if (a.provider) put(a.provider, a.bytes, providerName(a.provider));
  }
  return [...out.values()].filter((s) => s.bytes > 0).sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));
}
