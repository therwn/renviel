import { describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import { readerMovedUp, recentre } from "./lib/chat-follow";

const at = { top: 2875, lastTop: 3176, height: 3494, lastHeight: 3494, held: false };

describe("following a transcript's end", () => {
  it("lets go when the position goes up and nothing else changed", () => {
    expect(readerMovedUp(at)).toBe(true);
    expect(readerMovedUp({ ...at, top: at.lastTop })).toBe(false);
    expect(readerMovedUp({ ...at, top: at.lastTop + 40 })).toBe(false);
  });

  it("not when the transcript got shorter and grew again before the scroll event", () => {
    // an approval card went: 3494 → 3193 (the browser pulled the position up) → 3321
    expect(readerMovedUp({ ...at, height: 3321 })).toBe(false);
    // the reader has the scrollbar while an answer streams in
    expect(readerMovedUp({ ...at, height: 3520, held: true })).toBe(true);
  });

  it("is told the height last seen and whether the pointer is down", () => {
    const i = chatSrc.indexOf("const onScroll = () => {");
    const onScroll = chatSrc.slice(i, chatSrc.indexOf("\n  };\n", i));
    expect(onScroll).toContain("lastHeight: lastHeightRef.current,");
    expect(onScroll).toContain("held: heldRef.current,");
    // each resize is looked at too, and a press ends wherever it is let go
    expect(chatSrc.match(/lastHeightRef\.current = vp\.scrollHeight;/g)).toHaveLength(2);
    expect(chatSrc).toContain('window.addEventListener("pointerup", up, true);');
  });
});

describe("a message brought into view", () => {
  it("goes back to the centre when content around it changes height", () => {
    expect(recentre(0.5, 500)).toBe("none");
    expect(recentre(900, 500)).toBe("smooth");
    expect(recentre(-300, 500)).toBe("auto");
  });

  it("stays there for a search match, a pin and the rail until the reader moves", () => {
    expect(chatSrc).toContain("    showMessage(matchIdx);\n");
    expect(chatSrc).toContain("    showMessage(i);\n");
    const show = chatSrc.indexOf("const showMessage = (i: number) => {");
    expect(chatSrc.slice(show, chatSrc.indexOf("\n  };\n", show))).toContain("inViewRef.current = i;");
    // a press, the wheel, a key, the jump to the end, the closed find bar, a
    // quote's place in its answer (which it centres itself)
    expect(chatSrc.match(/inViewRef\.current = null;/g)).toHaveLength(6);
    // WebKit drops a smooth scroll when the height changes under it: once the
    // transcript is still the message is put at the centre at once
    expect(chatSrc.match(/\bsettle\(\);/g)).toHaveLength(3);
    expect(chatSrc).toContain("if (settleTimer.current) settle();");
    expect(chatSrc).toMatch(/if \(inViewRef\.current == null\) return;[\s\S]{0,200}behavior: "auto"/);
  });
});
