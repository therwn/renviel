// 2026-12-08: a tab switch was abrupt — another session's
// view fades in; the first one, and any with less motion, just appears.
import { describe, expect, it, vi } from "vitest";

// a one-component stand-in for React: refs kept across renders, the layout
// effect run on every render (the hook itself decides whether to fade)
const refs: { current: unknown }[] = [];
let slot = 0;
vi.mock("react", () => ({
  useRef: (v: unknown) => (refs[slot++] ??= { current: v }),
  useLayoutEffect: (fn: () => void) => fn(),
}));
let reduce = false;
vi.mock("@/lib/appearance", () => ({ reducedMotion: () => reduce }));

describe("useSwitchFade", () => {
  it("fades only when the session changes, never with less motion", async () => {
    const { SWITCH_FADE_MS, useSwitchFade } = await import("./lib/use-switch-fade");
    const animate = vi.fn();
    const el = { current: { animate } as unknown as HTMLElement };
    const render = (id: string) => {
      slot = 0;
      useSwitchFade(el, id);
    };
    render("a");
    render("a");
    expect(animate).not.toHaveBeenCalled();
    render("b");
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0][0]).toEqual([{ opacity: 0.35 }, { opacity: 1 }]);
    expect(animate.mock.calls[0][1]).toMatchObject({ duration: SWITCH_FADE_MS });
    reduce = true;
    render("c");
    expect(animate).toHaveBeenCalledTimes(1);
  });
});
