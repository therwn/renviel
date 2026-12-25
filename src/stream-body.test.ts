import { describe, expect, it } from "vitest";
import { endsInOpenFence, firstChanged, LiveRetry, MAX_SKIP, STREAM_MS, throttleWait } from "./lib/stream-body";
import streamBodyLib from "./lib/stream-body.ts?raw";
import streamBodySrc from "./components/StreamBody.tsx?raw";

describe("streamed answer body", () => {
  it("draws the first words at once and the rest at most every STREAM_MS", () => {
    // nothing drawn yet: the answer's first words wait for no tick
    expect(throttleWait(null, STREAM_MS, 1000)).toBe(0);
    // just drawn: the next piece waits for the rest of the tick
    expect(throttleWait(1000, STREAM_MS, 1000)).toBe(STREAM_MS);
    expect(throttleWait(1000, STREAM_MS, 1030)).toBe(STREAM_MS - 30);
    // a quiet tick or more (a tool ran): the next words show at once
    expect(throttleWait(1000, STREAM_MS, 1000 + STREAM_MS)).toBe(0);
    expect(throttleWait(1000, STREAM_MS, 5000)).toBe(0);
    // the stream ended: the final text never waits
    expect(throttleWait(1000, STREAM_MS, 1010, false)).toBe(0);
  });

  it("mounts with the first words on screen", () => {
    // the live bubble appears with the answer's first text: the hook's
    // initial state is that text, drawn by the same commit's layout effect
    expect(streamBodyLib).toContain("const [shown, setShown] = useState(value);");
    expect(streamBodyLib).toContain("const last = useRef<number | null>(null);");
    expect(streamBodySrc).toContain("const shown = useThrottled(text, STREAM_MS, true);");
    expect(streamBodySrc).toMatch(/useLayoutEffect\(\(\) => \{[\s\S]*\}, \[shown\]\);/);
  });

  it("tries markdown again after 1, 2, 4… frames once a render reached its deadline", () => {
    // (StreamBody keeps the markdown shown meanwhile, the rest plain: a miss
    // used to turn the whole answer plain, for good on a slow machine)
    const r = new LiveRetry();
    const frames = (n: number) => Array.from({ length: n }, () => r.tryNow());
    expect(frames(3)).toEqual([true, true, true]);
    r.missed();
    expect(frames(2)).toEqual([false, true]);
    r.missed();
    expect(frames(3)).toEqual([false, false, true]);
    r.missed();
    expect(frames(5)).toEqual([false, false, false, false, true]);
    for (let i = 0; i < 10; i++) r.missed();
    expect(frames(MAX_SKIP + 1).filter(Boolean)).toEqual([true]);
    // one in time and it is back to every frame
    r.rendered();
    expect(frames(3)).toEqual([true, true, true]);
    r.missed();
    expect(frames(2)).toEqual([false, true]);
  });

  it("keeps the parts that didn't change", () => {
    expect(firstChanged([], ["<p>a</p>"])).toBe(0);
    expect(firstChanged(["<p>a</p>", "<p>b</p>"], ["<p>a</p>", "<p>bc</p>"])).toBe(1);
    expect(firstChanged(["<p>a</p>"], ["<p>a</p>", "<p>b</p>"])).toBe(1);
    expect(firstChanged(["<p>a</p>", "x"], ["<p>a</p>", "x"])).toBe(2);
  });
  it("knows when the text ends inside a code fence", () => {
    expect(endsInOpenFence("hi")).toBe(false);
    expect(endsInOpenFence("```ts\nconst a = 1")).toBe(true);
    expect(endsInOpenFence("```ts\nconst a = 1\n```\nok")).toBe(false);
    // a ~~~ line doesn't close a ``` fence
    expect(endsInOpenFence("```\na\n~~~\n")).toBe(true);
    expect(endsInOpenFence("~~~\na\n~~~")).toBe(false);
    // indented 4+ spaces is code, not a fence
    expect(endsInOpenFence("    ```")).toBe(false);
  });
});

import { grownHeight } from "./lib/auto-grow";

describe("composer auto-grow fallback", () => {
  it("grows with the content between min and max", () => {
    expect(grownHeight(20, 56, 300)).toBe(56);
    expect(grownHeight(120, 56, 300)).toBe(120);
    expect(grownHeight(900, 56, 300)).toBe(300);
    expect(grownHeight(900, 56, 0)).toBe(900);
  });
});

import { keepAngleText } from "./lib/angle-text";

describe("tag-looking text survives markdown", () => {
  it("escapes a < glued to a word, outside code", () => {
    expect(keepAngleText("Use List<String> here")).toBe("Use List&lt;String> here");
    expect(keepAngleText("Vec<u8>::new() and `Vec<u8>`")).toBe("Vec&lt;u8>::new() and `Vec<u8>`");
    expect(keepAngleText("```rs\nlet v: Vec<u8>;\n```\nok")).toBe("```rs\nlet v: Vec<u8>;\n```\nok");
    expect(keepAngleText("    indented Vec<u8>")).toBe("    indented Vec<u8>");
    expect(keepAngleText("Çalışan<T> tip")).toBe("Çalışan&lt;T> tip");
  });
  it("leaves real tags and comparisons in agent text", () => {
    expect(keepAngleText("press <kbd>Ctrl</kbd>")).toBe("press <kbd>Ctrl</kbd>");
    expect(keepAngleText("a < b and x <= y")).toBe("a < b and x <= y");
  });
  it("escapes every < in the person's own message, still not in code", () => {
    expect(keepAngleText("why is <div> gone? `<p>`", true)).toBe("why is &lt;div> gone? `<p>`");
    expect(keepAngleText("no angle here", true)).toBe("no angle here");
    // an unclosed backtick isn't a span
    expect(keepAngleText("a ` b <x>", true)).toBe("a ` b &lt;x>");
  });
});
