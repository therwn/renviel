import { describe, expect, it } from "vitest";

// Concentric corners (owner, 2026-12-01; docs/agents/ui-chrome.md): a box in a
// rounded box's corner takes the outer radius less the border and the gap.
// These are the pairs that were measured and set; a change to one side has
// to change the other.
const src = import.meta.glob(["./components/*.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const file = (name: string) => src[`./components/${name}`] ?? "";

describe("concentric corners", () => {
  it("the message box's round 28 px buttons sit 8 px inside its 24 px frame", () => {
    const frame = file("ComposerFrame.tsx");
    expect(frame).toContain('COMPOSER_FRAME = "rounded-3xl border ');
    expect(frame).toContain("px-2 pb-2");
    expect(frame).toContain("grid size-7 shrink-0 place-items-center rounded-full");
  });

  it("a dock slot is the card's own ground: no second card, no second tone", () => {
    const dock = file("Dock.tsx");
    expect(dock).not.toContain("bg-panel");
    expect(dock).not.toContain("bg-background p-1.5");
  });

  it("the browser's page, which no corner clips, stays inside the card's curve", () => {
    expect(file("BrowserView.tsx")).toContain('cn("relative min-h-0 flex-1", !full && "mx-1.5 mb-1.5")');
  });

  it("the person's bubble is flush in its 14 px row", () => {
    const chat = file("Chat.tsx");
    expect(chat).not.toContain("rounded-2xl rounded-br-md bg-secondary");
    expect(chat.match(/rounded-xl rounded-br-md bg-secondary/g)?.length).toBe(2);
  });

  it("the update card sits 4 px inside the 14 px main card, at 10 px", () => {
    expect(file("Sidebar.tsx")).toContain('"shrink-0 px-1 pb-1 has-[>div:empty]:hidden"');
    expect(file("UpdateCard.tsx")).toContain("overflow-hidden rounded-lg border border-border bg-card");
  });
});
