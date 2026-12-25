import { afterEach, describe, expect, it } from "vitest";
import type { ContextBreakdown } from "./api";
import { breakdownSize, breakdownView, partShare, shortTokens } from "./lib/context-breakdown";
import { setCurrentLanguage, tt } from "./i18n";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import paneSrc from "./components/SplitPane.tsx?raw";
import windowSrc from "./components/SessionWindow.tsx?raw";
import ringSrc from "./components/ContextRing.tsx?raw";
import partsSrc from "./components/ContextBreakdown.tsx?raw";

const b = (over: Partial<ContextBreakdown> = {}): ContextBreakdown => ({
  model: "claude-opus-5-5",
  window: 200_000,
  parts: [
    {
      id: "messages",
      name: "Messages",
      tokens: 50_000,
      items: [
        { name: "tool_results", tokens: 30_000 },
        { name: "answers", tokens: 10_000 },
      ],
    },
    { id: "system_tools", name: "System tools", tokens: 20_000 },
    { id: "skills", name: "Skills", tokens: 10_000, items: [{ name: "dataviz", tokens: 500 }], more: 40, more_tokens: 9_500 },
  ],
  buffer: 0,
  deferred: 0,
  ...over,
});
const view = (x: ContextBreakdown | null, used = 80_000, window = 200_000) => breakdownView(x, { used, window }, tt);
const total = (v: NonNullable<ReturnType<typeof view>>) => v.used.reduce((n, r) => n + r.tokens, 0) + v.buffer + v.free;

afterEach(() => setCurrentLanguage("system"));

describe("what fills the context", () => {
  it("lists the parts by size, and with the free space they make the window", () => {
    setCurrentLanguage("en");
    const v = view(b())!;
    expect(v.used.map((r) => [r.name, r.tokens])).toEqual([["Messages", 50_000], ["System tools", 20_000], ["Skills", 10_000]]);
    expect(v.free).toBe(120_000);
    expect(total(v)).toBe(200_000);
    expect(v.used[2]).toMatchObject({ more: { n: 40, tokens: 9_500 }, manage: "skills" });
    expect(v.used[1]).toMatchObject({ items: [], more: null, manage: null });
  });

  it("follows the ring's number: what it has more is messages, less shrinks every part", () => {
    setCurrentLanguage("en");
    const more = view(b(), 90_000)!;
    expect(more.used.map((r) => r.tokens)).toEqual([60_000, 20_000, 10_000]);
    // the messages' own list says so too
    expect(more.used[0].items.map((i) => [i.name, i.tokens])).toEqual([["Tool results", 30_000], ["Answers", 10_000], ["Other", 20_000]]);
    const less = view(b(), 60_000)!;
    expect(less.used.map((r) => Math.round(r.tokens))).toEqual([37_500, 15_000, 7_500]);
    expect(less.used[2].more!.tokens).toBeCloseTo(7_125);
    for (const v of [more, less]) expect(total(v)).toBeCloseTo(200_000);
    // no messages among the parts: the rest still has a row
    const bare = view(b({ parts: [{ id: "system_tools", name: "System tools", tokens: 20_000 }] }), 25_000)!;
    expect(bare.used.map((r) => [r.id, r.tokens])).toEqual([["system_tools", 20_000], ["messages", 5_000]]);
  });

  it("never lets a part's list add up to more than the part", () => {
    const v = view(b({ parts: [{ id: "messages", name: "Messages", tokens: 80_000, items: [{ name: "tool_results", tokens: 120_000 }, { name: "answers", tokens: 40_000 }] }] }))!;
    expect(v.used[0].items.map((i) => i.tokens)).toEqual([60_000, 20_000]);
  });

  it("shows nothing without a reading, or when the conversation has shrunk since", () => {
    expect(view(null)).toBeNull();
    expect(view(b({ parts: [] }))).toBeNull();
    expect(breakdownView(b(), null, tt)).toBeNull();
    expect(view(b(), 0)).toBeNull();
    expect(view(b(), 30_000)).toBeNull();
    // …or the ring's number is from before a compaction
    expect(view(b(), 180_000)).toBeNull();
    // a context past its window has no free space, not a negative one
    expect(view(b(), 110_000, 100_000)!.free).toBe(0);
  });

  it("holds back what the CLI never fills while it compacts by itself", () => {
    const v = view(b({ buffer: 33_000 }))!;
    expect([v.buffer, v.free]).toEqual([33_000, 87_000]);
    expect(view(b({ buffer: 33_000 }), 90_000, 100_000 + 100_000)!.buffer).toBe(33_000);
    // its own window ends before the model's: 367K of 1M is where it compacts
    const wide = view(b({ buffer: 33_000, window: 400_000 }), 80_000, 1_000_000)!;
    expect([wide.buffer, wide.free]).toEqual([633_000, 287_000]);
    expect(total(wide)).toBe(1_000_000);
    // a model with less than the CLI counted on: nothing is made up
    expect(view(b({ buffer: 33_000, window: 1_000_000 }))!.buffer).toBe(0);
  });

  it("names what it knows in the app's language and the rest as the CLI does", () => {
    const x = b({ parts: [{ id: "memory_files", name: "Memory files", tokens: 60_000 }, { id: "wizardry", name: "Wizardry", tokens: 20_000 }] });
    setCurrentLanguage("tr");
    expect(view(x)!.used.map((r) => [r.name, r.tone])).toEqual([["Bellek dosyaları", "quiet"], ["Wizardry", "quiet"]]);
  });

  it("tells files of one name apart by their folder", () => {
    const x = b({
      parts: [
        {
          id: "memory_files",
          name: "Memory files",
          tokens: 80_000,
          items: [
            { name: "CLAUDE.md", tokens: 3, title: "/work/app/CLAUDE.md" },
            { name: "CLAUDE.md", tokens: 2, title: "~\\.claude\\CLAUDE.md" },
            { name: "MEMORY.md", tokens: 1, title: "~/.claude/MEMORY.md" },
          ],
        },
      ],
    });
    expect(view(x)!.used[0].items.map((i) => i.name)).toEqual(["app/CLAUDE.md", ".claude/CLAUDE.md", "MEMORY.md"]);
    x.parts[0].items![0].title = "/w/app/.claude/CLAUDE.md";
    expect(view(x)!.used[0].items.map((i) => i.name)).toEqual(["app/.claude/CLAUDE.md", "~/.claude/CLAUDE.md", "MEMORY.md"]);
  });

  it("writes sizes and shares short", () => {
    setCurrentLanguage("en");
    expect([0, 480, 9_400, 25_000, 259_300, 400_000, 999_999, 1_000_000].map((n) => shortTokens(n))).toEqual(["0", "480", "9.4K", "25K", "259.3K", "400K", "1M", "1M"]);
    expect([shortTokens(259_300, 0), shortTokens(1_048_576, 2)]).toEqual(["259K", "1.05M"]);
    expect([partShare(186_400, 400_000), partShare(10, 400_000), partShare(0, 400_000), partShare(5, 0)]).toEqual(["46.6", "<0.1", "0.0", "0.0"]);
    setCurrentLanguage("tr");
    expect([shortTokens(9_400), partShare(186_400, 400_000)]).toEqual(["9,4K", "46,6"]);
  });

  it("has a size of its own for a session the ring has none of", () => {
    expect(breakdownSize(b())).toEqual({ used: 80_000, window: 200_000 });
    expect(breakdownSize(b({ parts: [] }))).toBeNull();
    expect(breakdownSize(null)).toBeNull();
  });
});

describe("the panel's wiring", () => {
  it("asks when the panel opens, once per turn, and keeps nothing in the session", () => {
    expect(chatSrc).toMatch(/<ContextRing\s+ctx=\{ctx\}\s+sessionId=\{session\.id\}\s+turn=\{turnStamp\}/);
    expect(ringSrc).toContain("useBreakdown(open && asks, sessionId, turn)");
    expect(ringSrc).toContain("if (!ask || fresh) return;");
  });

  it("only Claude has parts; the others keep the plain bar", () => {
    expect(ringSrc).toContain('const asks = provider === "claude" && canCompact && !measured?.stale;');
    expect(ringSrc).toContain("const parts = asks ? breakdownView(breakdown, s.ctx, t) : null;");
  });

  it("a row that opens stays under the pointer", () => {
    expect(partsSrc).toMatch(/onToggle\?\.\(\);\s*setOpen\(/);
    expect(ringSrc).toContain("maxHeight: `min(var(--radix-popover-content-available-height), ${held}px)`");
  });

  it("the ways into Customize close the panel, and a session window has none", () => {
    expect(ringSrc).toMatch(/onOpenCustomize &&\s*\(\(tab\) => \{\s*setOpen\(false\);\s*onOpenCustomize\(tab\);/);
    expect(appSrc.match(/onOpenCustomize=\{openCustomizeOn\}/g)).toHaveLength(2);
    expect(appSrc).toMatch(/const openCustomizeOn = [^\n]*\n\s*closePages\(\);\n\s*setCustomize\(\{ tab, view: "yours" \}\);/);
    expect(paneSrc).toContain("onOpenCustomize={onOpenCustomize}");
    expect(windowSrc).not.toContain("onOpenCustomize");
  });

  it("scrolls inside a small window, opens from the keyboard and glows nowhere", () => {
    expect(ringSrc).toContain("max-h-(--radix-popover-content-available-height) overflow-y-auto");
    expect(partsSrc).toContain("aria-expanded={on}");
    expect(partsSrc.match(/<button/g)!.length).toBe(partsSrc.match(/focus-visible:ring-2/g)!.length);
    expect(partsSrc).toContain("hover:bg-accent");
    expect(partsSrc).not.toMatch(/shadow|blur|hover:(?!bg-accent)/);
  });
});
