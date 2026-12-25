// The side-by-side pane is a session window's host inside the main window,
// never a second App (components/SplitPane.tsx, AGENTS.md "Side by side").
import { describe, expect, it } from "vitest";
import pane from "./components/SplitPane.tsx?raw";
import chat from "./components/Chat.tsx?raw";

describe("side by side", () => {
  it("drives its session through the session window's host only", () => {
    expect(pane).toContain("useSessionWindow(sessionId)");
    for (const app of ["../App", "lib/queue", "workflow-runner", "automation-runner", "goal-loop-driver", "sendTo"]) {
      expect(pane).not.toContain(app);
    }
  });

  it("gives window-wide keys and dropped files to the chat holding focus", () => {
    expect(chat).toContain("if (!ownsWindowInput(chatRootRef.current, splitRef.current)) return;");
    expect(chat).toContain('e.payload.type === "drop" && ownsWindowInput(chatRootRef.current, splitRef.current)');
  });
});
