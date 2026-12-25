import type { ChatMsg, FileStat, Provider, Session, TurnMeta } from "../api";
import { turnCanUndo, turnParts } from "./folders";
import { msgProvider } from "./msg-provider";
import { checkState, type CheckState } from "./check";
import { isRequestAt, isSteeredAt } from "./requests";

// The History and Changes panels read the session's transcript — pure, so
// the rules are tested without a DOM.

export type TurnOutcome = "ok" | "error" | "limit" | "none";

export interface HistoryTurn {
  /** index of the user message that started the turn */
  user: number;
  /** index of the message holding the turn's summary (TurnMeta), if any */
  meta: number | null;
  request: string;
  ts: number;
  provider: Provider | null;
  label: string | null;
  turn: TurnMeta | null;
  /** how it ended: an error / usage limit row, or no reply yet */
  outcome: TurnOutcome;
  /** what the project's check said after the turn (null = it didn't run) */
  check: CheckState | null;
}

/** Every request of the session, oldest first, with what answered it. */
export function sessionTurns(s: Session): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  let cur: HistoryTurn | null = null;
  s.messages.forEach((m: ChatMsg, i) => {
    // a message that joined the running turn (a steer) is part of that turn
    if (m.role === "user" && isSteeredAt(s.messages, i)) return;
    if (m.role === "user") {
      cur = {
        user: i,
        meta: null,
        request: m.text.trim(),
        ts: m.ts,
        provider: null,
        label: null,
        turn: null,
        outcome: "none",
        check: null,
      };
      out.push(cur);
      return;
    }
    if (!cur || (m.role === "agent" && m.kind === "second")) return;
    if (!cur.provider && msgProvider(m) && (m.role === "agent" || m.role === "system")) {
      cur.provider = msgProvider(m);
      cur.label = m.profile_label ?? null;
    }
    if (m.turn) {
      cur.meta = i;
      cur.turn = m.turn;
      cur.check = m.turn.check ? checkState(m.turn.check) : null;
    }
    if (m.role === "system" && m.kind === "usagelimit") cur.outcome = "limit";
    else if (m.role === "system" && m.kind === "error") cur.outcome = cur.outcome === "limit" ? "limit" : "error";
    else if (m.role === "agent" && cur.outcome === "none") cur.outcome = "ok";
  });
  return out;
}

export interface FileChange {
  path: string;
  status: "A" | "M" | "D";
  added: number;
  removed: number;
  /** how many turns changed it */
  turns: number;
  /** one of the session's extra folders (absolute): `path` is relative to it.
   *  Absent = the session's own folder. */
  folder?: string;
}

/** A file's status across turns: added then edited stays added, added then
 *  deleted is gone (null), deleted then added again reads as modified. */
export function combineStatus(prev: FileChange["status"] | undefined, cur: string): FileChange["status"] | null {
  const c = cur === "A" || cur === "D" ? cur : "M";
  if (!prev) return c;
  if (prev === "A") return c === "D" ? null : "A";
  if (c === "D") return "D";
  if (prev === "D") return "M";
  return "M";
}

/** What the agent changed in this session, per file — turns that weren't
 *  undone, in the session's current folder (the same span session_diff
 *  shows). Line counts add up across turns. Files of the session's extra
 *  folders follow, folder by folder (`folder`; the same span `session_diff`
 *  shows for that folder). */
export function sessionFiles(s: Session): FileChange[] {
  const files = new Map<string, FileChange>();
  const add = (folder: string | undefined, list: FileStat[]) => {
    for (const f of list) {
      // a path can't hold NUL: one key per (folder, file)
      const key = folder ? `${folder}\0${f.path}` : f.path;
      const prev = files.get(key);
      const status = combineStatus(prev?.status, f.status);
      if (!status) {
        files.delete(key);
        continue;
      }
      files.set(key, {
        path: f.path,
        status,
        added: (prev?.added ?? 0) + f.added,
        removed: (prev?.removed ?? 0) + f.removed,
        turns: (prev?.turns ?? 0) + 1,
        ...(folder ? { folder } : {}),
      });
    }
  };
  for (const m of s.messages) {
    const tm = m.turn;
    if (!tm || tm.reverted) continue;
    if (tm.files?.length && !(tm.workdir && tm.workdir !== s.workdir)) add(undefined, tm.files as FileStat[]);
    for (const e of tm.extra ?? []) {
      if (!e.reverted && !e.skipped && e.files?.length) add(e.workdir, e.files);
    }
  }
  // the session's own folder first, each extra folder in the order a turn first changed it
  const rank = new Map<string, number>();
  for (const f of files.values()) if (f.folder && !rank.has(f.folder)) rank.set(f.folder, rank.size);
  const at = (f: FileChange) => (f.folder ? (rank.get(f.folder) ?? 0) + 1 : 0);
  return [...files.values()].sort((a, b) => at(a) - at(b) || a.path.localeCompare(b.path));
}

/** For each of the session's files (`folder` NUL `path`, no folder = the
 *  session's own) the checkpoint after the last turn that changed it: as long
 *  as it stays the same, so does the file's diff over the session. */
export function fileStamps(s: Session): Map<string, string> {
  const out = new Map<string, string>();
  const add = (folder: string, files: FileStat[] | undefined, post: string | null | undefined) => {
    for (const f of files ?? []) out.set(`${folder}\0${f.path}`, post ?? "");
  };
  for (const { turn: tm } of s.messages) {
    if (!tm || tm.reverted) continue;
    if (!(tm.workdir && tm.workdir !== s.workdir)) add("", tm.files as FileStat[] | undefined, tm.post);
    for (const e of tm.extra ?? []) if (!e.reverted && !e.skipped) add(e.workdir, e.files, e.post);
  }
  return out;
}

/** The newest turn that can still be undone (the History panel offers it
 *  there, like /undo). */
export function undoableTurn(turns: HistoryTurn[]): HistoryTurn | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t.turn && t.meta != null) return turnCanUndo(t.turn) ? t : null;
  }
  return null;
}

/** What the latest turn left changed, undone parts left out. */
export interface TurnChanges {
  /** files, in every folder the turn tracked (beyond the listed rows too) */
  files: number;
  /** lines, summed over the listed rows */
  added: number;
  removed: number;
  /** every changed file is listed, so the line counts are the whole turn's
   *  (a big turn keeps its first rows only: `TurnMeta.files_total`) */
  exact: boolean;
}

/** The latest request's TurnMeta: the last one after the session's last user
 *  message, a second opinion's answer skipped. The same turn `sessionTurns`
 *  ends on (a test holds them together), read from the end of the transcript
 *  only, since the sidebar's status grouping (lib/session-status.ts) does this for
 *  every session on each update. */
export function latestTurnMeta(messages: readonly ChatMsg[]): TurnMeta | null {
  let i = messages.length - 1;
  while (i >= 0 && !isRequestAt(messages, i)) i--;
  // rows before the first request belong to no turn (a fork's seed, a note)
  if (i < 0) return null;
  let meta: TurnMeta | null = null;
  for (let k = i + 1; k < messages.length; k++) {
    const m = messages[k];
    if (m.role === "agent" && m.kind === "second") continue;
    if (m.turn) meta = m.turn;
  }
  return meta;
}

/** The files the latest turn changed and that weren't undone, in the session's
 *  own folder and its extra ones (lib/folders.ts `turnParts`). A turn that ran
 *  in another folder than the session's current one counts only its extra
 *  folders, like the Changes panel (`sessionFiles`). null = nothing changed,
 *  or nothing is known (no turn yet, a running one, a stopped one with no
 *  summary). */
export function latestChanges(s: Pick<Session, "messages" | "workdir">): TurnChanges | null {
  const meta = latestTurnMeta(s.messages);
  if (!meta) return null;
  const out: TurnChanges = { files: 0, added: 0, removed: 0, exact: true };
  for (const part of turnParts(meta)) {
    if (part.reverted) continue;
    if (part.folder === null && meta.workdir && meta.workdir !== s.workdir) continue;
    out.files += part.total;
    for (const f of part.files) {
      out.added += f.added;
      out.removed += f.removed;
    }
    if (part.files.length < part.total) out.exact = false;
  }
  return out.files > 0 ? out : null;
}
