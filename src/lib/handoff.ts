import type { ChatMsg, Session } from "../api";

export interface PendingSwitch {
  profileId: string;
  docPath: string;
  label: string;
  /** injectable handoff context — sent silently with the next message */
  prompt: string;
  /** switch_provider already ran; only the handoff prompt is still owed
   *  (the send after the switch failed — retry must not lose the context) */
  applied?: boolean;
  /** `transcriptStamp` of the session the note was written from — a send
   *  after the transcript changed writes the note again */
  stamp?: string;
  /** applied switch: the account it came from — picking it again undoes
   *  the switch (switch_provider restores that account's session) */
  undoTo?: string;
}

/** Changes whenever the transcript does in a way a handoff note shows: an
 *  edit/retry cuts messages, a turn or a second opinion adds some, an undo
 *  reverts a turn's files. A note written at another stamp describes a
 *  different transcript — it would repeat a resent request, carry dropped
 *  turns or list reverted files. */
export function transcriptStamp(session: Pick<Session, "messages">): string {
  const msgs = session.messages;
  const last = msgs[msgs.length - 1];
  // (an extra folder put back on its own — an undo that stopped half way — counts too)
  const reverted = msgs.reduce((n, m) => n + (m.turn?.reverted ? 1 : 0) + (m.turn?.extra?.filter((e) => e.reverted).length ?? 0), 0);
  return [msgs.length, last?.ts ?? "", last?.role ?? "", last?.kind ?? "", reverted].join(":");
}

/** The handoff a session still owes its next message: switch_provider already
 *  ran (the transcript ends in its `system/switch` divider, which carries the
 *  note in `detail`) but no message has gone out since — e.g. the send right
 *  after the switch failed. A second opinion answered meanwhile doesn't
 *  count: it sends nothing on the session's behalf. Read from the persisted
 *  transcript, so it survives navigating away and app restarts; the backend
 *  keeps the note current (an edit/retry or undo renders it again). A fork's
 *  copied divider doesn't count (`handoffs` is empty there; the fork's own
 *  seed carries the context). Mirrors `handoff::owed_switch`. */
export function owedHandoff(
  session: Pick<Session, "messages" | "handoffs" | "profile_id">,
): PendingSwitch | null {
  const msgs = session.messages;
  let i = msgs.length - 1;
  while (i >= 0 && msgs[i].role === "agent" && msgs[i].kind === "second") i--;
  const last: ChatMsg | undefined = msgs[i];
  if (!last || last.role !== "system" || last.kind !== "switch" || !last.detail?.trim()) return null;
  if (!session.handoffs?.length) return null;
  let undoTo: string | undefined;
  try {
    const id = JSON.parse(last.text)?.undo?.profile_id;
    if (typeof id === "string" && id !== session.profile_id) undoTo = id;
  } catch {
    /* an older divider: nothing to undo to */
  }
  return {
    profileId: session.profile_id,
    docPath: "",
    label: last.profile_label ?? "",
    prompt: last.detail,
    applied: true,
    undoTo,
  };
}
