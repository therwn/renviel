import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("./api", () => ({
  api: { sideChat: vi.fn(async () => ({ text: "ok", forked: false, note: null })), stopTurn: vi.fn(async () => {}) },
}));

import { api } from "./api";
import { LangContext } from "./i18n";
import {
  addQuote,
  cleanQuotes,
  fence,
  findSpan,
  hasNote,
  makeQuote,
  ownWords,
  splitQuotes,
  quoteLines,
  quoteText,
  QUOTE_TEXT_MAX,
  QUOTES_MAX,
  withQuotes,
  type NodeLike,
  type Quote,
} from "./lib/quotes";
import { askSide, dropSideQuote, openSide, sideThread } from "./lib/side-chat";
import { railPreview } from "./lib/message-rail";
import { QuoteList } from "./components/Quotes";
import { RESERVED } from "./lib/keybindings";
import type { ChatMsg } from "./api";
import chatSrc from "./components/Chat.tsx?raw";
import barSrc from "./components/Quotes.tsx?raw";
import extrasSrc from "./components/ChatExtras.tsx?raw";

/** a page's nodes, as far as quotes.ts reads them */
const el = (name: string, attrs: Record<string, string>, ...kids: (NodeLike | string)[]): NodeLike => ({
  nodeType: 1,
  nodeName: name.toUpperCase(),
  nodeValue: null,
  getAttribute: (k) => attrs[k] ?? null,
  childNodes: kids.map((k) => (typeof k === "string" ? { nodeType: 3, nodeName: "#text", nodeValue: k, childNodes: [] } : k)),
});
const page = (...kids: (NodeLike | string)[]) => ({ ...el("#document-fragment", {}, ...kids), nodeType: 11 });
const quote = (over: Partial<Quote> = {}): Quote => ({ id: "a", text: "the part", note: "", idx: 3, ts: 9, find: "thepart", len: 7, ...over });

describe("what a selection in an answer says", () => {
  it("keeps code's marks and a list's shape, and leaves the page's controls out", () => {
    const got = quoteText(
      page(
        el("p", {}, "Use ", el("code", {}, "npm test"), " here", el("a", { class: "cite-chip" }, "site.dev", el("span", { class: "cite-num" }, "2")), "."),
        el("ul", {}, el("li", {}, "one"), "\n", el("li", {}, "two")),
        el(
          "div",
          { class: "code-block" },
          el("div", { class: "code-head" }, el("span", {}, "ts"), el("button", {}, "Copy")),
          el("pre", {}, el("span", { class: "code-gutter" }, "1\n2"), el("code", {}, "const a = 1;\n\n\n  b();\n")),
        ),
      ),
    );
    expect(got).toBe("Use `npm test` here[2].\n\n- one\n- two\n\n```\nconst a = 1;\n\n\n  b();\n```");
  });

  it("a part of one code block is fenced, a part of inline code marked", () => {
    expect(quoteText(page("  b();\n  c();"), "pre")).toBe("```\n  b();\n  c();\n```");
    expect(quoteText(page("npm test"), "code")).toBe("`npm test`");
    // no run of backticks inside closes it
    expect(fence("a ``` b")).toBe("````\na ``` b\n````");
    expect(quoteText(page(" \n "), "pre")).toBe("");
    expect(quoteText(page(el("button", {}, "Copy")))).toBe("");
  });

  it("a long one is cut, says so, and closes its fence", () => {
    const got = quoteText(page("x".repeat(QUOTE_TEXT_MAX * 2)), "pre");
    expect(got.length).toBeLessThan(QUOTE_TEXT_MAX + 20);
    expect(got.endsWith("\n```\n[…]")).toBe(true);
    expect(quoteText(page("y".repeat(QUOTE_TEXT_MAX * 2))).endsWith("y\n[…]")).toBe(true);
  });
});

describe("the message that goes out", () => {
  it("each quote with its note under it, then the person's words", () => {
    expect(withQuotes([], " hi ")).toBe("hi");
    expect(withQuotes([quote({ text: "a\n\nb", note: " why? " }), quote({ id: "b" })], "explain")).toBe(
      "> a\n>\n> b\n\nwhy?\n\n> the part\n\nexplain",
    );
    // a command keeps its place at the start
    expect(withQuotes([quote()], "/review this")).toBe("/review this\n\n> the part");
    // nothing in the quoted text ends the quote
    expect(quoteLines("a\r\nb\u2028c\rd").split("\n").every((l) => l.startsWith(">"))).toBe(true);
  });

  it("a quote alone is nothing to send, a note is", () => {
    expect(hasNote([quote()])).toBe(false);
    expect(hasNote([quote({ note: "  " })])).toBe(false);
    expect(hasNote([quote(), quote({ note: "x" })])).toBe(true);
    expect(chatSrc).toContain("if (!own && !hasNote(quotes)) return;");
  });

  it("the same part stays one, and a full list keeps what it has", () => {
    const q = makeQuote("one", " o\nne ", 1, 5);
    expect(q).toMatchObject({ text: "one", find: "one", len: 3, idx: 1, ts: 5, note: "" });
    expect(addQuote([q], makeQuote("one", "one", 1, 5))).toHaveLength(1);
    let list: Quote[] = [];
    for (let i = 0; i < QUOTES_MAX; i++) list = addQuote(list, makeQuote(`q${i}`, "q", 1, 5))!;
    expect(list).toHaveLength(QUOTES_MAX);
    // (a waiting quote has its note: it never goes for a new one, which is refused aloud)
    expect(addQuote(list, makeQuote("more", "q", 1, 5))).toBeNull();
    expect(addQuote(list, makeQuote("q0", "q", 1, 5))).toHaveLength(QUOTES_MAX);
    expect(chatSrc).toContain('toast.info(t("quote.full", { n: QUOTES_MAX })');
  });

  it("the rail names a request by the person's words, not by what it quotes", () => {
    expect(ownWords("> a\n\nexplain")).toBe("explain");
    expect(ownWords("> a\n> b")).toBe("> a\n> b");
    expect(splitQuotes("> a\n>\n> b\n\nwhy?")).toEqual({ quoted: "a\n\nb", own: "why?" });
    expect(splitQuotes("why?")).toEqual({ quoted: "", own: "why?" });
    expect(ownWords("a > b")).toBe("a > b");
    expect(railPreview([{ role: "user", text: "> a\n\nexplain" } as ChatMsg], 0).title).toBe("explain");
  });
});

describe("a quote's place", () => {
  it("is found over several nodes, blanks aside", () => {
    expect(findSpan(["Hello ", "the pa", "rt."], "thepart", 7)).toEqual({ a: 1, from: 0, b: 2, to: 2 });
    // longer than what is kept to look for: as far as it went
    expect(findSpan(["abc def"], "abc", 6)).toEqual({ a: 0, from: 0, b: 0, to: 7 });
    expect(findSpan(["abc"], "zzz", 3)).toBeNull();
    expect(findSpan(["abc"], "", 0)).toBeNull();
  });
});

describe("a side question about a part", () => {
  it("goes out with it, keeps it in the thread, and closing lets it go", async () => {
    openSide("q1", true, "the part");
    expect(sideThread("q1")).toMatchObject({ open: true, quote: "the part" });
    await askSide("q1", "why?");
    expect(vi.mocked(api.sideChat).mock.calls[0][1]).toBe("> the part\n\nwhy?");
    expect(sideThread("q1").quote).toBeUndefined();
    expect(sideThread("q1").items[0]).toMatchObject({ question: "why?", quote: "the part" });
    await askSide("q1", "and?");
    expect(vi.mocked(api.sideChat).mock.calls[1][1]).toBe("and?");
    expect(vi.mocked(api.sideChat).mock.calls[1][2][0].question).toBe("> the part\n\nwhy?");
    openSide("q1", true, "x");
    dropSideQuote("q1");
    expect(sideThread("q1").quote).toBeUndefined();
    openSide("q1", true, "x");
    openSide("q1", false);
    expect(sideThread("q1").quote).toBeUndefined();
  });
});

describe("the list over the message box", () => {
  const draw = (quotes: Quote[], there = true) =>
    renderToStaticMarkup(
      createElement(
        LangContext.Provider,
        { value: "en" },
        createElement(QuoteList, { quotes, canShow: () => there, onShow() {}, onNote() {}, onRemove() {}, onEnter() {} }),
      ),
    );
  it("asks for a note from the second quote on, and keeps one already written", () => {
    expect(draw([quote()])).not.toContain("<input");
    expect(draw([quote(), quote({ id: "b" })]).match(/<input/g)).toHaveLength(2);
    expect(draw([quote({ note: "x" })])).toContain("<input");
    expect(draw([quote()])).toContain('aria-label="Remove the quote"');
  });
  it("a quote whose answer is gone says so and leads nowhere", () => {
    expect(draw([quote()], false)).toMatch(/disabled="" title="The answer it is from is no longer/);
  });
});

describe("the wiring", () => {
  it("only an answer that is stored can be quoted", () => {
    // the finished answer and a second opinion carry the mark; a streaming one doesn't
    expect(chatSrc.match(/data-answer=""/g)).toHaveLength(1);
    expect(extrasSrc.match(/data-answer=""/g)).toHaveLength(1);
    expect(barSrc).toContain('hasAttribute("data-answer")');
  });
  it("⌘L is the chat's: no other shortcut can take it", () => {
    expect([...RESERVED]).toContain("Mod+L");
    expect(chatSrc).toContain('e.key.toLowerCase() === "l"');
  });
  it("a stored draft of another shape is left out", () => {
    expect(cleanQuotes(null)).toEqual([]);
    expect(cleanQuotes([null, "x", { id: 1, text: "a" }, { id: "a", text: "" }])).toEqual([]);
    expect(cleanQuotes([{ id: "a", text: "b", idx: "x" }])).toEqual([{ id: "a", text: "b", note: "", idx: -1, ts: 0, find: "", len: 0 }]);
  });
});
