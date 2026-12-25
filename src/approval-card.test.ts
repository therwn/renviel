import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LangContext } from "./i18n";
import chat from "./components/Chat.tsx?raw";
import question from "./components/QuestionCard.tsx?raw";
import extras from "./components/ChatExtras.tsx?raw";
import { ApprovalCard } from "./components/ChatExtras";

type Card = Parameters<typeof ApprovalCard>[0]["e"];

function html(e: Partial<Card>) {
  const card = { type: "approval", id: "t1", kind: "command", title: "echo ok", ...e } as Card;
  return renderToStaticMarkup(
    createElement(LangContext.Provider, { value: "en" }, createElement(ApprovalCard, { e: card, onAnswer: async () => {} })),
  );
}

/** the element carrying the "exact command line" tooltip, with its classes */
function exactLine(out: string) {
  const m = out.match(/<div class="([^"]*)" title="The exact command line that will run">([\s\S]*?)<\/div>/);
  expect(m, out).not.toBeNull();
  return { cls: m![1].split(/\s+/), text: m![2] };
}

describe("the approval card's exact command line", () => {
  it("is shown only when it differs from the command above it", () => {
    expect(html({ title: "npm install", body: "npm install" })).not.toContain("The exact command line that will run");
    // any difference shows, a space too
    expect(html({ title: "npm install", body: "npm  install" })).toContain("The exact command line that will run");
  });

  it("keeps its line breaks: two commands never read as one", () => {
    // a newline is a command separator to a shell; collapsed to a space it
    // reads as one `echo` with more arguments
    const body = "/bin/zsh -lc 'echo ok\ntouch x'";
    for (const kind of ["command", "stdin"] as const) {
      const { cls, text } = exactLine(html({ kind, body }));
      expect(text).toContain("echo ok\ntouch x");
      expect(cls).toContain("whitespace-pre-wrap");
      // a long unbroken line still wraps instead of running off the card
      expect(cls).toContain("break-all");
    }
  });
});

// Owner's round, 2026-12-22: the card says "Esc to deny", but the caret is in
// the message box right after a send, and Esc there stopped the whole turn.
describe("Esc in the message box while a card waits", () => {
  it("answers the card, and only then stops the turn; a held key does neither twice", () => {
    expect(chat).toMatch(/if \(cardEsc\.current\) \{\s*if \(!e\.repeat\) cardEsc\.current\(\);\s*\} else if \(!e\.repeat\) stopTurn\(\);/);
    // the question, the picture and the plain approval card
    expect(chat.match(/escRef=\{cardEsc\}/g)).toHaveLength(3);
    expect(extras).toMatch(/useCardEsc\(escRef, \(\) => \{\s*if \(!busy\) void answer\("decline"\);/);
    expect(question).toMatch(/useCardEsc\(escRef, \(\) => \{\s*if \(!busy\) void run\(onSkip\);/);
  });
});
