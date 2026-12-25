import { describe, expect, it } from "vitest";
import type { StreamEvent } from "./api";
import { liveStore, NO_LIVE, secondLive } from "./lib/live-store";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import tasksSrc from "./components/TasksPanel.tsx?raw";
import extrasSrc from "./components/ChatExtras.tsx?raw";

// a streamed piece draws the chat, not the whole app
describe("the live stream", () => {
  it("is kept outside React state, tagged with its session", () => {
    const seen: number[] = [];
    const off = liveStore.subscribe(() => seen.push(1));
    const events = [{ type: "text", text: "hi" }] as StreamEvent[];
    liveStore.set({ sid: "a", events });
    expect(liveStore.get()).toEqual({ sid: "a", events });
    liveStore.set(null);
    off();
    liveStore.set({ sid: "b", events: NO_LIVE });
    expect(seen.length).toBe(2);
  });

  it("is not App state; the chat and the Tasks panel read it", () => {
    expect(appSrc).not.toMatch(/useState<\{ sid: string; events: StreamEvent\[\] \}/);
    expect(appSrc).toContain("liveStore.set({ sid, events: liveRef.current[sid] ?? [] })");
    expect(appSrc).not.toContain("live={activeLive}");
    expect(chatSrc).toContain("const live = useLiveEvents(session?.id, props.live);");
    expect(tasksSrc).toContain("const live = useLiveEvents(session?.id, liveGiven);");
  });
});

// a second opinion's piece draws its card, not the app, and is rendered
// like the running answer (StreamBody), not re-parsed whole per piece
describe("a second opinion's stream", () => {
  it("is kept outside React state, per session; deltas grow the text", () => {
    const seen: number[] = [];
    const off = secondLive.subscribe(() => seen.push(1));
    expect(secondLive.get("a")).toBe(NO_LIVE);
    secondLive.add("a", { type: "text_delta", text: "Looks " } as StreamEvent);
    const first = secondLive.get("a");
    secondLive.add("a", { type: "text_delta", text: "fine." } as StreamEvent);
    expect(secondLive.get("a")).not.toBe(first);
    expect(secondLive.get("a")).toEqual([{ type: "text", text: "Looks fine.", delta: true }]);
    expect(secondLive.get("b")).toBe(NO_LIVE);
    secondLive.clear("a");
    expect(secondLive.get("a")).toBe(NO_LIVE);
    // clearing what isn't there tells no one
    secondLive.clear("a");
    off();
    secondLive.add("a", { type: "text", text: "x" } as StreamEvent);
    secondLive.clear("a");
    expect(seen.length).toBe(3);
  });

  it("is not App state; its card reads it and draws it with StreamBody", () => {
    expect(appSrc).toContain("useState<Record<string, { provider: Provider; label: string }>>({})");
    expect(appSrc).toContain("secondLive.add(base, event);");
    expect(appSrc).not.toMatch(/setSeconds\([^)]*appendLive/);
    expect(chatSrc).toContain("sessionId={session.id}");
    expect(chatSrc).toContain("onStop={stopSecond}");
    const card = extrasSrc.slice(extrasSrc.indexOf("export const SecondOpinionLive"), extrasSrc.indexOf("/* ------------------------------------------------------------ queue"));
    expect(card).toContain("memo(function SecondOpinionLive");
    expect(card).toContain("const events = useSecondEvents(sessionId);");
    expect(card).toContain("<StreamBody text={text}");
    expect(card).not.toContain("renderMarkdown(");
  });
});
