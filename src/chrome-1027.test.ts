// owner, 2026-10-27: a batch of small UI fixes, kept from coming back
import { describe, expect, it } from "vitest";
import avatarSrc from "./components/AgentAvatar.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";
import styles from "./styles.css?raw";
import { parseDockSize } from "./lib/dock-size";
import sidebarUiSrc from "./components/ui/sidebar.tsx?raw";

describe("small UI fixes", () => {
  // the round glow went with the dot faces:
  // a face is a flat shape, no shadow at all (WebKit drew an svg's square)
  it("draws an agent's face with no glow or shadow", () => {
    expect(avatarSrc).not.toContain("agent-av-glow");
    expect(avatarSrc).not.toMatch(/box-shadow|boxShadow/);
  });

  it("has no Beta handle, no gear beside the profile and one chevron", () => {
    expect(appSrc).not.toContain("BetaReport");
    expect(sidebarSrc).not.toContain("ChevronsUpDown");
    expect(sidebarSrc).not.toMatch(/title=\{t\("app\.chrome\.settings"\)\}/);
  });

  it("opens What's new in the app", () => {
    expect(sidebarSrc).toContain("openWhatsNew()");
    expect(appSrc).toContain("<WhatsNewDialog />");
  });

  // owner, 2026-11-15: the docks slid for a while (2026-10-27); now a panel
  // and the split appear and go at once
  it("opens and closes the docks at once, with no slide", () => {
    expect(appSrc).toMatch(/\{rightShown && \(\s*<>\s*(\{\/\*[^*]*\*\/\}\s*)?<ResizableHandle[^>]*\/>\s*<ResizablePanel id="right" defaultSize=\{rightSize\}/);
    expect(appSrc).toMatch(/\{bottomShown && \(\s*<>\s*<ResizableHandle[^>]*\/>\s*<ResizablePanel id="bottom" defaultSize=\{bottomSize\}/);
    expect(appSrc).not.toMatch(/useDockMotion|dock-anim|collapsedSize=\{0\}/);
    expect(styles).not.toMatch(/dock-anim|transition:\s*flex-grow/);
  });

  it("opens a dock at the size the person last gave it", () => {
    expect(parseDockSize("41.5", 28)).toBe(41.5);
    expect(parseDockSize(null, 28)).toBe(28);
    expect(parseDockSize("", 32)).toBe(32);
    expect(parseDockSize("0", 32)).toBe(32);
    expect(parseDockSize("95", 32)).toBe(32);
    expect(parseDockSize("abc", 28)).toBe(28);
  });

  it("keeps the model picker plain: no chip icons, no help icon, the level named", () => {
    // (the picker lives in AccountModelPicker.tsx since 2026-11-14)
    for (const src of [chatSrc, pickerSrc]) {
      expect(src).not.toMatch(/<Cpu\b/);
      expect(src).not.toMatch(/<CircleHelp\b/);
    }
    expect(pickerSrc).toContain('t("chat.effort.topWarn")');
    // the level is named in the front's header since 2026-11-27 (no row of names)
    expect(pickerSrc).toContain('data-testid="effort-level"');
  });

  it("draws the working line as a plain status row with Renviel's own mark", () => {
    const i = chatSrc.indexOf("function WorkingLine(");
    const body = chatSrc.slice(i, chatSrc.indexOf("\n}\n", i));
    expect(body).toContain("<DotMatrixLoader size={18}");
    expect(body).not.toContain("ProviderLogo");
    expect(body).not.toContain("live-ring");
    expect(body).not.toMatch(/rounded-full border/);
  });
});

describe("the sidebar opens and closes at once (owner, 2026-11-15)", () => {
  it("has no width / position transition on its gap or its container", () => {
    expect(sidebarUiSrc).not.toMatch(/transition-\[width\] duration-200/);
    expect(sidebarUiSrc).not.toMatch(/transition-\[left,right,width\]/);
  });
});
