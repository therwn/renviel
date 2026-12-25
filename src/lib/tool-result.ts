import { dec, unit } from "./locale-number";
import type { ChatMsg, StreamEvent, ToolImage, ToolMeta, ToolStatus } from "../api";

/** What a tool row knows of its call: the persisted `ChatMsg.tool`, or the
 *  live entry's id / output / status. */
export interface ToolView {
  status: ToolStatus | null;
  output: string | null;
  exit_code: number | null;
  duration_ms: number | null;
  /** pictures it gave back (Renviel's copies) */
  images: ToolImage[];
}

/** A row's outcome. `ok` unset = no result yet: "running" while the turn
 *  runs (`live`), else no badge (the turn ended first, or the CLI never said)
 *  rather than a made-up one. */
export function toolViewOf(meta: ToolMeta | null | undefined, live = false): ToolView | null {
  if (!meta) return null;
  return {
    status: meta.ok == null ? (live ? "running" : null) : meta.ok ? "ok" : "failed",
    output: meta.output ?? null,
    exit_code: meta.exit_code ?? null,
    duration_ms: meta.duration_ms ?? null,
    images: meta.images ?? [],
  };
}

/** The live entry as a row like the finished turn keeps (with its `tool` meta). */
export function liveToolRow(e: Extract<StreamEvent, { type: "tool" }>): ChatMsg {
  const m: ChatMsg = { role: "tool", kind: e.name, text: e.detail, ts: 0 };
  if (e.id !== undefined) {
    m.tool = {
      id: e.id,
      ok: e.status === "ok" ? true : e.status === "failed" ? false : null,
      exit_code: e.exit_code ?? null,
      duration_ms: e.duration_ms ?? null,
      output: e.output ?? null,
      images: e.images,
    };
  }
  return m;
}

/** "1.2s", "340ms", "2m 05s" */
export function fmtToolDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${dec((ms / 1000).toFixed(ms < 10_000 ? 1 : 0))}${unit("s")}`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}${unit("m")} ${String(s).padStart(2, "0")}${unit("s")}`;
}
