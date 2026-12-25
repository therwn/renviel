import { describe, expect, it } from "vitest";
import { afterUpdate, visualUrl } from "./lib/visuals";
import { MOCK_VISUALS, mockVersion, visualPage } from "./dev/mock-visuals";
import cardSrc from "./components/VisualCard.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import visualsRs from "../src-tauri/src/visuals.rs?raw";

// update_visual changes a visual in its own card
describe("update_visual", () => {
  it("loads an older version by its number, the newest without one", () => {
    expect(visualUrl("s", "a", false, false, 2)).toBe("rvvisual://localhost/s/a?theme=dark&v=2");
    expect(visualUrl("s", "a", false, false)).toBe("rvvisual://localhost/s/a?theme=dark");
  });

  it("posts new data into the frame showing the version before, else reloads", () => {
    // the newest (2) on screen, data only → 3 goes in without a reload
    expect(afterUpdate({ versions: 2, shown: null }, { version: 3, dataOnly: true })).toEqual({ versions: 3, shown: null, reload: false, push: true });
    // new code: a reload
    expect(afterUpdate({ versions: 2, shown: null }, { version: 3, dataOnly: false })).toMatchObject({ reload: true, push: false });
    // the person stepped back to 1: the newest is loaded
    expect(afterUpdate({ versions: 2, shown: 1 }, { version: 3, dataOnly: true })).toMatchObject({ shown: null, reload: true, push: false });
  });

  it("is wired: the page's rv.onData, the card's event, no second card", () => {
    expect(visualsRs).toContain('if(d.type==="data"){rv.data=d.data;');
    expect(visualsRs).toContain("rv.onData=function(f)");
    expect(visualsRs).toContain('app.emit("visual-updated"');
    expect(visualsRs).toContain("renviel-visual-update:{session}/{id}");
    expect(cardSrc).toContain('listen<VisualUpdate>("visual-updated"');
    expect(cardSrc).toContain('postMessage({ rv: 1, type: "data", data: push.data }, "*")');
    expect(chatSrc).toContain('case "mcp__renviel__update_visual":');
  });

  it("the mock keeps versions like visuals.rs", () => {
    MOCK_VISUALS.set("t-v4", { title: "T", code: "<p>1</p>", data: { a: 1 }, later: [{ data: { a: 2 } }, { code: "<p>3</p>" }] });
    const v = MOCK_VISUALS.get("t-v4")!;
    expect(mockVersion(v)).toEqual({ code: "<p>3</p>", data: { a: 2 }, versions: 3 });
    expect(mockVersion(v, 1)).toEqual({ code: "<p>1</p>", data: { a: 1 }, versions: 3 });
    expect(visualPage("T", "<p/>", false, { s: "</script>" })).toContain('rv.data={"s":"\\u003c/script>"};');
    MOCK_VISUALS.delete("t-v4");
  });
});

// rv.state, kept per visual
describe("rv.state", () => {
  it("crosses as JSON up to 16 KB and is kept for the card's own visual", async () => {
    const { readVisualMessage } = await import("./lib/visuals");
    expect(readVisualMessage({ rv: 1, type: "state", json: '{"x":4}' })).toEqual({ type: "state", json: '{"x":4}' });
    expect(readVisualMessage({ rv: 1, type: "state", json: "x".repeat(16_385) })).toBeNull();
    expect(visualsRs).toContain("rv.state={get:function()");
    expect(visualsRs).toContain('send({type:"state",json:j})');
    expect(cardSrc).toContain('invoke("visual_state_set", { sessionId: session, id, json: m.json })');
    expect(visualPage("T", "<p/>", false, undefined, '{"n":"</script>"}')).toContain('rv._s={"n":"\\u003c/script>"};');
  });
});
