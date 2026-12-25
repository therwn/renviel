import type { QuickAction } from "../api";

// Quick actions (Settings → Shortcuts): shell commands typed into a new
// terminal of the session's folder — from the terminal panel's ▶ menu, ⌘K
// or ⌥⌘1…9 (Ctrl+Alt+1…9 on Windows, never AltGr: there it types
// characters like `{` on many layouts). Pure, tested.

/** the action a ⌥⌘digit key runs (Digit1 = the first), or null */
export function actionForKey(actions: QuickAction[], e: { code: string }): QuickAction | null {
  const m = /^Digit([1-9])$/.exec(e.code);
  return m ? (actions[Number(m[1]) - 1] ?? null) : null;
}

/** What a new worktree session runs first: its `on_worktree` actions, one
 *  after the other in ONE shell (a failed install stops the rest). */
export function worktreeSetup(actions: QuickAction[]): string | null {
  const cmds = actions.filter((a) => a.on_worktree && a.command.trim()).map((a) => a.command.trim());
  return cmds.length ? cmds.join(" && ") : null;
}

export type QuickActionProblem = "ws.qa.err.command" | "ws.qa.err.name";

/** A quick action worth saving: a command; a name is optional (the
 *  command stands in), but two actions can't share one. */
export function quickActionProblem(a: QuickAction, others: QuickAction[]): QuickActionProblem | null {
  if (!a.command.trim()) return "ws.qa.err.command";
  const name = actionLabel(a).toLowerCase();
  if (others.some((o) => actionLabel(o).toLowerCase() === name)) return "ws.qa.err.name";
  return null;
}

/** the name shown for an action */
export function actionLabel(a: QuickAction): string {
  return a.name.trim() || a.command.trim();
}
