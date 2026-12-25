import { describe, expect, it } from "vitest";
import { readVisualMessage } from "./lib/visuals";
import cardSrc from "./components/VisualCard.tsx?raw";
import visualsRs from "../src-tauri/src/visuals.rs?raw";

// a visual hands text to the message box, after the person's own click
describe("rv.send", () => {
  it("is a message the chat reads, capped", () => {
    expect(readVisualMessage({ rv: 1, type: "send", text: "go on with 0.4" })).toEqual({ type: "send", text: "go on with 0.4" });
    expect((readVisualMessage({ rv: 1, type: "send", text: "x".repeat(5000) }) as { text: string }).text).toHaveLength(2000);
    expect(readVisualMessage({ rv: 1, type: "send", text: 5 })).toBeNull();
  });

  it("only goes to the draft right after the person's click in that frame", () => {
    expect(visualsRs).toContain('rv.send=function(t){send({type:"send",text:String(t).slice(0,2000)})}');
    expect(cardSrc).toContain('else if (m.type === "send") sendText(m.text);');
    expect(cardSrc).toContain("sent.current = true;");
    expect(cardSrc).toContain("const text = stripInvisible(raw).trim();");
    expect(cardSrc).toContain("toDraft(session, text);");
  });
});
