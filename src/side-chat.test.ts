import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("./api", () => ({
  api: {
    sideChat: vi.fn(async (_sid: string, q: string, history: unknown[]) => ({
      text: `answer to ${q} after ${history.length}`,
      forked: q.startsWith("first"),
      note: (
        { third: "long", fourth: "fork_failed", fifth: "unknown", sixth: "running", seventh: "edited" } as Record<string, string>
      )[q.replace("?", "")] ?? null,
    })),
    stopTurn: vi.fn(async () => {}),
  },
}));

import { askSide, btwQuestion, dropSide, openSide, sideBusy, sideThread } from "./lib/side-chat";
import chatSrc from "./components/Chat.tsx?raw";
import { api } from "./api";
import { LangContext } from "./i18n";
import { SideChat } from "./components/SideChat";

describe("side questions", () => {
  it("reads `/btw` with or without a question, nothing else", () => {
    expect(btwQuestion("/btw why this file?")).toBe("why this file?");
    expect(btwQuestion("  /btw  \n two\nlines ")).toBe("two\nlines");
    expect(btwQuestion("/btw")).toBe("");
    expect(btwQuestion("/btwx")).toBeNull();
    expect(btwQuestion("btw /btw")).toBeNull();
  });

  it("takes one question at a time, and a /btw typed meanwhile stays in the box", async () => {
    const first = askSide("busy", "one?");
    expect(sideBusy("busy")).toBe(true);
    await askSide("busy", "two?");
    expect(sideThread("busy").items.map((x) => x.question)).toEqual(["one?"]);
    await first;
    expect(sideBusy("busy")).toBe(false);
    // asked before the box is emptied
    const submit = chatSrc.slice(chatSrc.indexOf("const side = editingIdx == null"));
    expect(submit.indexOf("sideBusy(session.id)")).toBeGreaterThan(0);
    expect(submit.indexOf("sideBusy(session.id)")).toBeLessThan(submit.indexOf('setDraft("")'));
    dropSide("busy");
  });

  it("keeps a thread per session and sends the earlier exchanges back", async () => {
    await askSide("s1", "first?");
    await askSide("s1", "second?");
    const items = sideThread("s1").items;
    expect(items.map((x) => x.answer)).toEqual(["answer to first? after 0", "answer to second? after 1"]);
    expect(vi.mocked(api.sideChat).mock.calls[1][2]).toEqual([{ question: "first?", answer: "answer to first? after 0" }]);
    // what each answer knew: a fork of the session's own context, or the note
    expect(items.map((x) => x.forked)).toEqual([true, false]);
    const html = renderToStaticMarkup(createElement(LangContext.Provider, { value: "en" }, createElement(SideChat, { sessionId: "s1" })));
    expect(html).toContain("Answered with the whole conversation in view");
    expect(html).toContain("Answered from a summary of the session");
    // why the note when the CLI could have forked
    await askSide("s1", "third?");
    await askSide("s1", "fourth?");
    await askSide("s1", "fifth?");
    await askSide("s1", "sixth?");
    await askSide("s1", "seventh?");
    expect(sideThread("s1").items.map((x) => x.note)).toEqual([null, null, "long", "fork_failed", "unknown", "running", "edited"]);
    const html2 = renderToStaticMarkup(createElement(LangContext.Provider, { value: "en" }, createElement(SideChat, { sessionId: "s1" })));
    expect(html2).toContain("the conversation is too long to read again");
    expect(html2).toContain("the copy of the conversation couldn&#x27;t be opened");
    expect(html2).toContain("the conversation&#x27;s length isn&#x27;t known");
    expect(html2).toContain("can&#x27;t be copied while a turn is running");
    expect(html2).toContain("the conversation was edited or rewound");
    // every reason the Rust side sends has its own line, in both languages
    const tr = renderToStaticMarkup(createElement(LangContext.Provider, { value: "tr" }, createElement(SideChat, { sessionId: "s1" })));
    expect(tr).toContain("bir tur sürerken kopyalanamıyor");
    expect(tr).toContain("geri sarıldı");
    expect(sideThread("s1").open).toBe(true);
    openSide("s1", false);
    expect(sideThread("s1").open).toBe(false);
    expect(sideThread("s2").items).toEqual([]);
    dropSide("s1");
    expect(sideThread("s1").items).toEqual([]);
  });

  it("an error lands on its own exchange", async () => {
    vi.mocked(api.sideChat).mockRejectedValueOnce("stopped");
    await askSide("s3", "q");
    expect(sideThread("s3").items[0]).toMatchObject({ question: "q", answer: null, error: "stopped" });
  });
});
