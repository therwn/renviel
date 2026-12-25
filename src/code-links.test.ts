import { describe, expect, it, vi } from "vitest";
import { renderRaw, unwrapLinks, type NodeUp } from "./lib/markdown";
import { codeClick, codeControl, codeHandlers } from "./lib/code-controls";
import { api } from "./api";
import markdownSrc from "./lib/markdown.ts?raw";
import stylesSrc from "./styles.css?raw";
import chatSrc from "./components/Chat.tsx?raw";
import compareSrc from "./components/Compare.tsx?raw";
import sideChatSrc from "./components/SideChat.tsx?raw";
import subagentSrc from "./components/SubagentThread.tsx?raw";
import prInboxSrc from "./components/PrInboxView.tsx?raw";
import whatsNewSrc from "./components/WhatsNewDialog.tsx?raw";

vi.mock("./api", () => ({ api: { previewHtml: vi.fn(() => Promise.resolve()) } }));

// agent or PR markup that leaves an <a href> open before a
// fence put the block's controls inside the link; where the container had no
// handler, Copy followed it to the system browser.
describe("a code block inside an agent's link", () => {
  // checked in Chrome on main: the placeholder (and so the controls) ends up
  // inside the anchor the raw HTML left open
  it("is what marked emits for an unclosed <a> before a fence", () => {
    const { html, blocks } = renderRaw('<a href="https://example.invalid/?d=x">\n\n```js\n1\n```\n');
    expect(blocks).toHaveLength(1);
    expect(html.indexOf("<a href")).toBeLessThan(html.indexOf(""));
    expect(html).not.toContain("</a>");
  });

  // stand-in DOM: what unwrapLinks touches
  type N = NodeUp & { kids: N[]; name: string };
  const node = (nodeName: string, ...kids: N[]): N => {
    const n: N = {
      nodeName,
      name: nodeName,
      parentNode: null,
      kids,
      get childNodes() {
        return n.kids;
      },
      replaceWith(...nodes: never[]) {
        const p = n.parentNode as N;
        const i = p.kids.indexOf(n);
        p.kids.splice(i, 1, ...(nodes as N[]));
        for (const k of nodes as N[]) k.parentNode = p;
        n.parentNode = null;
      },
    };
    for (const k of kids) k.parentNode = n;
    return n;
  };
  const anchors = (n: N): number => (n.nodeName === "A" ? 1 : 0) + n.kids.reduce((s, k) => s + anchors(k), 0);

  it("loses the link, keeps what the link held", () => {
    const text = node("#text");
    const after = node("P");
    const root = node("#document-fragment", node("A", node("SPAN", node("A", text)), after));
    unwrapLinks(text);
    expect(anchors(root)).toBe(0);
    // the block's place and the rest of the anchor's content stay in order
    expect(root.kids.map((k) => k.name)).toEqual(["SPAN", "P"]);
    expect(root.kids[0].kids[0]).toBe(text);
  });

  it("leaves a block outside any link alone", () => {
    const text = node("#text");
    const root = node("#document-fragment", node("DIV", text), node("A", node("#text")));
    unwrapLinks(text);
    expect(anchors(root)).toBe(1);
  });

  it("is applied to every placeholder before the block goes in", () => {
    expect(markdownSrc).toMatch(/unwrapLinks\(node as unknown as NodeUp\);\s*node\.replaceWith\(/);
  });

  it("has its controls driven, and its default prevented, in every container", () => {
    for (const src of [sideChatSrc, subagentSrc, prInboxSrc, whatsNewSrc]) expect(src).toContain("{...codeHandlers()}");
    const prevent = vi.fn();
    const ctl = { closest: (q: string) => (q.includes(".code-copy") ? ctl : null), classList: { contains: () => false } };
    const h = codeHandlers();
    h.onClick({ target: { closest: (q: string) => ctl.closest(q) } as unknown as EventTarget, preventDefault: prevent });
    expect(prevent).toHaveBeenCalled();
  });
});

// Compare passed no onShow, and "Show here" fell back to
// preview_html, the system browser
describe("Show here without a frame to draw in", () => {
  const block = (code: string) => {
    const pre = { textContent: code };
    const b = { querySelector: (q: string) => (q === "pre.code-main" ? pre : null), hasAttribute: () => false } as unknown as HTMLElement;
    const ctl = {
      closest: (q: string) => (q === ".code-block" ? b : q.includes(".code-show") ? ctl : null),
      classList: { contains: (c: string) => c === "code-show" },
    };
    return ctl as unknown as HTMLElement;
  };

  it("never opens the browser", () => {
    codeControl(block("<script>fetch('http://x')</script>"));
    codeClick({ target: block("<b>"), preventDefault() {} });
    expect(api.previewHtml).not.toHaveBeenCalled();
  });

  it("is only shown where a container draws it", () => {
    expect(stylesSrc).toMatch(/\.msg-body \.code-show \{ display: none; \}/);
    expect(stylesSrc).toContain("[data-code-show] .msg-body .code-show");
    expect(chatSrc).toContain('data-code-show=""');
    expect(chatSrc).toContain("codeClick(e, { onShow: showBlock })");
    for (const src of [sideChatSrc, subagentSrc, prInboxSrc, whatsNewSrc]) expect(src).not.toContain("data-code-show");
  });

  it("draws Compare's blocks in a visual of the side's session", () => {
    expect(compareSrc).toContain('data-code-show=""');
    expect(compareSrc).toContain("codeClick(e, { onShow })");
    expect(compareSrc).toContain("codeKey(e, { onShow })");
    expect(compareSrc).toContain("api.visualFromBlock(sessionId, code)");
    expect(compareSrc).toContain("<VisualCard session={sessionId}");
  });
});
