import { describe, expect, it } from "vitest";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";
import { dict } from "./i18n";

// owner, 2026-11-27 (after v0.0.32): the picker without effort texts, usage
// lines or an "up to" window, room under its last row; Add account without
// its footnote, its description on two lines; a field and the button beside
// it at one height everywhere.

const sources = import.meta.glob("./components/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const PX: Record<string, number> = { "h-6": 24, "h-7": 28, "h-8": 32, "h-9": 36, "h-10": 40, "size-6": 24, "size-7": 28, "size-8": 32, "size-9": 36 };
function height(tag: string): number | null {
  const name = /^<(\w+)/.exec(tag)![1];
  const own = [...tag.matchAll(/(?<![\w-])(h-\d+|size-\d+)(?![\w-])/g)].map((m) => m[1]).pop();
  if (name === "SelectTrigger") return own ? PX[own] : tag.includes('size="sm"') ? 28 : 32;
  if (name === "Input") return own ? PX[own] : 32;
  // a ghost icon button has no box to line up
  if (/variant="ghost"/.test(tag) && /size="icon/.test(tag)) return null;
  const size = /size="([\w-]+)"/.exec(tag)?.[1] ?? "default";
  const base: Record<string, number> = { sm: 28, default: 32, lg: 32, icon: 32, "icon-sm": 28, "icon-lg": 32 };
  return own ? PX[own] : (base[size] ?? 32);
}

describe("a field and its button", () => {
  it("are one height in every row that has both", () => {
    for (const [f, src] of Object.entries(sources)) {
      if (f.includes("/ui/")) continue;
      for (const m of src.matchAll(/<div className="[^"]*\bflex\b(?![^"]*flex-col)[^"]*"[^>]*>/g)) {
        let chunk = src.slice(m.index! + m[0].length, m.index! + m[0].length + 1800);
        const end = chunk.indexOf("</div>");
        if (end > 0) chunk = chunk.slice(0, end);
        const tags = [...chunk.matchAll(/<(?:SelectTrigger|Button|Input)\b(?:=>|[^>])*?>/gs)].map((t) => t[0]);
        const hs = tags.map((t) => [/^<(\w+)/.exec(t)![1], height(t)] as const).filter(([, h]) => h != null);
        const kinds = new Set(hs.map(([n]) => n));
        if (!kinds.has("Button") || !(kinds.has("Input") || kinds.has("SelectTrigger"))) continue;
        expect(new Set(hs.map(([, h]) => h)).size, `${f}: ${JSON.stringify(hs)}`).toBe(1);
      }
    }
  });
});

describe("the model picker, trimmed", () => {
  it("has no effort hint, no usage line and one context window", () => {
    expect(pickerSrc).not.toContain("effortHint(");
    expect(pickerSrc).not.toContain("<QuotaLine");
    expect(pickerSrc).not.toContain("chat.model.upTo");
    expect(pickerSrc).toContain("aside: windowAside(m) ?? undefined,");
    expect(Object.keys(dict.en).some((k) => k.startsWith("chat.effort.hint."))).toBe(false);
    // room under the last row before the line above Add account
    expect(pickerSrc).toContain("px-1.5 pb-2.5 pt-1.5");
  });
});
