// A send the backend refuses (send_message checks the account's CLI, Node.js,
// an endpoint token, API-key billing… before it stores anything) must not lose what
// the person wrote. Two roads, one owner each, so the text never comes back
// twice:
//  - a resend that first cut the transcript (edit, retry, Cursor's "Allow
//    once", auto-continue after a usage limit): truncate_session already
//    dropped the request, so the sender (App.sendTo, the session window's
//    host) puts it back into the message box (`restoreRefused`);
//  - a plain message from the composer: the composer cleared itself before the
//    answer came, and puts it back itself when nothing was typed since
//    (`composerRestore`, Chat's sendNow).
import { addToDraft } from "./drafts";

export interface Refused {
  sent: boolean;
  /** the index the send cut the transcript at, if it did */
  truncateIdx?: number;
  text: string;
  attachments: string[];
}

/** Puts a refused resend back into the session's message box (the open
 *  composer, else the saved draft). Says whether it did. */
export function restoreRefused(sid: string, r: Refused): boolean {
  if (r.sent || r.truncateIdx == null) return false;
  if (!r.text.trim() && !r.attachments.length) return false;
  addToDraft(sid, r.text, r.attachments);
  return true;
}

/** What the composer should hold again after a plain message it sent was
 *  refused: the message, but only while the composer is still empty (the
 *  person may have typed something else since: that is never overwritten).
 *  `placeholder` is the text an attachment-only message is sent with ("see
 *  attached"), which isn't the person's own. Null = leave it as it is. */
export function composerRestore(
  now: { text: string; attachments: string[] },
  refused: { text: string; attachments: string[] },
  placeholder?: string
): { text: string; attachments: string[] } | null {
  if (now.text.trim() || now.attachments.length) return null;
  return ownWords(refused, placeholder);
}

/** the refused message as the person wrote it (no "see attached"); null = nothing of theirs */
function ownWords(refused: { text: string; attachments: string[] }, placeholder?: string): { text: string; attachments: string[] } | null {
  const text = refused.attachments.length && refused.text === placeholder ? "" : refused.text;
  if (!text.trim() && !refused.attachments.length) return null;
  return { text, attachments: refused.attachments };
}

/** A refused plain message the composer can't take back (something was typed
 *  since): what goes to the stash instead, so it isn't lost. Null =
 *  composerRestore takes it, or there's nothing. */
export function refusedToStash(
  now: { text: string; attachments: string[] },
  refused: { text: string; attachments: string[] },
  placeholder?: string
): { text: string; attachments: string[] } | null {
  if (!now.text.trim() && !now.attachments.length) return null;
  return ownWords(refused, placeholder);
}
