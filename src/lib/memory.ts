// Renviel's memory in the webview (backend memory.rs): a session's notes and
// the proposals waiting for the person, read again on `memory-changed`.
import { useCallback, useEffect, useState } from "react";
import { api, onMemoryChanged, type MemoryProposal, type MemoryView } from "../api";

/** the lines of a notes file that are notes (blank lines left out) */
export function noteCount(text: string): number {
  return text.split("\n").filter((l) => l.trim()).length;
}

/** characters of the global / a project's notes a turn carries (memory.rs
 *  GLOBAL_BUDGET / PROJECT_BUDGET) */
export const GLOBAL_BUDGET = 800;
export const PROJECT_BUDGET = 1400;

/** the backend's refusal of a note that would land past what turns carry */
export const MEMORY_FULL = "memory:full";

export function budgetFor(key: string): number {
  return key === "global" ? GLOBAL_BUDGET : PROJECT_BUDGET;
}

/** The notes a turn really carries: memory.rs `head` keeps the start of the
 *  trimmed text, at most `budget` characters, cut at a line when the cut
 *  comes past its middle (the half-line it keeps otherwise still counts). */
export function notesInTurn(text: string, budget: number): number {
  const chars = Array.from(text.trim());
  if (chars.length <= budget) return noteCount(chars.join(""));
  const cut = chars.slice(0, budget).join("");
  const i = cut.lastIndexOf("\n");
  return noteCount(i > budget / 2 ? cut.slice(0, i) : cut);
}

/** the proposals a session should see: its project's and the global ones */
export function proposalsFor(list: MemoryProposal[], projectKey: string | null): MemoryProposal[] {
  return list.filter((p) => p.key === "global" || (projectKey != null && p.key === projectKey));
}

export function useMemory(sessionId: string | null): {
  view: MemoryView | null;
  proposals: MemoryProposal[];
  reload: () => void;
} {
  const [view, setView] = useState<MemoryView | null>(null);
  const [proposals, setProposals] = useState<MemoryProposal[]>([]);
  const reload = useCallback(() => {
    api.memoryGet(sessionId).then(setView, () => setView(null));
    api.memoryProposals().then(setProposals, () => setProposals([]));
  }, [sessionId]);
  useEffect(() => {
    reload();
    const un = onMemoryChanged(reload);
    return () => {
      void un.then((f) => f());
    };
  }, [reload]);
  return { view, proposals, reload };
}

/** a proposal from this session waits for Keep / Drop */
export function proposedFrom(list: MemoryProposal[], sessionId: string): boolean {
  return list.some((p) => p.from_session === sessionId);
}

/** Whether a proposal of this session's waits (lib/suggest-notes.ts: then the
 *  avatar doesn't offer notes); null until the list has loaded, so nothing
 *  reads "none waiting" before the answer. Asked only while `ask`, again on
 *  `memory-changed`. */
export function useProposedFrom(sessionId: string, ask: boolean): boolean | null {
  const [list, setList] = useState<MemoryProposal[] | null>(null);
  useEffect(() => {
    if (!ask) return;
    let live = true;
    const load = () =>
      api.memoryProposals().then(
        (l) => live && setList(l),
        () => {}
      );
    load();
    const un = onMemoryChanged(load);
    return () => {
      live = false;
      // the next ask waits for a fresh list
      setList(null);
      void un.then((f) => f());
    };
  }, [ask]);
  return ask && list ? proposedFrom(list, sessionId) : null;
}
