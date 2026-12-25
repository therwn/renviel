import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../api";
import type { OpenTarget } from "../api";
import { tt } from "../i18n";

// "Open in…" (open_in.rs): which editors and terminals are installed — read
// from the machine, shared by every menu that offers them (the Files panel,
// the explorer's context menu, ⌘K) — and the launch itself.

/** installing an editor while the app runs shows up after this (ms) */
export const OPEN_TARGETS_TTL = 120_000;

let cached: { at: number; list: Promise<OpenTarget[]> } | null = null;

/** The installed targets. Read once and shared for `OPEN_TARGETS_TTL`; a
 *  failed read isn't kept (and offers nothing meanwhile). `read` is the
 *  detection call (the tests hand in their own). */
export function loadOpenTargets(now = Date.now(), read: () => Promise<OpenTarget[]> = api.detectOpenTargets): Promise<OpenTarget[]> {
  if (cached && now - cached.at < OPEN_TARGETS_TTL) return cached.list;
  const entry = {
    at: now,
    list: read().catch(() => {
      if (cached === entry) cached = null;
      return [] as OpenTarget[];
    }),
  };
  cached = entry;
  return entry.list;
}

/** forgets what was read (tests) */
export function forgetOpenTargets() {
  cached = null;
}

/** The installed targets, empty until they are known. */
export function useOpenTargets(): OpenTarget[] {
  const [list, setList] = useState<OpenTarget[]>([]);
  useEffect(() => {
    let live = true;
    void loadOpenTargets().then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, []);
  return list;
}

/** Opens `path` in `target`; a failure says which app and why. */
export async function openIn(path: string, target: OpenTarget): Promise<void> {
  try {
    await api.openInApp(path, target.id);
  } catch (e) {
    toast.error(tt("ws.open.failed", { name: target.name, error: String(e) }));
  }
}
