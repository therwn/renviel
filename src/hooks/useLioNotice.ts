import { useCallback, useEffect, useMemo, useReducer } from "react";
import type { ApprovalMap } from "@/lib/attention";
import { QUIET, UNSEEN_MS, lioNow, lioStep, type LioAsk, type LioNotice } from "@/lib/lio-notice";

export interface LioNotices {
  /** what the face says now, open or folded into its count; null = nothing */
  now: LioAsk | null;
  /** a session that isn't on screen asks for something */
  ask: (n: LioNotice) => void;
  fold: () => void;
  /** a session was opened, or (no id) the avatar's list: said */
  clear: (sessionId?: string) => void;
}

/** The avatar's balloon in the main window (lib/lio-notice.ts). `waiting`: the
 *  cards that wait; `greeted`: the start view's greeting is showing them. */
export function useLioNotice(waiting: ApprovalMap, onScreen: readonly string[], greeted: boolean): LioNotices {
  const [state, send] = useReducer(lioStep, QUIET);
  // the caller's list is a new one each render
  const shown = onScreen.join("\n");
  useEffect(() => {
    if (state.length) send({ type: "look", waiting, onScreen: shown.split("\n"), greeted });
  }, [state, waiting, shown, greeted]);
  const unseen = state.find((a) => !a.seen)?.notice;
  useEffect(() => {
    if (!unseen) return;
    const t = window.setTimeout(() => send({ type: "unseen" }), UNSEEN_MS);
    return () => window.clearTimeout(t);
  }, [unseen]);
  const now = useMemo(() => lioNow(state), [state]);
  return {
    now,
    ask: useCallback((notice) => send({ type: "asked", notice }), []),
    fold: useCallback(() => send({ type: "fold" }), []),
    clear: useCallback((sessionId) => send({ type: "drop", sessionId }), []),
  };
}
