import type { ConfirmYes } from "./confirm-words";
import { tt } from "../i18n";
import { oneLine } from "./one-line";

export { oneLine };

/** What a commit / push / branch folder in the person's repository would run
 *  or where it sends the work (gitops.rs `GitConsent`). The backend refuses
 *  with `git:confirm:<json>` until the person allows this exact set once; an
 *  agent that plants a hook or a `core.sshCommand` changes it, so the next
 *  Commit / Push / own-branch start asks again. */
export type GitConsent = {
  action: "commit" | "push" | "worktree";
  hooks: string[];
  config: string[];
  destination: string | null;
  fingerprint: string;
};

export const CONSENT_ERR = "git:confirm:";

/** The consent request inside a refused commit / push, else null. */
export function parseConsent(e: unknown): GitConsent | null {
  const s = String(e);
  const at = s.indexOf(CONSENT_ERR);
  if (at < 0) return null;
  try {
    const c = JSON.parse(s.slice(at + CONSENT_ERR.length)) as GitConsent;
    return typeof c?.fingerprint === "string" && Array.isArray(c.hooks) && Array.isArray(c.config) ? c : null;
  } catch {
    return null;
  }
}

const MAX_LINES = 10;

function list(items: string[]): string[] {
  const shown = items.slice(0, MAX_LINES).map((x) => `  • ${oneLine(x)}`);
  if (items.length > MAX_LINES) shown.push(`  ${tt("ws.git.consent.more", { n: items.length - MAX_LINES })}`);
  return shown;
}

const RUNS = {
  commit: "ws.git.consent.runsCommit",
  push: "ws.git.consent.runsPush",
  worktree: "ws.git.consent.runsWorktree",
  fetch: "ws.git.consent.runsFetch",
} as const;

export function consentMessage(c: GitConsent): string {
  const out: string[] = [];
  if (c.destination) out.push(tt("ws.git.consent.dest"), `  ${oneLine(c.destination, 300)}`, "");
  if (c.hooks.length || c.config.length) {
    out.push(tt(RUNS[c.action] ?? RUNS.commit));
    if (c.hooks.length) out.push(tt("ws.git.consent.hooks"), ...list(c.hooks));
    if (c.config.length) out.push(tt("ws.git.consent.config"), ...list(c.config));
    out.push("");
  }
  out.push(tt("ws.git.consent.ask"));
  return out.join("\n");
}

/** Runs `run`; when the backend asks for consent, shows what the repository
 *  would run and retries with the shown fingerprint on yes. null = the
 *  person said no (nothing ran). */
export async function withGitConsent<T>(
  run: (allow?: string) => Promise<T>,
  confirm: (message: string, title: string, opts: { yes: ConfirmYes }) => Promise<boolean>,
): Promise<T | null> {
  try {
    return await run();
  } catch (e) {
    const c = parseConsent(e);
    if (!c) throw e;
    if (!(await confirm(consentMessage(c), tt("ws.git.consent.title"), { yes: "allow" }))) return null;
    return await run(c.fingerprint);
  }
}
