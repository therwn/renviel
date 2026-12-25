import { describe, expect, it } from "vitest";
import type { ChatMsg, StreamEvent } from "./api";
import { isAgentImage, liveImages, MAX_TURN_IMAGES, turnImages } from "./lib/agent-images";
import { mergeLive } from "./lib/live";
import { liveToolRow, toolViewOf } from "./lib/tool-result";

const run = (evs: StreamEvent[]) => evs.reduce<StreamEvent[]>((l, e) => mergeLive(l, e), []);
const H = "a".repeat(64);
const copy = (n: number, ext = "png") => `/Users/me/.renviel/attachments/agent-images/s1/${String(n).padStart(64, "0")}.${ext}`;

describe("agent images", () => {
  it("shows only Renviel's own copies", () => {
    expect(isAgentImage(`/Users/me/.renviel/attachments/agent-images/s1/${H}.png`)).toBe(true);
    expect(isAgentImage(`C:\\Users\\me\\.renviel\\attachments\\agent-images\\s1\\${H}.webp`)).toBe(true);
    expect(isAgentImage(`/Users/me/.renviel/attachments/agent-images/s1/${H}.svg`)).toBe(false);
    expect(isAgentImage(`/Users/me/project/${H}.png`)).toBe(false);
    expect(isAgentImage(`/Users/me/.renviel/attachments/agent-images/../x/${H}.png`)).toBe(false);
    expect(isAgentImage(`/Users/me/.renviel/attachments/agent-images/s1/shot.png`)).toBe(false);
  });

  it("folds an image into its call's live row, once", () => {
    const img = { type: "image", id: "x", tool_id: "t1", path: copy(1), mime: "image/png", alt: "" } as const;
    const l = run([
      { type: "tool_start", id: "t1", name: "Read", detail: "red.png" },
      img,
      img,
      { type: "tool_end", id: "t1", ok: true },
    ]);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ type: "tool", status: "ok", images: [{ path: copy(1) }] });
    const row = liveToolRow(l[0] as Extract<StreamEvent, { type: "tool" }>);
    expect(toolViewOf(row.tool, true)?.images).toHaveLength(1);
    expect(liveImages(l).map((i) => i.path)).toEqual([copy(1)]);
    // a picture of a call this window never saw gets a row of its own
    const lone = run([{ type: "image", id: "y", tool_id: null, path: copy(2), mime: "image/png", alt: "shot" }]);
    expect(lone[0]).toMatchObject({ type: "tool", name: "image", detail: "shot", images: [{ path: copy(2) }] });
  });

  it("gathers a turn's pictures from its rows, back to the request", () => {
    const tool = (paths: string[]): ChatMsg => ({
      role: "tool",
      kind: "Read",
      text: "x",
      ts: 0,
      tool: { id: paths[0] ?? "none", images: paths.map((path) => ({ path, mime: "image/png" })) },
    });
    const msgs: ChatMsg[] = [
      { role: "user", kind: "text", text: "earlier", ts: 0 },
      tool([copy(9)]),
      { role: "agent", kind: "text", text: "a", ts: 0 },
      { role: "user", kind: "text", text: "now", ts: 0 },
      tool([copy(1), copy(2)]),
      tool([copy(2), "/elsewhere/x.png"]),
      { role: "agent", kind: "text", text: "b", ts: 0 },
    ];
    expect(turnImages(msgs, 6).map((i) => i.path)).toEqual([copy(1), copy(2)]);
    const many = [{ role: "user", kind: "text", text: "q", ts: 0 } as ChatMsg, tool(Array.from({ length: 20 }, (_, i) => copy(i)))];
    expect(turnImages(many, 1)).toHaveLength(MAX_TURN_IMAGES);
  });
});
