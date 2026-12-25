import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, type IssueRow, type McpServer, type Profile, type Settings } from "../api";
import { tt } from "../i18n";
import { clock } from "./automation-clock";
import { IssueQueueEngine, type QueueApi, type StartQueue } from "./issue-queue-driver";
import { endLine, summaryLine, type QueuePlan, type QueueState } from "./issue-queue";
import type { AutomationsController } from "./use-automations";

// Gives the issue queue (issue-queue-driver.ts) to the app: one engine for the
// app's life on top of the automation runner, a look every 10 seconds and
// whenever the window comes back (a hidden window's timers may be throttled),
// and the state the Issues dialog, the queue dialog and the Tasks panel card
// read. App supplies only what it owns: the notification and the settings.

const realApi: QueueApi = {
  readIssues: (workdir, numbers, withText) => api.issueQueueRead(workdir, numbers, withText),
  branches: (workdir, names) => api.issueQueueBranches(workdir, names),
  checkFolder: (workdir) => api.automationCheckFolder(workdir),
  getSession: (id) => api.getSession(id),
};

export interface UseIssueQueueOptions {
  /** the runner the queue's runs go through, the accounts and the inbox */
  automations: AutomationsController;
  getSettings: () => Settings | null;
  /** an OS notification (only while the window is away) */
  notify: (title: string, body: string) => void;
}

export interface IssueQueueController {
  /** the queue (going, or ended and not dismissed yet); null = none */
  queue: QueueState | null;
  active: boolean;
  /** the queue dialog: the issues picked and the repository's own checkout they are read in; null = closed */
  dialog: { issues: IssueRow[]; workdir: string } | null;
  openDialog: (issues: IssueRow[], workdir: string) => void;
  closeDialog: () => void;
  start: (plan: QueuePlan) => StartQueue;
  stop: () => void;
  dismiss: () => void;
  profiles: () => Profile[];
  asks: (p: Profile) => boolean;
  /** the MCP servers in Settings (an account that pre-approves them for every run can't take a queue) */
  mcpServers: () => McpServer[];
  /** the inbox rows, to find the session an issue's run made */
  automations: AutomationsController;
}

/** how a queue ended, to the person: a toast, and a notification while the window is away */
function announce(q: QueueState, o: UseIssueQueueOptions) {
  const head = endLine(q, tt);
  const sum = summaryLine(q, tt);
  const body = [head, sum].filter(Boolean).join(" · ");
  if (q.ended === "done") toast.success(head, { description: sum || undefined });
  else toast.warning(head, { description: sum || undefined });
  const st = o.getSettings();
  // the same switches a run's own notice follows: a limit by the limit one, the rest by "turn finished"
  if (q.ended === "limit" ? st?.notify_limit : st?.notify_done) o.notify(q.ended === "done" ? tt("iq.notify.done") : tt("iq.notify.stopped"), body);
}

export function useIssueQueue(o: UseIssueQueueOptions): IssueQueueController {
  const optsRef = useRef(o);
  optsRef.current = o;

  const engineRef = useRef<IssueQueueEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new IssueQueueEngine(() => {
      const x = optsRef.current;
      return {
        api: realApi,
        runner: x.automations.runner,
        profiles: x.automations.profiles,
        asks: x.automations.asks,
        now: clock.now,
        ended: (q) => announce(q, x),
      };
    });
  }
  const engine = engineRef.current;
  const queue = useSyncExternalStore(engine.subscribe, engine.snapshot);
  const [dialog, setDialog] = useState<IssueQueueController["dialog"]>(null);

  // a look every 10 s and when the window comes back; cheap when there is no queue
  useEffect(() => {
    const look = () => engine.kick();
    const id = setInterval(look, 10_000);
    const wake = () => {
      if (document.visibilityState === "visible") look();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [engine]);

  // the queue runs them oldest first, whatever order they were ticked in
  const openDialog = useCallback(
    (issues: IssueRow[], workdir: string) => setDialog({ issues: [...issues].sort((a, b) => a.number - b.number), workdir }),
    []
  );
  const closeDialog = useCallback(() => setDialog(null), []);

  return {
    queue,
    active: !!queue && !queue.ended,
    dialog,
    openDialog,
    closeDialog,
    start: (plan) => engine.start(plan),
    stop: () => engine.stop(),
    dismiss: () => engine.dismiss(),
    profiles: o.automations.profiles,
    asks: o.automations.asks,
    mcpServers: () => o.getSettings()?.mcp_servers ?? [],
    automations: o.automations,
  };
}
