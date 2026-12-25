import { useCallback, useMemo, useState, type MutableRefObject } from "react";
import { toast } from "sonner";
import { api, type Profile, type ProjectCheck, type Session, type Settings } from "../api";
import { tt } from "../i18n";
import { errorText } from "./error-text";
import { playChime } from "./chime";
import { checkErrorKey, checkKey, findCheck, withCheck } from "./check";
import { goalBarText, type GoalRun } from "./goal-loop";
import { useGoalLoop } from "./goal-loop-driver";
import { recordUsage } from "./budget-store";
import type { VerifyApi } from "./verify-api";

// App's side of the verification gate: it owns the settings, the "running"
// marks and the open session, and hands the gate's UI one `VerifyApi` — the
// project checks and the goal loop (lib/goal-loop-driver.ts). Kept out of
// App.tsx on purpose: App only passes what it owns.

export interface VerifyDeps {
  settings: Settings | null;
  settingsRef: MutableRefObject<Settings | null>;
  saveSettings: (s: Settings) => Promise<void>;
  /** the session now runs (or not): the composer shows Stop, queued messages wait */
  markRunning: (id: string, on: boolean) => void;
  /** the sessions with a turn (or a check) in flight, as App keeps them */
  runningRef: MutableRefObject<Set<string>>;
  /** clears the session's live rows (a new run starts from none) */
  resetLive: (id: string) => void;
  /** shows the session if it is the open one */
  showIfActive: (s: Session) => void;
  refreshSessions: () => Promise<unknown>;
  // the goal loop sends turns through App's own paths
  sendTo: (sid: string, text: string) => Promise<boolean>;
  waitDone: (key: string) => { promise: Promise<boolean>; cancel: () => void };
  profilesRef: MutableRefObject<Profile[]>;
  /** another automatic sender (a workflow) owns the session */
  otherBusy: (sid: string) => boolean;
  titleOf: (sid: string) => string | undefined;
  /** an OS notification (only while the window isn't focused) */
  notify: (title: string, body: string) => Promise<void> | void;
  /** a loop started, changed or ended */
  onGoalChange?: () => void;
}

/** the words for a failure of a check command */
export function checkFailureText(e: unknown): string {
  const key = checkErrorKey(e);
  return key ? tt(key) : tt("check.err.failed", { error: String(e) });
}

export function useVerifyHost(d: VerifyDeps): VerifyApi {
  const [dialog, setDialog] = useState<Session | null>(null);
  const checks = useMemo(() => d.settings?.checks ?? {}, [d.settings?.checks]);
  const { settingsRef, saveSettings, markRunning, runningRef, resetLive, showIfActive, refreshSessions } = d;

  const save = useCallback(
    async (key: string, check: ProjectCheck | null) => {
      const cur = settingsRef.current;
      if (!cur) return;
      try {
        await saveSettings({ ...cur, checks: withCheck(cur.checks, key, check) });
      } catch (e) {
        toast.error(tt("check.err.save", { error: errorText(e) }));
      }
    },
    [settingsRef, saveSettings]
  );

  // a check run by hand is a small turn as far as the window goes: the session
  // counts as running (Stop shows, a send waits), the working line says it, and
  // the backend's `done` ends it
  const run = useCallback(
    async (sid: string) => {
      if (runningRef.current.has(sid)) {
        toast.info(tt("check.err.busy"));
        return;
      }
      markRunning(sid, true);
      resetLive(sid);
      // "busy" = a turn really runs there (this window didn't know): its own
      // `done` will clear the mark, not this call
      let turnRuns = false;
      try {
        showIfActive(await api.runCheckNow(sid));
        void refreshSessions();
      } catch (e) {
        turnRuns = checkErrorKey(e) === "check.err.busy";
        toast.error(checkFailureText(e));
      } finally {
        if (!turnRuns) markRunning(sid, false);
      }
    },
    [runningRef, markRunning, resetLive, showIfActive, refreshSessions]
  );

  // ---- the goal loop
  const { sendTo, waitDone, profilesRef, otherBusy, titleOf, notify } = d;
  const goal = useGoalLoop({
    getSession: async (sid) => {
      const s = await api.getSession(sid);
      if (!s) throw new Error("session not found");
      return s;
    },
    profiles: () => profilesRef.current,
    sendTo,
    waitDone,
    stopTurn: (sid) => void api.stopTurn(sid).catch(() => {}),
    isRunning: (sid) => runningRef.current.has(sid),
    otherBusy,
    checkFor: (s) => findCheck(settingsRef.current?.checks, checkKey(s))?.command.trim() || null,
    setForced: (sid, on) => api.setCheckForced(sid, on),
    clearForced: () => void api.clearForcedChecks().catch(() => {}),
    t: tt,
    onChange: d.onGoalChange,
    // the loop keeps its own budget; its turns count toward the daily budget for unattended work
    onTurnTokens: (_sid, tokens, cost, first) =>
      recordUsage({ kind: "goal", id: "goal", name: "", at: Date.now(), tokens, cost, run: first }),
    onEnded: (run: GoalRun) => {
      const { text } = goalBarText(run, tt);
      const st = settingsRef.current;
      const passed = run.reason === "passed";
      const title = titleOf(run.sid);
      if (passed) toast.success(text, { description: title });
      else toast.warning(text, { description: title });
      // a loop is work the person walked away from: say how it ended, like a finished turn does
      if (run.reason === "limit" ? st?.notify_limit : st?.notify_done) void notify(text, title ?? run.command);
      if (st?.notify_sound) playChime(passed ? "done" : "limit");
    },
  });

  const closeDialog = useCallback(() => setDialog(null), []);
  return useMemo(
    () => ({ checks, edit: setDialog, save, run: (sid: string) => void run(sid), dialog, closeDialog, goal }),
    [checks, save, run, dialog, closeDialog, goal]
  );
}
