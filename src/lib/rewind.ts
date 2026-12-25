import { invoke } from "@tauri-apps/api/core";
import type { ChatMsg, FileStat, PlanItem, Session } from "../api";
import { isRequestAt } from "./requests";

// Rewind a session to one of its requests (rewind.rs), implement a plan in a
// fresh session and carry a fork's work back to its source (merge_back.rs).
// Nothing here sends anything to an agent: each one ends in a draft the person
// reads and sends.

export type RewindMode = "both" | "code" | "conversation";

/** One folder of the rewind dialog (multi_folder::FolderPreview). */
export interface RewindFolder {
  workdir: string;
  /** the first rows of what goes back */
  files: FileStat[];
  total: number;
  /** files edited again after the last turn: a rewind overwrites that work */
  changed_since: string[];
  changed_since_unknown?: boolean;
  /** created-looking files left alone: they were there before the turns */
  kept?: string[];
  /** files a rewound turn touched that were also edited between two of the
   *  turns (by hand, by another session): that edit goes back too */
  between?: string[];
}

export interface RewindPreview {
  /** the session's own folder first, then each extra folder */
  folders: RewindFolder[];
  /** turns whose code goes back */
  turns: number;
  /** later turns that ran in another folder: they stay */
  elsewhere: number;
  /** later turns without checkpoints: their edits stay */
  untracked: number;
}

export interface Rewound {
  session: Session;
  /** the request the conversation rewind cut: back into the draft */
  request?: { text: string; attachments: string[] };
}

export const rewindApi = {
  preview: (sessionId: string, index: number) => invoke<RewindPreview>("rewind_preview", { sessionId, index }),
  /** `seen` = how many messages the dialog showed (a session that moved on is refused) */
  rewind: (sessionId: string, index: number, mode: RewindMode, seen: number) =>
    invoke<Rewound>("rewind_session", { sessionId, index, mode, seen }),
  /** a new empty session on the same account and folder whose first turn
   *  carries the plan of message `index` as its seed (merge_back.rs) */
  seedFromPlan: (sessionId: string, index: number) =>
    invoke<Session>("seed_session_from", { sessionId, kind: "plan", index }),
  /** the fork's own work since it was forked, as a note for its source session */
  mergeBackNote: (forkId: string) => invoke<MergeBack>("merge_back_note", { forkId }),
};

export interface MergeBack {
  /** the session the fork came from */
  parent: string;
  note: string;
}

/** A request the session can be rewound to. */
export interface RewindPoint {
  /** the request's message index */
  index: number;
  /** its first non-empty line */
  text: string;
  ts: number;
}

/** Every request of the session, oldest first. A message that joined a
 *  running turn (a steer) is none: it sits inside that turn, so going back to
 *  "before it" would cut the turn in two (rewind.rs refuses it too). */
export function rewindPoints(msgs: readonly ChatMsg[]): RewindPoint[] {
  const out: RewindPoint[] = [];
  msgs.forEach((m, index) => {
    if (!isRequestAt(msgs, index)) return;
    const text = m.text.split("\n").find((l) => l.trim())?.trim() ?? "";
    out.push({ index, text, ts: m.ts });
  });
  return out;
}

/** The point a `/rewind` with no row picked opens at: the latest request. */
export function latestPoint(msgs: readonly ChatMsg[]): number | null {
  const p = rewindPoints(msgs);
  return p.length ? p[p.length - 1].index : null;
}

/** The error code a rewind / merge-back refusal carries, if any. */
export function rewindErrorKey(e: unknown): "rewind.err.changed" | "rewind.err.request" | "rewind.err.busy" | "merge.err.nothing" | "merge.err.parent" | null {
  const s = String(e);
  if (s.includes("rewind:changed")) return "rewind.err.changed";
  if (s.includes("rewind:not-a-request")) return "rewind.err.request";
  if (s.includes("wait for the running turn")) return "rewind.err.busy";
  if (s.includes("merge:nothing")) return "merge.err.nothing";
  if (s.includes("merge:no-parent")) return "merge.err.parent";
  return null;
}

/** A plan as a Markdown checklist ("Save plan…"). */
export function planMarkdown(items: readonly PlanItem[], title: string): string {
  const lines = [`# ${title.replace(/\s+/g, " ").trim() || "Plan"}`, ""];
  for (const it of items) {
    const text = it.text.replace(/\s+/g, " ").trim();
    lines.push(`- [${it.status === "completed" ? "x" : " "}] ${text}${it.blocked ? " (blocked)" : ""}`);
  }
  return lines.join("\n") + "\n";
}

/** The file name "Save plan…" suggests: the session's title, letters of any
 *  script kept. */
export function planFileName(title: string): string {
  const stem = title
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .toLowerCase();
  return `${stem || "plan"}-plan.md`;
}
