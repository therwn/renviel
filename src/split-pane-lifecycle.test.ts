// The real SplitPane (components/SplitPane.tsx) rendered with its host, its
// Chat and the api faked: what its buttons hand App (this pane's session),
// the backend's `set_split_pane` flag over three panes mounting and
// unmounting, and a deleted session closing its pane. The repo has no DOM for
// tests, so the pane's effects are taken as it declares them and run here in
// React's order (mount, then cleanup on unmount).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  effects: [] as { fn: () => void | (() => void) }[],
  chatProps: [] as Record<string, unknown>[],
  flag: [] as boolean[],
  phase: "ready" as string,
}));

vi.mock("react", async (orig) => {
  const real = await orig<typeof import("react")>();
  // SplitPane's useEffect calls: kept to run by hand (SSR runs none)
  return { ...real, default: real, useEffect: (fn: () => void | (() => void)) => void h.effects.push({ fn }) };
});
vi.mock("./api", () => ({
  api: { setSplitPane: (on: boolean) => (h.flag.push(on), Promise.resolve()) },
}));
vi.mock("./lib/use-session-window", () => ({
  useSessionWindow: (sid: string) => ({
    host: {},
    state: {
      session: { id: sid, profile_id: "p", messages: [], handoffs: [] },
      profiles: [],
      profilesLoaded: true,
      turn: { live: null, running: false },
      phase: h.phase,
      forkSourceTitle: null,
    },
  }),
}));
// the loading / gone screen's header needs the sidebar's context
vi.mock("./components/TopBar", async (orig) => ({ ...(await orig<typeof import("./components/TopBar")>()), TopBar: () => null }));
vi.mock("./components/Chat", () => ({
  default: (props: Record<string, unknown>) => (h.chatProps.push(props), null),
}));

const { SplitPane } = await import("./components/SplitPane");

type Windowing = { kind: string; showMain: () => void; split: { close: () => void; many: boolean; popOut?: () => void } };

function mount(id: string, calls: string[], many = true) {
  const from = h.effects.length;
  renderToStaticMarkup(
    createElement(SplitPane, {
      sessionId: id,
      settings: null,
      many,
      onClose: (x: string) => void calls.push(`close ${x}`),
      onOpenHere: (x: string) => void calls.push(`here ${x}`),
      onPopOut: (x: string) => void calls.push(`popOut ${x}`),
      onOpenLink: () => {},
      onOpenSession: () => {},
    }),
  );
  // SplitPane's own effects, in order: the backend flag, then "gone closes it"
  const [flag, gone] = h.effects.slice(from);
  const cleanup = flag.fn();
  gone.fn();
  return { unmount: () => cleanup?.(), windowing: h.chatProps.at(-1)?.windowing as Windowing };
}

describe("a pane (components/SplitPane.tsx)", () => {
  beforeEach(() => {
    h.effects.length = 0;
    h.chatProps.length = 0;
    h.flag.length = 0;
    h.phase = "ready";
  });

  it("hands App its own session from close, Show on the left and its own window", () => {
    const calls: string[] = [];
    const { windowing, unmount } = mount("b", calls);
    expect(windowing.kind).toBe("satellite");
    expect(windowing.split.many).toBe(true);
    windowing.split.close();
    windowing.showMain();
    windowing.split.popOut?.();
    expect(calls).toEqual(["close b", "here b", "popOut b"]);
    unmount();
  });

  it("keeps the backend's flag on while any of three panes is mounted", () => {
    const calls: string[] = [];
    const b = mount("b", calls);
    const c = mount("c", calls);
    const d = mount("d", calls);
    expect(h.flag).toEqual([true]);
    // the middle one closes: the others still hear their saves
    c.unmount();
    b.unmount();
    expect(h.flag).toEqual([true]);
    d.unmount();
    expect(h.flag).toEqual([true, false]);
    // a pane again later: on again
    const e = mount("e", calls, false);
    expect(h.flag).toEqual([true, false, true]);
    e.unmount();
    expect(h.flag).toEqual([true, false, true, false]);
    expect(calls).toEqual([]);
  });

  it("closes its own pane when its session is gone", () => {
    h.phase = "gone";
    const calls: string[] = [];
    const { unmount } = mount("c", calls);
    expect(calls).toEqual(["close c"]);
    // no chat is drawn for a gone session
    expect(h.chatProps).toHaveLength(0);
    unmount();
  });
});
