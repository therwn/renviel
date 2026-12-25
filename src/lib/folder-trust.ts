import type { ChatMsg, Session } from "../api";

// A folder that holds a CLI's project configuration (hooks, MCP servers,
// plugins, key helpers…) isn't started with it until the person trusts the
// folder (src-tauri/src/folder_trust.rs). A turn that ran without it, or was
// not started at all, leaves a hidden `system/foldertrust` row (detail = JSON)
// and the chat shows a card at the end of the transcript. "Trust this folder"
// calls `trust_folder(session)`, which takes the folder from the stored
// session — the webview never names a path — and then the card offers the
// last request again through the Retry road.

// "git": Claude Code, in its untrusted-folder mode, refused git in a
// repository inside the folder (folder_trust::git_notice_row); trusting the
// folder lifts that only for a repository the person trusted with the
// account's own Claude Code (`trustHelps`), and adding the repository to the session works for
// any of them.
export type FolderTrustVerdict = "restricted" | "refused" | "git";

export interface FolderTrustCard {
  verdict: FolderTrustVerdict;
  /** the project files that were held back, as the backend named them */
  files: string[];
  /** the person already trusted the folder (the card offers the resend) */
  trusted: boolean;
  /** trusting the folder changes what was refused, so the card offers it.
   *  Always for "restricted" / "refused"; for "git" only when a refused
   *  repository is trusted by the account's Claude Code (otherwise git stays refused
   *  there and the card names adding the repository instead) */
  trustHelps: boolean;
  /** index of the card's row in the transcript */
  index: number;
  /** key for dismissing (the row's time) */
  key: number;
}

/** What a Claude walk for nested skills that couldn't finish names
 *  (folder_trust::NESTED_UNCHECKED): not a file that was found, so the card
 *  says it in its own words and doesn't list it. */
export const NESTED_UNCHECKED = "**/.claude/skills";

/** The folder a walk that couldn't finish is about, or null for a file that
 *  was found: "" for the session's own folder (the bare marker), the added
 *  folder's path for an added one (the backend joins the marker onto it:
 *  `/abs/lib/**` + `/.claude/skills`, or `C:\x\lib\**` + `/.claude/skills`). */
export function uncheckedFolder(f: string): string | null {
  if (f === NESTED_UNCHECKED) return "";
  for (const sep of ["/", "\\"]) {
    if (f.endsWith(sep + NESTED_UNCHECKED)) return f.slice(0, -(NESTED_UNCHECKED.length + 1));
  }
  return null;
}

/** the detail of a `system/foldertrust` row; anything malformed reads as "restricted, no files" */
export function parseFolderTrust(
  detail: string | null | undefined,
): Pick<FolderTrustCard, "verdict" | "files" | "trusted" | "trustHelps"> {
  let v: unknown;
  try {
    v = detail ? JSON.parse(detail) : null;
  } catch {
    v = null;
  }
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === "string").slice(0, 40) : [];
  const verdict: FolderTrustVerdict = o.verdict === "refused" || o.verdict === "git" ? o.verdict : "restricted";
  return {
    verdict,
    files,
    trusted: o.trusted === true,
    trustHelps: verdict !== "git" || o.trustHelps === true,
  };
}

/** The card for a session, or null: the transcript ends at a foldertrust row
 *  (a second opinion, the hidden summary row and the error row of a refused
 *  turn don't count), nothing runs. */
export function folderTrustCard(messages: readonly ChatMsg[], o: { running: boolean }): FolderTrustCard | null {
  if (o.running) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "agent" && m.kind === "second") continue;
    if (m.role === "system" && (m.kind === "turn" || m.kind === "error")) continue;
    if (m.role === "system" && m.kind === "foldertrust") {
      return { ...parseFolderTrust(m.detail), index: i, key: m.ts };
    }
    return null;
  }
  return null;
}

/** A side run (a second opinion, a workflow's review step, the commit / PR
 *  text) refused for an untrusted folder: the backend's `folder-trust:` and
 *  JSON `{provider, files}` (main.rs second_opinion / draft_git_text). Such a
 *  run writes nothing into the session, so no card can be drawn: the window
 *  says it with a "Trust this folder" toast instead. Null: another error. */
export function sideRefusal(e: unknown): { provider: string; files: string[] } | null {
  const m = /folder-trust:(\{[\s\S]*\})\s*$/.exec(String(e));
  if (!m) return null;
  let v: unknown;
  try {
    v = JSON.parse(m[1]);
  } catch {
    return null;
  }
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  if (typeof o.provider !== "string" || !o.provider) return null;
  const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === "string").slice(0, 40) : [];
  return { provider: o.provider, files };
}

/** a path as the Settings list shows it: the folder's name, then where it is */
export function trustedFolderParts(path: string): { name: string; where: string } {
  const t = path.replace(/[\\/]+$/, "");
  const cut = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\"));
  return cut < 0 ? { name: t || path, where: "" } : { name: t.slice(cut + 1) || t, where: t.slice(0, cut) };
}

/** "Trust this folder": only the session's id goes to the backend (it takes the
 *  folder from the stored session); the session it returns, with its notes
 *  marked trusted, is what the chat shows next. Rejects with the backend's words. */
export async function trustSessionFolder(
  sessionId: string,
  call: (sessionId: string) => Promise<Session>,
  show: (s: Session) => void,
): Promise<void> {
  show(await call(sessionId));
}
