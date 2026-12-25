import { describe, expect, it } from "vitest";
import { dict, setCurrentLanguage, tt } from "./i18n";
import { humanize, inputField, runningT, stepLabel, toolPhrase } from "./lib/tool-label";
import { rememberDevices } from "./lib/devices";
import chatSrc from "./components/Chat.tsx?raw";

setCurrentLanguage("en");
const t = tt;

describe("tool calls in plain words", () => {
  it("reads a field from JSON, also when the backend cut it short", () => {
    expect(inputField('{"file_path":"/a/b/c.ts","limit":5}', ["file_path"])).toBe("/a/b/c.ts");
    expect(inputField('{"pattern":"src/**/*.ts","path":"/repo/sr', ["pattern"])).toBe("src/**/*.ts");
    expect(inputField("plain text", ["x"])).toBe("");
  });

  it("names the common tools without their raw input", () => {
    expect(toolPhrase("Read", '{"file_path":"/Users/me/app/src/main.rs"}', t)).toBe("Read main.rs");
    expect(toolPhrase("read", '{"filePath":"x"}', t)).toBe("Read files");
    // Claude Code's deferred tools are loaded first (2.1.32x)
    expect(toolPhrase("ToolSearch", '{"query":"select:TaskCreate,TaskUpdate"}', t)).toBe("Loaded tools: TaskCreate, TaskUpdate");
    expect(toolPhrase("ToolSearch", '{"query":"web search","max_results":5}', t)).toBe("Looked for a tool");
    expect(toolPhrase("Glob", '{"pattern":"**/*.ts"}', t)).toBe("Looked through the files");
    expect(toolPhrase("Glob", '{"pattern":"*.ts","path":"/repo/src"}', t)).toBe("Looked through src");
    expect(toolPhrase("Grep", '{"pattern":"useState","path":"src"}', t)).toBe("Searched the code for “useState”");
    expect(toolPhrase("WebFetch", '{"url":"https://example.com/a?b=1","prompt":"x"}', t)).toBe("Opened example.com");
    expect(toolPhrase("Task", '{"description":"Find the login code","prompt":"…"}', t)).toBe("Started a subagent: Find the login code");
    expect(toolPhrase("TodoWrite", '{"todos":[]}', t)).toBe("Updated the plan");
    expect(toolPhrase("mcp__playwright__browser_navigate", '{"url":"http://localhost:3000"}', t)).toBe("playwright: browser navigate");
    expect(toolPhrase("mcp_tool_call", "take_screenshot", t)).toBe("Take screenshot");
    expect(toolPhrase("ExitPlanMode", '{"plan":"…"}', t)).toBe("Exit plan mode");
    expect(toolPhrase("file_change", "/repo/src/app.ts", t)).toBe("Edited app.ts");
  });

  it("never shows a call's JSON or a raw path", () => {
    for (const [n, d] of [
      ["Glob", '{"pattern":"src/**/*.{ts,tsx}"}'],
      ["SomeNewTool", '{"a":1,"b":"/very/long/path"}'],
      ["mcp__x__y", '{"q":"z"}'],
    ]) {
      const out = toolPhrase(n, d, t);
      expect(out).not.toMatch(/[{}"]|\/very/);
    }
    expect(humanize("browser_take_screenshot")).toBe("browser take screenshot");
  });

  it("says the backend's and the subagents' steps the same way", () => {
    expect(stepLabel('$ /bin/zsh -lc "cd /repo && npm test"', t)).toBe("Running the tests");
    expect(stepLabel('Read · {"file_path":"/repo/src/lib/x.ts"}', t)).toBe("Reading x.ts");
    expect(stepLabel("Grep session", t)).toBe("Searching the code for “session”");
    expect(stepLabel("Waiting for approval: rm -rf", t)).toBe("Waiting for your approval: rm -rf");
    expect(stepLabel("Waiting for your answer", t)).toBe("Waiting for your answer");
    // what Renviel writes itself reads in the UI's language, not in English
    setCurrentLanguage("tr");
    expect(stepLabel("Waiting for approval: Bash", t)).toBe("Onayınızı bekliyor: Bash");
    expect(stepLabel("Waiting for your answer", t)).toBe("Cevabınız bekleniyor");
    expect(stepLabel("Waiting for background tasks…", t)).toBe("Arka plandaki işler bekleniyor…");
    expect(stepLabel("Compacting context…", t)).toBe("Bağlam sıkıştırılıyor…");
    expect(stepLabel("Running check: npm test", t)).toBe("Kontrol çalışıyor · npm test");
    setCurrentLanguage("en");
  });

  it("says Grok Build's own tools in words", () => {
    expect(toolPhrase("run_terminal_command", '{"command":"npm test"}', t)).toBe("Ran the tests");
    expect(toolPhrase("search_replace", '{"file_path":"/a/b.ts"}', t)).toBe("Edited b.ts");
    expect(toolPhrase("Delete", '{"path":"/a/b.ts"}', t)).toBe("Deleted b.ts");
    expect(toolPhrase("Execute", '{"code":"1+1"}', runningT(t))).toBe("Running a script");
    expect(toolPhrase("spawn_subagent", '{"description":"Find the bug"}', t)).toBe("Started a subagent: Find the bug");
  });

  it("a step that still runs is said as it happens, a finished one as done", () => {
    expect(toolPhrase("Bash", "npm test", t)).toBe("Ran the tests");
    expect(toolPhrase("Bash", "npm test", runningT(t))).toBe("Running the tests");
    setCurrentLanguage("tr");
    expect(stepLabel("$ npm test", t)).toBe("Testler çalıştırılıyor");
    expect(toolPhrase("Read", '{"file_path":"/a/b.ts"}', runningT(t))).toBe("b.ts okunuyor");
    setCurrentLanguage("en");
    expect(chatSrc).toContain("if (running) t = runningT(t);");
    // each wording says what its twin does, with the same blanks
    const now = Object.keys(dict.en).filter((k) => /(cmd|stage)\.\w+\.now$/.test(k)) as (keyof typeof dict.en)[];
    expect(now.length).toBeGreaterThan(80);
    for (const k of now)
      for (const lang of ["en", "tr"] as const) {
        const past = dict[lang][k.slice(0, -4) as typeof k];
        expect(past, k).toBeTruthy();
        expect(dict[lang][k], k).not.toBe(past);
        expect((dict[lang][k].match(/\{\w+\}/g) ?? []).sort(), k).toEqual((past.match(/\{\w+\}/g) ?? []).sort());
      }
  });

  it("the working line has no 'Esc to stop'", () => {
    expect(chatSrc).not.toContain("chat.escToStop");
  });
});

import { asksForVisual } from "./lib/visuals";
import serverSrc from "../src-tauri/src/renviel_tools.rs?raw";

describe("show as a visual", () => {
  it("knows a request that asks to see something", () => {
    expect(asksForVisual("Gün ışığının yıl boyunca nasıl değiştiğini kaydırıcılı, etkileşimli bir grafikle göster.")).toBe(true);
    expect(asksForVisual("Plot the latency over the last week")).toBe(true);
    expect(asksForVisual("Bir diyagram çiz")).toBe(true);
    expect(asksForVisual("Fix the failing test in auth.ts")).toBe(false);
    expect(asksForVisual("Bu fonksiyonu yeniden adlandır")).toBe(false);
  });

  it("is offered only where show_visual is, and the agents are told to use it", () => {
    expect(chatSrc).toContain("if (!toolsReach) return false;");
    expect(chatSrc).toContain("props.agentTools === false");
    expect(serverSrc).toMatch(/"instructions": INSTRUCTIONS/);
    expect(serverSrc).toContain("draw it with show_visual");
  });

  // 2026-12-09: the guide is a tool's answer, not show_visual's description
  it("names the guide's call in words, in both languages", () => {
    setCurrentLanguage("en");
    expect(toolPhrase("mcp__renviel__visual_guide", "{}", t)).toBe("Read how to draw a visual");
    expect(toolPhrase("renviel_visual_guide", "{}", t)).toBe("Read how to draw a visual");
    expect(toolPhrase("mcp_tool_call", "renviel/visual_guide", t)).toBe("Read how to draw a visual");
    setCurrentLanguage("tr");
    expect(toolPhrase("mcp__renviel__visual_guide", "{}", t)).toBe("Görsel çizme rehberi okundu");
    setCurrentLanguage("en");
  });
});

// a device call's row names the device and what was done
describe("the device tools in words", () => {
  it("names the device and the action, in both languages", () => {
    setCurrentLanguage("en");
    rememberDevices([{ id: "emulator-5554", name: "Pixel 9" }]);
    const row = (tool: string, input: unknown) => toolPhrase(`mcp__renviel__${tool}`, JSON.stringify(input), t);
    expect(row("device_list", {})).toBe("Listed the simulators and devices");
    expect(row("device_screenshot", {})).toBe("Took a picture of the device's screen");
    expect(row("device_tap", { id: "emulator-5554", x: 1, y: 2 })).toBe("Tapped on Pixel 9");
    expect(row("device_tap", { x: 1, y: 2 })).toBe("Tapped on the device");
    expect(row("device_long_press", { id: "emulator-5554", x: 1, y: 2 })).toBe("Pressed and held on Pixel 9");
    expect(row("device_swipe", { id: "SIM-UNKNOWN", x1: 1, y1: 2, x2: 3, y2: 4 })).toBe("Swiped on SIM-UNKNOWN");
    expect(row("device_key", { id: "emulator-5554", key: "back" })).toBe("Pressed Back on Pixel 9");
    expect(row("device_type", { id: "emulator-5554", text: "hello" })).toBe("Typed “hello” on Pixel 9");
    expect(row("device_type", { text: "a​b" })).toContain("<U+200B>");
    expect(row("device_install", { path: "/b/app.apk" })).toBe("Installed an app on the device");
    expect(row("device_launch", { id: "emulator-5554", app: "com.example.app" })).toBe("Started com.example.app on Pixel 9");
    expect(row("device_open_url", { url: "https://example.com/a?q=secret" })).toBe("Opened example.com on the device");
    // Codex names the tool alone
    expect(toolPhrase("mcp_tool_call", "renviel/device_tap", t)).toBe("Tapped on the device");
    setCurrentLanguage("tr");
    expect(row("device_tap", { x: 1, y: 2 })).toBe("Cihaz üzerinde dokunuldu");
    expect(row("device_key", { id: "emulator-5554", key: "home" })).toBe("Pixel 9 üzerinde Ana ekran tuşuna basıldı");
    expect(row("device_screenshot", {})).toBe("Cihaz ekranının resmi alındı");
    setCurrentLanguage("en");
  });

  // calls without an id (the panel's pick) used to say "the device"
  it("names the device a call without an id reached from its result, never by a guess", () => {
    setCurrentLanguage("en");
    const row = (tool: string, input: unknown, ctx: { output?: string } = {}) =>
      toolPhrase(`mcp__renviel__${tool}`, JSON.stringify(input), t, ctx);
    expect(row("device_tap", { x: 1, y: 2 }, { output: "tapped on Pixel 9 (android emulator-5554)" })).toBe("Tapped on Pixel 9");
    expect(row("device_key", { key: "enter" }, { output: "pressed enter on iPhone 17 (ios A1-B2)" })).toBe("Pressed Enter on iPhone 17");
    expect(row("device_screenshot", {}, { output: "Pixel 9 (android emulator-5554): a picture of 588×1278 pixels" })).toBe("Took a picture of Pixel 9's screen");
    // a failed call's error names nothing
    expect(row("device_tap", { x: 1, y: 2 }, { output: "the person said no" })).toBe("Tapped on the device");
    // running, or the CLI shows no result: "the device", never the one an
    // earlier call reached (the person may have picked another since)
    rememberDevices([{ id: "emulator-5554", name: "Pixel 9" }]);
    expect(row("device_type", { text: "hi" })).toBe("Typed “hi” on the device");
    expect(row("device_type", { text: "hi" }, { output: "the person said no" })).toBe("Typed “hi” on the device");
    // a call naming its id: that device
    expect(row("device_tap", { id: "emulator-5554", x: 1, y: 2 })).toBe("Tapped on Pixel 9");
    // a deep link isn't read as a site called "details"
    expect(row("device_open_url", { url: "market://details?id=x" })).toBe("Opened market://details?id=x on the device");
    expect(row("device_open_url", { url: "fb://profile/123" })).toBe("Opened fb://profile/123 on the device");
    expect(row("device_open_url", { url: "http://example.com:8080/a" })).toBe("Opened example.com:8080 on the device");
  });

  it("names the folder a search ran in, not the pattern Grok 2 puts behind it", () => {
    setCurrentLanguage("en");
    const row = (at: string) => toolPhrase("glob", JSON.stringify({ target_directory: at }), t);
    expect(row("/w/src/**/*.txt")).toBe(row("/w/src"));
    expect(row("/w/src")).toContain("src");
    expect(row("*.txt")).toBe(row("."));
    expect(row("/w/app/[id]")).toContain("[id]");
    expect(row("/w/app/[id]/edit")).toContain("edit");
    expect(row("/w/app/[id]/**/*.ts")).toBe(row("/w/app/[id]"));
  });
});
