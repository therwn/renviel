// Scheduled tasks agents proposed (task_proposals.rs), per proposing session,
// until the person opens one in the editor or dismisses it. Every window keeps
// its own copy: read from the backend until a read succeeds, then kept by the
// `task-proposal` event.
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type Profile, type SessionInfo, type TaskProposal } from "../api";
import { automationAccounts, blankAutomation, type Automation } from "./automations";

let list: TaskProposal[] = [];
let listening = false;
let fetched = false;
let fetching = false;
const listeners = new Set<() => void>();

function set(next: TaskProposal[]) {
  list = next;
  for (const l of listeners) l();
}

function merge(cur: TaskProposal[], add: TaskProposal[]): TaskProposal[] {
  const seen = new Set(cur.map((p) => p.id));
  return [...cur, ...add.filter((p) => !seen.has(p.id))].sort((a, b) => a.at - b.at);
}

function start() {
  if (!listening) {
    listening = true;
    void listen<TaskProposal>("task-proposal", (e) => set(merge(list, [e.payload])));
  }
  if (fetched || fetching) return;
  fetching = true;
  api
    .taskProposalsPending()
    .then((l) => {
      fetched = true;
      set(merge(list, l));
    })
    .catch(() => {})
    .finally(() => {
      fetching = false;
    });
}

const EMPTY: TaskProposal[] = [];
let lastFor = new Map<string, TaskProposal[]>();

export function useTaskProposals(sessionId: string): TaskProposal[] {
  return useSyncExternalStore(
    (l) => {
      start();
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => {
      const mine = list.filter((p) => p.session_id === sessionId);
      if (mine.length === 0) return EMPTY;
      const prev = lastFor.get(sessionId);
      if (prev && prev.length === mine.length && prev.every((p, i) => p === mine[i])) return prev;
      lastFor = new Map(lastFor).set(sessionId, mine);
      return mine;
    }
  );
}

export function dropTaskProposal(id: string) {
  set(list.filter((p) => p.id !== id));
  void api.taskProposalDone(id).catch(() => {});
}

/** The editor's starting point for a proposal: the session's account when it
 *  can run unattended (else the first that can), the session's folder, the
 *  proposed cron and mode, switched on. The editor and `automation_save`
 *  check it like any task. */
export function proposalDraft(p: TaskProposal, session: SessionInfo | null, profiles: Profile[], id: string): Automation {
  const ok = automationAccounts(profiles);
  const profile = ok.find((x) => x.id === session?.profile_id) ?? ok[0];
  return {
    ...blankAutomation(id, profile?.id ?? "", session?.workdir ?? ""),
    name: p.name,
    prompt: p.prompt,
    schedule: { kind: "cron", expr: p.cron },
    mode: p.mode,
    enabled: true,
  };
}
