import { describe, expect, it } from "vitest";
import { sessionVisuals } from "./lib/visuals";
import panelSrc from "./components/OverviewPanel.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import cardSrc from "./components/VisualCard.tsx?raw";

// the session's visuals in its column
describe("the Visuals block", () => {
  const row = (id: string, title = "", kind = "mcp__renviel__show_visual") => ({
    role: "tool",
    kind,
    text: JSON.stringify({ title: "from input" }),
    tool: { output: `Shown in the chat (renviel-visual:s1/${id})${title ? ` titled "${title}"` : ""}.` },
  });

  it("lists them newest first, each once, from either CLI", () => {
    const msgs = [
      row("a1", "Rates"),
      { role: "agent", text: "ok" },
      { role: "tool", kind: "mcp_tool_call", text: "show_visual", tool: { output: "Shown in the chat (renviel-visual:s1/b2) titled \"Map\"." } },
      row("a1", "Rates"),
      row("c3"),
      // an update names no new visual
      { role: "tool", kind: "mcp__renviel__update_visual", text: "{}", tool: { output: "Updated in place (renviel-visual-update:s1/a1), now version 2." } },
      // still running: no output yet
      { role: "tool", kind: "mcp__renviel__show_visual", text: "{}", tool: null },
    ];
    expect(sessionVisuals(msgs)).toEqual([
      { id: "c3", title: "from input", owner: "s1" },
      { id: "a1", title: "Rates", owner: "s1" },
      { id: "b2", title: "Map", owner: "s1" },
    ]);
  });

  it("brings the card into view, else opens it in the chat's dialog", () => {
    expect(panelSrc).toContain("visuals: visuals.length > 0,");
    expect(chatSrc).toContain("[data-visual-id=");
    expect(chatSrc).toContain("setBlockVisual({ id: v.id, chart: false, title: v.title, owner: v.owner })");
    expect(cardSrc).toContain("data-visual-id={id}");
  });
});

// a visual in a window of its own
describe("a visual's window", () => {
  it("is named by its label like session_window.rs names it", async () => {
    const { visualFromLabel } = await import("./lib/session-window");
    expect(visualFromLabel("visual-3f2b8c1e-9d4a:a1b2c3")).toEqual({ session: "3f2b8c1e-9d4a", id: "a1b2c3" });
    for (const bad of ["visual-x", "visual-a:b:c", "visual-../x:y", "session-a:b", "visual-:y"]) expect(visualFromLabel(bad), bad).toBeNull();
  });

  it("draws the card alone, hands message-box text to the main window, has the least capability", async () => {
    const main = (await import("./main.tsx?raw")).default;
    const app = (await import("./App.tsx?raw")).default;
    const win = (await import("./components/VisualWindow.tsx?raw")).default;
    const rs = (await import("../src-tauri/src/session_window.rs?raw")).default;
    const cap = JSON.parse((await import("../src-tauri/capabilities/visual-window.json?raw")).default) as { windows: string[]; permissions: string[] };
    expect(main).toContain("<VisualWindow session={visual.session} id={visual.id} />");
    expect(win).toContain("inWindow toDraft={toDraft}");
    expect(win).toContain("api.visualToDraft(s, text)");
    expect(app).toContain('listen<{ session?: unknown; text?: unknown }>("visual-draft"');
    expect(rs).toContain('app.emit_to("main", "visual-draft"');
    expect(rs).toContain("Some((s, _)) if s == session_id => {}");
    expect(cardSrc).toContain("{!inWindow && !refused && (");
    expect(cap.windows).toEqual(["visual-*"]);
    for (const p of cap.permissions) expect(p, p).not.toMatch(/create|emit|notification|updater|process|shortcut|:default|close|destroy|dialog:allow-open/);
  });
});
