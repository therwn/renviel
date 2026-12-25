// Agents' visuals in the chat (lib/visuals.ts, visuals.rs): the result line
// names the visual, the frame's address, the messages the chat takes from it.
import { describe, expect, it } from "vitest";
import { isVisualRow, sessionVisuals, linkHost, linkOpensDirectly, readVisualMessage, visualRef, visualTitle, visualUrl } from "./lib/visuals";
import rust from "../src-tauri/src/visuals.rs?raw";
import conf from "../src-tauri/tauri.conf.json?raw";
import card from "./components/VisualCard.tsx?raw";
import chat from "./components/Chat.tsx?raw";

describe("visuals", () => {
  it("reads the visual and its title from the tool's result", () => {
    expect(visualRef('Shown in the chat (renviel-visual:s-1/ab12cd) titled "Seasons". It runs isolated')).toEqual({ session: "s-1", id: "ab12cd", title: "Seasons" });
    expect(visualRef("Shown in the chat (renviel-visual:s-1/ab12cd). old")).toEqual({ session: "s-1", id: "ab12cd", title: "" });
    expect(visualRef("renviel-visual:../x")).toBeNull();
    expect(visualRef(null)).toBeNull();
    expect(visualTitle('{"title":"Daylight","code":"<b>"}')).toBe("Daylight");
    expect(visualTitle("not json")).toBe("");
  });

  it("finds a visual's row from either CLI", () => {
    expect(isVisualRow("mcp__renviel__show_visual", "{}")).toBe(true);
    expect(isVisualRow("mcp_tool_call", "show_visual {}")).toBe(true);
    expect(isVisualRow("mcp_tool_call", "update_visual {}")).toBe(false);
    expect(chat).toContain("isVisualRow(m.kind, m.text)");
  });

  it("finds the visuals the other CLIs' agents showed, and offers one where the tool reaches", () => {
    const out = 'Shown in the chat (renviel-visual:s-1/v1) titled "Sales". It runs isolated';
    // OpenCode, Copilot, Grok and Cursor rows as engine.rs names them, Pi's
    // tool under the server's prefix, an Antigravity title with the server
    for (const [kind, text] of [
      ["mcp__renviel__show_visual", '{"title":"Sales"}'],
      ["renviel_show_visual", '{"title":"Sales"}'],
      ["mcp_tool_call", "renviel/show_visual"],
    ]) {
      expect(isVisualRow(kind, text)).toBe(true);
      expect(sessionVisuals([{ role: "tool", kind, text, tool: { output: out } }])).toEqual([{ id: "v1", title: "Sales", owner: "s-1" }]);
    }
    expect(isVisualRow("mcp_tool_call", "docs/show_visual_list")).toBe(false);
    expect(isVisualRow("mcp_tool_call", "renviel/update_visual")).toBe(false);
    // the offer under a reply: every account the tools reach, not two CLIs
    expect(chat).toContain("agentToolsReach(provider, !!currentProfile?.home_dir, props.permMode)");
    expect(chat).not.toContain('provider !== "claude" && provider !== "codex"');
  });

  it("loads from the app's own scheme, per OS", () => {
    expect(visualUrl("s-1", "ab", false, false)).toBe("rvvisual://localhost/s-1/ab?theme=dark");
    expect(visualUrl("s-1", "ab", true, true)).toBe("http://rvvisual.localhost/s-1/ab?theme=light");
  });

  it("takes only its own small set of messages from the frame", () => {
    expect(readVisualMessage({ rv: 1, type: "size", h: 420 })).toEqual({ type: "size", h: 420 });
    expect(readVisualMessage({ rv: 1, type: "size", h: 1e9 })).toEqual({ type: "size", h: 20000 });
    expect(readVisualMessage({ rv: 1, type: "link", href: "javascript:alert(1)" })).toBeNull();
    expect(readVisualMessage({ rv: 1, type: "link", href: "https://weather.example.com" })).toEqual({ type: "link", href: "https://weather.example.com" });
    expect(readVisualMessage({ type: "size", h: 1 })).toBeNull();
    expect(readVisualMessage({ rv: 1, type: "invoke", cmd: "x" })).toBeNull();
  });

  it("opens a link by itself only right after the person's own click in the frame", () => {
    const click = { frameFocused: true, windowFocused: true, activation: true, used: false };
    expect(linkOpensDirectly(click)).toBe(true);
    // the browser can't say: focus in the frame is the click
    expect(linkOpensDirectly({ ...click, activation: null })).toBe(true);
    // the frame's own script on a timer: no activation, the click already used, focus elsewhere, app in the background
    expect(linkOpensDirectly({ ...click, activation: false })).toBe(false);
    expect(linkOpensDirectly({ ...click, used: true })).toBe(false);
    expect(linkOpensDirectly({ ...click, frameFocused: false })).toBe(false);
    expect(linkOpensDirectly({ ...click, windowFocused: false })).toBe(false);
    expect(linkHost("https://weather.example.com/a?b")).toBe("weather.example.com");
    expect(linkHost("javascript:alert(1)")).toBeNull();
    expect(linkHost("not a url")).toBeNull();
    // the message handler never hands a link to the pane without that gate or a question
    expect(card).not.toMatch(/type === "link"\) onLink/);
    expect(card).toMatch(/linkOpensDirectly\(/);
    expect(card).toContain('id: toastId');
    expect(card).not.toMatch(/\bconfirm\(/);
  });

  it("stays isolated: scripts only in the frame, no network, frames only from its scheme", () => {
    expect(card).toContain('sandbox="allow-scripts"');
    expect(card).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
    expect(card).toContain("e.source !== ref.current.contentWindow");
    expect(rust).toContain("default-src 'none'");
    expect(rust).toContain("connect-src 'none'");
    const c = JSON.parse(conf) as { app: { security: { csp: string } } };
    expect(c.app.security.csp).toContain("frame-src blob: rvvisual: http://rvvisual.localhost;");
  });
});
