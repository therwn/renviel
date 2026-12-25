import { describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import { EARLIER_EDGE, EARLIER_READER_MS, MSG_PAGE, earlierDue } from "./lib/chat-earlier";

/** The slice of `src` from `start` to the first `end` after it. */
function slice(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i).toBeGreaterThan(-1);
  const j = src.indexOf(end, i + start.length);
  expect(j).toBeGreaterThan(i);
  return src.slice(i, j);
}

const at = { hidden: 200, pending: false, readerUpAt: 10_000, now: 10_200, scrollTop: 300, clientHeight: 500 };

describe("older messages in a long transcript", () => {
  it("load when the reader moved up near the top", () => {
    expect(MSG_PAGE).toBe(80);
    expect(earlierDue(at)).toBe(true);
    // within a screen when the screen is taller than the edge
    expect(earlierDue({ ...at, scrollTop: 900, clientHeight: 1000 })).toBe(true);
    expect(earlierDue({ ...at, scrollTop: EARLIER_EDGE, clientHeight: 500 })).toBe(false);
  });

  it("never load for a scroll by code, a stale move, a pending page or nothing hidden", () => {
    expect(earlierDue({ ...at, readerUpAt: 0, now: 500 })).toBe(false);
    expect(earlierDue({ ...at, now: at.readerUpAt + EARLIER_READER_MS })).toBe(false);
    expect(earlierDue({ ...at, pending: true })).toBe(false);
    expect(earlierDue({ ...at, hidden: 0 })).toBe(false);
  });

  it("wait for a move up and a still scroll, and code scrolls cancel them", () => {
    const onScroll = slice(chatSrc, "const onScroll = () => {", "\n  };\n");
    expect(onScroll.indexOf("const up =")).toBeLessThan(onScroll.indexOf("if (up && due(vp)) {"));
    expect(onScroll).toContain("}, EARLIER_IDLE);");
    expect(onScroll).toContain("if (v && due(v)) showEarlier();");
    // only the reader's own moves up count
    expect(chatSrc.match(/readerUp\(\);/g)?.length).toBe(3);
    // search, the rail and pins (showMessage), and the jump to the end scroll by code
    for (const [start, end] of [
      ["const showMessage = (i: number) => {", "scrollIntoView"],
      ["const scrollToBottom = useCallback(", "vp.scrollTo("],
    ]) {
      expect(slice(chatSrc, start, end)).toContain("codeScrolls();");
    }
  });

  it("keep their place by one anchoring, for the button too", () => {
    const show = slice(chatSrc, "const showEarlier = () => {", "\n  };\n");
    expect(show).toContain("anchorRef.current = getVp()?.scrollHeight ?? null;");
    expect(show).toContain("setShown((s) => s + MSG_PAGE);");
    expect(chatSrc).toContain("onClick={showEarlier}");
    expect(chatSrc).toContain("overflow-y-auto [overflow-anchor:none]");
  });
});
