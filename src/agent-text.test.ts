import { describe, expect, it } from "vitest";
import overviewSrc from "./components/OverviewPanel.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import appMain from "./App.tsx?raw";

// what an agent proposes or leaves for another session
// is shown with its hidden characters made visible (the backend also strips
// them now; a proposal saved before that may still hold some)
describe("agent-written text on cards", () => {
  it("is drawn through showInvisible", () => {
    expect(overviewSrc).toContain("{showInvisible(p.text)}");
    expect(chatSrc).toContain("{showInvisible(msg.text)}");
    expect(chatSrc).toContain("{showInvisible(p.prompt)}");
    expect(chatSrc).toContain("name: showInvisible(p.name)");
  });
});

// a file set aside as unreadable is said once
describe("a file Renviel couldn't read", () => {
  it("is announced by the main window", () => {
    expect(appMain).toMatch(/api\s*\.movedAside\(\)/);
    expect(appMain).toContain('tt(session ? "app.movedAsideSession" : "app.movedAside"');
    // also a session transcript set aside while running
    expect(appMain).toContain('listen("moved-aside", tell)');
  });
});
