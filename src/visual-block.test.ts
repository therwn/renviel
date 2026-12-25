import { describe, expect, it, vi } from "vitest";
import { codeControl } from "./lib/code-controls";
import chatSrc from "./components/Chat.tsx?raw";

// an html/svg code block shows here, for every provider
describe("Show here on a code block", () => {
  const block = (code: string) => {
    const pre = { textContent: code };
    const b = { querySelector: (q: string) => (q === "pre.code-main" ? pre : null), hasAttribute: () => false } as unknown as HTMLElement;
    return { closest: () => b, classList: { contains: (c: string) => c === "code-show" } } as unknown as HTMLElement;
  };

  it("hands the block's code to the chat", () => {
    const onShow = vi.fn();
    codeControl(block("<svg></svg>"), { onShow });
    expect(onShow).toHaveBeenCalledWith("<svg></svg>");
  });

  it("is wired in the chat to a visual of its own", () => {
    expect(chatSrc).toContain("codeClick(e, { onShow: showBlock })");
    expect(chatSrc).toContain("api.visualFromBlock(session.id, code)");
  });
});
