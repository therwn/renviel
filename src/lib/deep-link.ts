// renviel:// links (src-tauri/src/deep_link.rs reads and checks them): a link
// opens the New session dialog filled in, with the prompt put aside as the new
// session's draft, or opens an existing session. Nothing is sent and no branch
// folder is made by a link: the person reviews the dialog and starts it.
// Pure: App.tsx asks the backend for the waiting link, Sidebar.tsx draws.
import type { Profile, Provider } from "../api";
import type { I18nKey } from "../i18n";

/** what deep_link.rs hands the main window (`deep_link_take`) */
export type DeepLink =
  | {
      kind: "new";
      prompt: string | null;
      folder: string | null;
      provider: Provider | null;
      stripped: boolean;
      cut: boolean;
      /** runs of empty lines were closed up (deep_link.rs `clean_prompt`) */
      spaced: boolean;
      bad_folder: boolean;
      bad_provider: boolean;
    }
  | { kind: "session"; id: string }
  | { kind: "missing" }
  | { kind: "bad" };

/** what the New session dialog opens with (Sidebar.tsx) */
export interface NewSessionRequest {
  folder: string | null;
  /** an account of the link's provider, signed in (null = the dialog's own pick) */
  profileId: string | null;
  /** the new session's draft: it goes into the message box, never sent */
  prompt: string | null;
  /** what the link asked for that was changed or left out */
  notes: I18nKey[];
  nonce: number;
}

/** the link to a session ("Copy link" in a row's menu) */
export const sessionLink = (id: string): string => `renviel://session/${encodeURIComponent(id)}`;

/** Whether a prompt may not fit the start view's message box (StartView.tsx:
 *  `max-h-60`, about ten lines; measured in WKWebView), counted the way a
 *  narrow window wraps it: 60 characters a line. A link's prompt that doesn't
 *  fit says so, so the part below the box isn't sent unread. */
export function longerThanBox(prompt: string | null): boolean {
  if (!prompt) return false;
  const lines = prompt.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil([...l].length / 60)), 0);
  return lines > 8;
}

/** A `new` link as the dialog's starting point: the first signed-in account of
 *  the link's provider, the folder, the prompt, and the notes to show. */
export function newSessionRequest(
  link: Extract<DeepLink, { kind: "new" }>,
  profiles: readonly Pick<Profile, "id" | "provider" | "account_hint">[],
  nonce: number
): NewSessionRequest {
  const notes: I18nKey[] = [];
  if (link.stripped) notes.push("dl.stripped");
  if (link.spaced) notes.push("dl.spaced");
  if (link.cut) notes.push("dl.cut");
  if (longerThanBox(link.prompt)) notes.push("dl.long");
  if (link.bad_folder) notes.push("dl.badFolder");
  if (link.bad_provider) notes.push("dl.badProvider");
  const profile = link.provider ? profiles.find((p) => p.provider === link.provider && p.account_hint) : undefined;
  return { folder: link.folder, profileId: profile?.id ?? null, prompt: link.prompt, notes, nonce };
}
