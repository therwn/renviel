import type { GitDraft, Profile } from "../api";
import { READ_ONLY_PROVIDERS } from "../providers";

// Which accounts can write a commit message / pull request text (the backend's
// git_text.rs runs them read-only, like a second opinion) and how a draft
// fills the boxes. Pure, so it can be tested without a window.

/** signed-in accounts whose CLI has a read-only mode */
export function draftAccounts(profiles: Profile[]): Profile[] {
  return profiles.filter((p) => !!p.account_hint && READ_ONLY_PROVIDERS.includes(p.provider));
}

/** the account that writes: the person's pick, else the session's own when it
 *  can run read-only; null = the person has to pick one */
export function draftAccount(profiles: Profile[], sessionProfileId: string, chosenId: string | null): Profile | null {
  const usable = draftAccounts(profiles);
  return usable.find((p) => p.id === chosenId) ?? usable.find((p) => p.id === sessionProfileId) ?? null;
}

/** a commit message from a draft: the subject, a blank line, the body */
export function commitMessage(d: GitDraft): string {
  return d.body.trim() ? `${d.title.trim()}\n\n${d.body.trim()}` : d.title.trim();
}
