import { useEffect, useMemo } from "react";
import { api, type Profile, type SessionSummary } from "../api";
import type { Attention } from "../lib/attention";
import { islandFeed } from "../lib/island";

// The main window feeds the notch island (macOS and Windows, island.rs): the sessions in
// the sidebar's running / needs-you / failed states. Only a changed list goes
// to the backend; it decides from the setting whether the island shows.

// Renviel ships on macOS and Windows only; a plain browser (the dev mock) has none
const HAS_ISLAND = typeof navigator !== "undefined" && /Mac|Win/i.test(navigator.userAgent);

let lastSent = "";

export function useIslandFeed(
  sessions: SessionSummary[],
  profiles: Profile[],
  byId: ReadonlyMap<string, Attention>,
  ready: boolean,
  /** the UI's language: placeholder titles are translated (lib/session-title.ts) */
  language?: string
) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const feed = useMemo(() => islandFeed(sessions, profiles, byId), [sessions, profiles, byId, language]);
  const key = useMemo(() => JSON.stringify(feed), [feed]);
  useEffect(() => {
    // before the lists load, "nothing" would only hide the island for a moment
    if (!HAS_ISLAND || !ready || key === lastSent) return;
    const h = setTimeout(() => {
      lastSent = key;
      api.islandPublish(JSON.parse(key)).catch(() => {
        lastSent = "";
      });
    }, 150);
    return () => clearTimeout(h);
  }, [key, ready]);
}
