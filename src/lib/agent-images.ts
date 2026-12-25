import type { ChatMsg, StreamEvent, ToolImage } from "../api";
import { turnStart } from "./requests";

/** At most this many pictures under an answer. */
export const MAX_TURN_IMAGES = 12;

/** One of Renviel's own copies (agent_images.rs): only those are shown —
 *  the asset protocol reads `~/.renviel/attachments/**` and nothing else. */
export function isAgentImage(path: string): boolean {
  return /[\\/]\.renviel[\\/]attachments[\\/]agent-images[\\/][^\\/]+[\\/][0-9a-f]{64}\.(png|jpg|gif|webp)$/i.test(path);
}

function collect(lists: Iterable<ToolImage[] | undefined>): ToolImage[] {
  const out: ToolImage[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const img of list ?? []) {
      if (out.length >= MAX_TURN_IMAGES) return out;
      if (!isAgentImage(img.path) || seen.has(img.path)) continue;
      seen.add(img.path);
      out.push(img);
    }
  }
  return out;
}

/** The pictures a turn's tool calls gave back: its rows before `idx` back to
 *  the request, in order, each copy once. */
export function turnImages(msgs: ChatMsg[], idx: number): ToolImage[] {
  const start = turnStart(msgs, idx);
  const rows: (ToolImage[] | undefined)[] = [];
  for (let i = start; i <= idx && i < msgs.length; i++) {
    if (msgs[i].role === "tool") rows.push(msgs[i].tool?.images);
  }
  return collect(rows);
}

/** The running turn's pictures so far (its live tool entries). */
export function liveImages(list: StreamEvent[]): ToolImage[] {
  return collect(list.map((e) => (e.type === "tool" ? e.images : undefined)));
}

/** A picture's size on screen: its own size, made smaller (never larger) to
 *  fit `room`. */
export function fitSize(w: number, h: number, room: { w: number; h: number }): { w: number; h: number } {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 };
  const k = Math.min(1, room.w / w, room.h / h);
  return { w: Math.max(1, Math.floor(w * k)), h: Math.max(1, Math.floor(h * k)) };
}
