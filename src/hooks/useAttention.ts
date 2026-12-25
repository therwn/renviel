import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { api, onAgentEvent, onTurnsResync, type ChatMsg, type Session, type SessionInfo } from "../api";
import {
  SEEN_AT_KEY,
  UNSEEN_KEY,
  approvalsAfter,
  approvalsFromResync,
  attentionCounts,
  attentionMap,
  lastRequestAt,
  parseSeenAt,
  parseUnseen,
  pruneUnseen,
  unseenAfterDone,
  type ApprovalMap,
  type Attention,
  type AttentionCounts,
  type Unseen,
} from "../lib/attention";
import type { QueuePause } from "../lib/queue";
import type { WorkflowRun } from "../lib/workflows";

// The app's state, turned into what the sidebar and the dock badge need (the rules are lib/attention.ts, pure). It listens to the same agent
// events App does and keeps only what App doesn't: which sessions wait on an
// approval, and how each session's last turn ended while nobody was looking.

interface Inputs {
  sessions: SessionInfo[];
  sessionsLoaded: boolean;
  /** the session on screen — the ref is exact at the moment an event lands */
  activeRef: MutableRefObject<Session | null>;
  activeId: string | null;
  runningIds: ReadonlySet<string>;
  /** the send queue per session (only how many wait matters here) */
  queues: Readonly<Record<string, readonly unknown[]>>;
  holds: ReadonlyMap<string, QueuePause>;
  workflowRuns: Record<string, WorkflowRun>;
  /** a page covers the main area (the scheduled tasks page): the session open
   *  behind it isn't on screen, so how its turn ends stays unseen until the
   *  page closes */
  covered?: boolean;
  /** the sessions in the side-by-side panes while they show: on screen too */
  besideRef?: MutableRefObject<readonly string[]>;
}

/** a session counts as seen while it is on screen in a window the person is in
 *  (the main area, or a side-by-side pane beside it) */
const looking = (
  activeRef: MutableRefObject<Session | null>,
  covered: MutableRefObject<boolean>,
  sid: string,
  beside?: MutableRefObject<readonly string[]>
) =>
  !covered.current &&
  (activeRef.current?.id === sid || !!beside?.current.includes(sid)) &&
  document.hasFocus() &&
  document.visibilityState === "visible";

/** …or in the session's own window: it counts as seen while that window is focused */
async function lookingInWindow(sid: string): Promise<boolean> {
  try {
    if (!(await api.sessionWindowFocused())) return false;
    return (await api.sessionWindows()).includes(sid);
  } catch {
    return false;
  }
}

let lastBadge = -1;
/** the dock / taskbar badge — only a change goes to the backend */
function setBadge(n: number) {
  if (n === lastBadge) return;
  lastBadge = n;
  api.setAttentionBadge(n).catch(() => {});
}

/** "while you were away" (lib/recap.ts): the session the person came back to
 *  after something happened in it unseen, and since when (ms) */
export interface RecapAsk {
  sid: string;
  since: number;
}

export function useAttention(i: Inputs): {
  byId: ReadonlyMap<string, Attention>;
  /** how many sessions are in each state */
  counts: AttentionCounts;
  /** sessions that need the person now */
  needsYou: number;
  /** the approval / question cards waiting, per session */
  approvals: ApprovalMap;
  /** a session's row menu: "Mark as unread" */
  markUnseen: (sid: string) => void;
  /** the recap to show for the session the person came back to (null = none) */
  recap: RecapAsk | null;
  dismissRecap: () => void;
} {
  const { activeRef, activeId, sessions, sessionsLoaded, besideRef } = i;
  const covered = !!i.covered;
  // the event listener below is set up once: it reads the latest render's value
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const [approvals, setApprovals] = useState<ApprovalMap>(new Map());
  const [unseen, setUnseen] = useState<Record<string, Unseen>>(() => {
    try {
      return parseUnseen(localStorage.getItem(UNSEEN_KEY));
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(UNSEEN_KEY, JSON.stringify(unseen));
    } catch {
      /* not remembered */
    }
  }, [unseen]);
  // a deleted session leaves nothing behind (not before the list is known:
  // [] first isn't "no sessions")
  useEffect(() => {
    if (!sessionsLoaded) return;
    const known = new Set(sessions.map((s) => s.id));
    setUnseen((u) => pruneUnseen(u, known));
  }, [sessions, sessionsLoaded]);

  const unseenRef = useRef(unseen);
  unseenRef.current = unseen;

  const markSeen = useCallback((sid: string) => {
    setUnseen((u) => {
      if (!(sid in u)) return u;
      const { [sid]: _seen, ...rest } = u;
      return rest;
    });
  }, []);
  // the person's own "Mark as unread" (it stays until the session is on screen
  // again in a focused window, like a turn that ended unseen)
  const markUnseen = useCallback((sid: string) => {
    setUnseen((u) => (u[sid] ? u : { ...u, [sid]: "marked" }));
  }, []);

  // when each session was last on screen: the moment the person left it (another
  // session, the window losing focus or hiding, a page covering it)
  const seenAtRef = useRef<Record<string, number> | null>(null);
  if (seenAtRef.current === null) {
    try {
      seenAtRef.current = parseSeenAt(localStorage.getItem(SEEN_AT_KEY));
    } catch {
      seenAtRef.current = {};
    }
  }
  const keepSeenAt = (next: Record<string, number>) => {
    seenAtRef.current = next;
    try {
      localStorage.setItem(SEEN_AT_KEY, JSON.stringify(next));
    } catch {
      /* not remembered */
    }
  };
  const leave = useCallback((sid: string | null | undefined) => {
    if (sid) keepSeenAt({ ...seenAtRef.current, [sid]: Date.now() });
  }, []);
  useEffect(() => {
    if (!sessionsLoaded || !seenAtRef.current) return;
    const next = pruneUnseen(seenAtRef.current, new Set(sessions.map((s) => s.id)));
    if (next !== seenAtRef.current) keepSeenAt(next);
  }, [sessions, sessionsLoaded]);

  const [recap, setRecap] = useState<RecapAsk | null>(null);
  const dismissRecap = useCallback(() => setRecap(null), []);
  // a recap belongs to the session it was made for: another one on screen ends it
  useEffect(() => {
    setRecap((r) => (r && r.sid !== activeId ? null : r));
  }, [activeId]);

  // opening a session (or coming back to the window with it open, or closing
  // the page that covered it) is seeing it — and when a turn ended there
  // unseen, the "while you were away" line says what happened since
  useEffect(() => {
    const mark = () => {
      const id = activeRef.current?.id;
      if (!id || coveredRef.current || !document.hasFocus() || document.visibilityState !== "visible") return;
      // never on screen here: since the latest request (the turn that ended unseen)
      const since = seenAtRef.current?.[id] ?? lastRequestAt(activeRef.current?.messages ?? []);
      const was = unseenRef.current[id];
      if (was && was !== "marked" && since) setRecap({ sid: id, since });
      markSeen(id);
      // the panes' sessions are in view as well
      for (const beside of besideRef?.current ?? []) if (beside !== id) markSeen(beside);
    };
    const away = () => {
      if (!document.hasFocus() || document.visibilityState !== "visible") leave(activeRef.current?.id);
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    window.addEventListener("blur", away);
    document.addEventListener("visibilitychange", away);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
      window.removeEventListener("blur", away);
      document.removeEventListener("visibilitychange", away);
    };
  }, [activeId, activeRef, markSeen, covered, leave, besideRef]);
  // leaving a session (another one on screen, or a page covering it) is the
  // moment it was last seen
  const shownRef = useRef<string | null>(null);
  useEffect(() => {
    const shown = covered ? null : activeId;
    if (shownRef.current && shownRef.current !== shown) leave(shownRef.current);
    shownRef.current = shown;
  }, [activeId, covered, leave]);

  // the events: approval cards and how a turn ended
  useEffect(() => {
    const finished = async (sid: string, ok: boolean) => {
      if (looking(activeRef, coveredRef, sid, besideRef) || (await lookingInWindow(sid))) {
        markSeen(sid);
        return;
      }
      // a failed turn ends on a usage-limit / error row in the stored
      // transcript (the list App holds for a background session is as old as
      // its last refresh): read the session itself
      let messages: ChatMsg[] | null = null;
      if (!ok) messages = await api.getSession(sid).then((s) => s?.messages ?? null).catch(() => null);
      // the person may have opened it meanwhile
      if (looking(activeRef, coveredRef, sid, besideRef) || (await lookingInWindow(sid))) {
        markSeen(sid);
        return;
      }
      const kind = unseenAfterDone(ok, messages);
      if (kind) setUnseen((u) => (u[sid] === kind ? u : { ...u, [sid]: kind }));
    };
    const un = onAgentEvent(({ session_id: sid, event }) => {
      // a second opinion streams beside its session, it isn't a turn of it
      if (sid.endsWith("::second")) return;
      if (event.type === "approval" || event.type === "approval_done" || event.type === "done") {
        setApprovals((m) => approvalsAfter(m, sid, event));
      }
      if (event.type === "done") void finished(sid, event.ok);
    });
    const unResync = onTurnsResync(({ turns }) => setApprovals((m) => approvalsFromResync(m, turns)));
    return () => {
      void un.then((f) => f());
      void unResync.then((f) => f());
    };
  }, [activeRef, markSeen, besideRef]);

  const byId = useMemo(
    () =>
      attentionMap(sessions, {
        running: i.runningIds,
        approvals,
        queues: i.queues,
        holds: i.holds,
        workflows: i.workflowRuns,
        unseen,
      }),
    [sessions, i.runningIds, approvals, i.queues, i.holds, i.workflowRuns, unseen]
  );
  const counts = useMemo(() => attentionCounts([...byId.values()].map((a) => a.state)), [byId]);
  const needsYou = counts["needs-you"];

  // the dock / taskbar badge: sessions that need the person, while the window
  // isn't the one they are in (cleared on focus)
  useEffect(() => {
    const apply = () => {
      if (document.hasFocus() && document.visibilityState === "visible") return setBadge(0);
      setBadge(needsYou);
      // a session window the person is in is looking too
      if (needsYou > 0) void api.sessionWindowFocused().then((f) => f && setBadge(0)).catch(() => {});
    };
    apply();
    window.addEventListener("focus", apply);
    window.addEventListener("blur", apply);
    document.addEventListener("visibilitychange", apply);
    return () => {
      window.removeEventListener("focus", apply);
      window.removeEventListener("blur", apply);
      document.removeEventListener("visibilitychange", apply);
    };
  }, [needsYou]);

  return { byId, counts, needsYou, approvals, markUnseen, recap, dismissRecap };
}
