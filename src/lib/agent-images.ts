import type { ChatMsg, StreamEvent, ToolImage } from "../api";
import { makesPictures } from "./image-gen";
import { turnStart } from "./requests";

/** `made` = made for the person, not a screenshot or a file it read */
export interface ShownImage extends ToolImage {
  made?: boolean;
}

/** At most this many pictures under an answer. */
export const MAX_TURN_IMAGES = 12;

/** One of Renviel's own copies (agent_images.rs): only those are shown —
 *  the asset protocol reads `~/.renviel/attachments/**` and nothing else. */
export function isAgentImage(path: string): boolean {
  return /[\\/]\.renviel[\\/]attachments[\\/]agent-images[\\/][^\\/]+[\\/][0-9a-f]{64}\.(png|jpg|gif|webp)$/i.test(path);
}

function collect(rows: Iterable<{ name: string; text: string; images?: ToolImage[] }>): ShownImage[] {
  const out: ShownImage[] = [];
  const seen = new Set<string>();
  for (const { name, text, images } of rows) {
    const made = makesPictures(name, text);
    for (const img of images ?? []) {
      if (out.length >= MAX_TURN_IMAGES) return out;
      if (!isAgentImage(img.path) || seen.has(img.path)) continue;
      seen.add(img.path);
      out.push(made ? { ...img, made } : img);
    }
  }
  return out;
}

/** The pictures a turn's tool calls gave back: its rows before `idx` back to
 *  the request, in order, each copy once. */
export function turnImages(msgs: ChatMsg[], idx: number): ShownImage[] {
  const start = turnStart(msgs, idx);
  const rows: { name: string; text: string; images?: ToolImage[] }[] = [];
  for (let i = start; i <= idx && i < msgs.length; i++) {
    if (msgs[i].role === "tool") rows.push({ name: msgs[i].kind, text: msgs[i].text, images: msgs[i].tool?.images });
  }
  return collect(rows);
}

/** The running turn's pictures so far (its live tool entries). */
export function liveImages(list: StreamEvent[]): ShownImage[] {
  return collect(list.flatMap((e) => (e.type === "tool" ? [{ name: e.name, text: e.detail, images: e.images }] : [])));
}

/** A picture's size on screen: its own size, made smaller (never larger) to
 *  fit `room`. */
export function fitSize(w: number, h: number, room: { w: number; h: number }): { w: number; h: number } {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 };
  const k = Math.min(1, room.w / w, room.h / h);
  return { w: Math.max(1, Math.floor(w * k)), h: Math.max(1, Math.floor(h * k)) };
}
