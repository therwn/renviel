import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, confirmDialog, type Profile, type Settings } from "../api";
import { currentLang, tt } from "../i18n";
import { errorText } from "./error-text";
import { clock } from "./automation-clock";
import { AutomationRunner, type RunnerApi, type RunnerDeps, type RunnerState } from "./automation-runner";
import {
  asksForApproval,
  automationProblem,
  MAX_CONCURRENT,
  nextRunFor,
  resultLine,
  unreadCount,
  type Automation,
  type AutomationRun,
} from "./automations";
import { ISSUE_SOURCE } from "./issue-queue";
import { storeBudget } from "./budget-store";

// Wires the automation runner into the app: one runner for the app's life,
// the 20 s tick (plus whenever the window comes back — a hidden window's
// timers may be throttled), the settings' list kept in step, and the actions
// the Tasks panel section, the editor, the sidebar and ⌘K share. App only
// supplies what it owns: its send path, `done` waiters and notifications.

const realApi: RunnerApi = {
  createSession: (p, w) => api.createSession(p, w),
  createWorktreeSession: (p, w, n) => api.createWorktreeSession(p, w, n),
  renameSession: (id, title) => api.renameSession(id, title),
  getSession: (id) => api.getSession(id),
  deleteSession: (id, discard) => api.deleteSession(id, discard),
  branchUntouched: (id) => api.sessionBranchUntouched(id),
  runningTurns: () => api.runningTurns(),
  armTurn: (sid, mode, name, source) => api.automationArmTurn(sid, mode, name, source),
  saveRun: (run) => api.automationRunSave(run),
  markRead: (ids) => api.automationRunsMarkRead(ids),
  clearRuns: () => api.automationRunsClear(),
  saveAutomation: (a) => api.automationSave(a),
  deleteAutomation: (id) => api.automationDelete(id),
};

export interface UseAutomationsOptions {
  settings: Settings | null;
  /** the saved list changed: App keeps `settings.automations` in step */
  onSaved: (list: Automation[]) => void;
  /** accounts, sessions and settings are loaded */
  ready: boolean;
  profiles: () => Profile[];
  /** the account's permission mode now (Settings, else the provider's default) */
  permission: (p: Profile) => string;
  sendTo: (sid: string, text: string) => Promise<boolean>;
  /** a running turn, the queue dispatcher or a workflow has the session */
  busy: (sid: string) => boolean;
  waitDone: (key: string) => { promise: Promise<boolean>; cancel: () => void };
  stopTurn: (sid: string) => void;
  refreshSessions: () => void;
  /** an OS notification (only while the window is away) */
  notify: (title: string, body: string) => void;
  getSettings: () => Settings | null;
  /** show a session (App's own opener) */
  openSession: (id: string) => void;
  /** App's own delete (closes the chat if it is on screen, drops the draft,
   *  terminals, review comments and queue); left out = the bare backend call */
  removeSession?: (id: string, discard: boolean) => Promise<void>;
  /** true = start nothing now (an app update is being installed: on Windows
   *  its installer quits the app, which would cut a fresh run off) */
  paused?: () => boolean;
}

export interface AutomationsController {
  /** the runner itself: another source of runs (the issue queue) starts its own through it */
  runner: AutomationRunner;
  state: RunnerState;
  unread: number;
  running: number;
  /** the editor is open: `edit` = the automation being changed, null = a new
   *  one; `fresh` = `edit` is a new one filled in already (an agent's proposal) */
  editor: { edit: Automation | null; fresh?: boolean } | null;
  openEditor: (edit?: Automation, fresh?: boolean) => void;
  closeEditor: () => void;
  /** rejects with the backend's words when it refuses (an account a person must drive…) */
  save: (a: Automation) => Promise<void>;
  remove: (a: Automation) => Promise<void>;
  setEnabled: (a: Automation, on: boolean) => Promise<void>;
  runNow: (automationId: string) => void;
  stop: (runId: string) => void;
  markRead: (ids: string[]) => void;
  markAllRead: () => void;
  clear: () => Promise<void>;
  openRunSession: (run: AutomationRun) => Promise<void>;
  nextRun: (a: Automation) => number | null;
  now: () => number;
  profiles: () => Profile[];
  asks: (p: Profile) => boolean;
  /** the account's permission mode now (Settings, else the provider's default) */
  permission: (p: Profile) => string;
}

export function useAutomations(o: UseAutomationsOptions): AutomationsController {
  const optsRef = useRef(o);
  optsRef.current = o;

  const runnerRef = useRef<AutomationRunner | null>(null);
  if (!runnerRef.current) {
    const deps = (): RunnerDeps => {
      const x = optsRef.current;
      return {
        // a run that leaves nothing deletes its session through App, never behind its back
        api: x.removeSession ? { ...realApi, deleteSession: x.removeSession } : realApi,
        now: clock.now,
        ready: () => x.ready,
        profiles: x.profiles,
        asks: (p) => asksForApproval(p.provider, x.permission(p)),
        sendTo: x.sendTo,
        busy: x.busy,
        waitDone: x.waitDone,
        stopTurn: x.stopTurn,
        sessionsChanged: x.refreshSessions,
        finished: (run) => {
          // an issue's run is one of a queue: the queue says how it all went when it ends (lib/issue-queue-driver.ts)
          if (run.source === ISSUE_SOURCE) return;
          // the app's own "turn finished" notice stays quiet for these sessions: this is the one
          const st = x.getSettings();
          if (run.status === "limit" ? st?.notify_limit : st?.notify_done) x.notify(run.name, resultLine(run, tt));
        },
        t: tt,
        lang: currentLang,
        budget: storeBudget,
      };
    };
    runnerRef.current = new AutomationRunner(deps);
  }
  const runner = runnerRef.current;
  const state = useSyncExternalStore(runner.subscribe, runner.getState);

  const [editor, setEditor] = useState<{ edit: Automation | null; fresh?: boolean } | null>(null);

  // the saved list (settings.json) → the runner; a copy that is behind never moves a schedule back
  useEffect(() => {
    runner.setAutomations(o.settings?.automations ?? []);
  }, [runner, o.settings?.automations]);

  // the inbox file, once; a run the window lost track of is taken over or settled
  useEffect(() => {
    let alive = true;
    api
      .automationRuns()
      .then((rs) => {
        if (!alive) return;
        runner.loadRuns(rs);
        void runner.reconcile();
      })
      .catch(() => alive && runner.loadRuns([]));
    return () => {
      alive = false;
    };
  }, [runner]);

  // one tick every ~20 s and whenever the window comes back, like the usage-limit
  // auto-continue; a run due while Renviel was closed starts at the first tick after launch
  useEffect(() => {
    const tick = () => {
      if (!optsRef.current.paused?.()) runner.tick();
    };
    const id = setInterval(tick, 20_000);
    const wake = () => {
      if (document.visibilityState === "visible") tick();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [runner]);
  useEffect(() => {
    if (o.ready && state.loaded && !optsRef.current.paused?.()) runner.tick();
  }, [runner, o.ready, state.loaded]);

  const asks = useCallback((p: Profile) => asksForApproval(p.provider, optsRef.current.permission(p)), []);

  const save = useCallback(
    async (a: Automation) => {
      const list = await runner.saveAutomation(a);
      optsRef.current.onSaved(list);
    },
    [runner]
  );

  return {
    runner,
    state,
    unread: unreadCount(state.runs),
    running: state.runs.filter((r) => r.status === "running").length,
    editor,
    openEditor: (edit, fresh) => setEditor({ edit: edit ?? null, fresh }),
    closeEditor: () => setEditor(null),
    save,
    remove: async (a) => {
      if (!(await confirmDialog(tt("auto.deleteConfirm", { name: a.name }), tt("auto.deleteTitle"), { yes: "delete" }))) return;
      try {
        optsRef.current.onSaved(await runner.deleteAutomation(a.id));
      } catch (e) {
        toast.error(tt("auto.saveFailed", { error: errorText(e) }));
      }
    },
    setEnabled: async (a, on) => {
      if (on) {
        const problem = automationProblem(a, optsRef.current.profiles(), asks);
        if (problem) {
          toast.error(tt(problem));
          return;
        }
      }
      try {
        await save({ ...a, enabled: on });
      } catch (e) {
        toast.error(tt("auto.saveFailed", { error: errorText(e) }));
      }
    },
    runNow: (id) => {
      const a = runner.getState().automations.find((x) => x.id === id);
      const r = runner.runNow(id);
      if (r.ok) return;
      if (r.reason === "problem") toast.error(tt(r.problem));
      else if (r.reason === "cap") toast.info(tt("auto.busy.cap", { n: MAX_CONCURRENT }));
      else if (r.reason === "same") toast.info(tt("auto.busy.same"));
    },
    stop: (id) => runner.stop(id),
    markRead: (ids) => runner.markRead(ids),
    markAllRead: () => runner.markAllRead(),
    clear: async () => {
      if (await confirmDialog(tt("auto.clearConfirm"), tt("auto.clearTitle"), { yes: "clear" })) runner.clear();
    },
    openRunSession: async (run) => {
      if (!run.session_id) return;
      runner.markRead([run.id]);
      const s = await api.getSession(run.session_id).catch(() => null);
      if (!s) {
        toast.info(tt("auto.sessionGone"));
        return;
      }
      optsRef.current.openSession(run.session_id);
    },
    nextRun: (a) => nextRunFor(a, state.runs, clock.now()),
    now: clock.now,
    profiles: o.profiles,
    asks,
    permission: o.permission,
  };
}
