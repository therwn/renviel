import { createContext, useContext } from "react";
import type { ProjectCheck, Session } from "../api";
import type { useGoalLoop } from "./goal-loop-driver";

// What the verification gate's UI (the turn footer's chip, the Changes
// panel's row, the composer's goal chip and bar) reads from App: one context,
// built by `useVerifyHost` (lib/use-verify-host.ts) and provided by
// `VerifyProvider` (components/CheckUi.tsx). Keeping it out of the props of
// Chat / TurnFooter / ChangesPanel keeps those files' diffs small.

/** the goal loop's state (per session) and the calls that drive it */
export type GoalApi = ReturnType<typeof useGoalLoop>;

export interface VerifyApi {
  /** Settings.checks: repository folder → its check */
  checks: Record<string, ProjectCheck>;
  /** opens the dialog to set up, change or remove this session's project check */
  edit: (session: Session) => void;
  /** saves (or, with null, removes) a project's check */
  save: (key: string, check: ProjectCheck | null) => Promise<void>;
  /** runs the session's check now; the result goes on the latest turn */
  run: (sessionId: string) => void;
  /** the project's check dialog is open for this session (null = closed) */
  dialog: Session | null;
  closeDialog: () => void;
  /** "keep going until the check passes" (lib/goal-loop.ts) */
  goal: GoalApi;
}

export const VerifyContext = createContext<VerifyApi | null>(null);

/** the gate's context; null outside the provider (a test, a stripped-down view) */
export const useVerify = () => useContext(VerifyContext);
