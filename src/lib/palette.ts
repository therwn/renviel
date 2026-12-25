// What ⌘K lists and in which order. Pure:
// CommandPalette.tsx draws. cmdk runs with shouldFilter off, so the DOM order
// is the order, and cmdk selects the first item whenever the query changes:
// whatever comes first is what Enter does.
import type { Session } from "../api";
import { lastActivity, type Activity } from "./session-row";

/** how many sessions an empty palette shows ("Recent sessions") */
export const RECENT_SESSIONS = 8;

/** The sessions the palette lists, never the one on screen (you are in it:
 *  listed, it took Enter from "Search in this conversation" whenever the query
 *  was a word of its own title). Empty query: the most recently active ones,
 *  at most `RECENT_SESSIONS`, without archived ones (the sidebar keeps those out
 *  of sight too) and without the quiet runs of scheduled tasks and the issue
 *  queue (`quietRun`: the sidebar folds them into one node, so an hourly task can't push the person's own sessions off the
 *  list). With a query: every session `matches`, archived ones and runs
 *  included, most recently active first. */
export function paletteSessions<S extends Pick<Session, "id" | "updated_at" | "archived_at"> & Activity>(
  sessions: S[],
  query: string,
  matches: (s: S) => boolean,
  activeId: string | null,
  quietRun: (s: S) => boolean = () => false,
): S[] {
  const byRecent = (a: S, b: S) => lastActivity(b) - lastActivity(a);
  const others = sessions.filter((s) => s.id !== activeId);
  if (!query) {
    return others
      .filter((s) => !s.archived_at && !quietRun(s))
      .sort(byRecent)
      .slice(0, RECENT_SESSIONS);
  }
  return others.filter(matches).sort(byRecent);
}

/** Where "Search in this conversation" goes. Empty query: first (it is the
 *  usual reason to open ⌘K in a session). With a query: last whenever
 *  anything else in the palette matches, so typing part of a session's name
 *  and pressing Enter opens that session; first only when nothing else
 *  matches, so Enter searches the conversation. Message hits don't count:
 *  they arrive later (the backend search is debounced), and an item that
 *  moved under the person's Enter would be worse than either order. */
export function findInChatPlacement(query: string, otherMatches: number): "first" | "last" {
  return query && otherMatches > 0 ? "last" : "first";
}
