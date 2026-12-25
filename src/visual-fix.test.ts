import { describe, expect, it } from "vitest";
import { visualFixText } from "./lib/visuals";
import { tt } from "./i18n";
import cardSrc from "./components/VisualCard.tsx?raw";

// a visual's error goes to the message box in one click
describe("asking the agent to fix a visual", () => {
  it("puts the error and the visual's name in the draft, nothing sent", () => {
    const text = visualFixText("Sales", "abc123", "x is not defined​", (k, v) => tt(k, v));
    expect(text).toContain("Sales");
    expect(text).toContain("x is not defined");
    expect(text).not.toContain("​");
    expect(visualFixText("S", "i", "e".repeat(2000), (k, v) => tt(k, v)).length).toBeLessThan(900);
    expect(cardSrc).toContain("toDraft(session, visualFixText(");
    expect(cardSrc).toContain("toDraft = addToDraft,");
  });
});
