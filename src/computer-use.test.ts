// Computer use (computer_use.rs): the settings an import never carries, the
// indicator's and the cursor overlay's narrow capabilities, the rules the
// backend states, the question queue, the cursor's captions, the pill and
// the chat rows.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { IMPORT_NEVER } from "./lib/settings-import";
import cap from "../src-tauri/capabilities/cu-indicator.json";
import cursorCap from "../src-tauri/capabilities/cu-cursor.json";
import rust from "../src-tauri/src/computer_use.rs?raw";
import cursorRust from "../src-tauri/src/computer_cursor.rs?raw";
import macRust from "../src-tauri/src/computer_mac.rs?raw";
import winRust from "../src-tauri/src/computer_win.rs?raw";
import tools from "../src-tauri/src/renviel_tools.rs?raw";
import askSrc from "./components/ComputerUseAsk.tsx?raw";
import settingsSrc from "./components/ComputerUseSettings.tsx?raw";
import mainSrc from "./main.tsx?raw";
import { closeComputerAsks, queueComputerAsk, cursorEvent, cursorLabel, computerDone, keyLabel } from "./lib/computer-use";
import { glideMs } from "./lib/agent-cursor";
import { setCurrentLanguage, tt } from "./i18n";
import { toolPhrase } from "./lib/tool-label";
import { ComputerUsePill } from "./components/ComputerUseIndicator";
import type { ComputerUseRequest } from "./api";

const ask = (req: number, session = "s1", bundle = "com.apple.TextEdit"): ComputerUseRequest => ({ req, kind: "ask", session_id: session, app: "TextEdit", bundle });

describe("computer use: questions (risk 6)", () => {
  it("keeps one question per app and session, and lets a turn's go", () => {
    let q = queueComputerAsk([], ask(1));
    q = queueComputerAsk(q, ask(1)); // sent again on a retry
    q = queueComputerAsk(q, ask(2)); // same app, same session: the one on screen stands
    expect(q.map((a) => a.req)).toEqual([1]);
    q = queueComputerAsk(q, ask(3, "s2"));
    q = queueComputerAsk(q, ask(4, "s1", "com.figma.Desktop"));
    expect(q.map((a) => a.req)).toEqual([1, 3, 4]);
    q = queueComputerAsk(q, { req: 0, kind: "gone", session_id: "s1", reqs: [1, 4] });
    expect(q.map((a) => a.req)).toEqual([3]);
    // a stop is a toast, not a question
    expect(queueComputerAsk(q, { req: 0, kind: "stopped", session_id: "s2" })).toBe(q);
  });

  it("is taken away by the backend at a turn's end and on Esc, and asked once per app", () => {
    expect(rust).toContain('kind: "gone"');
    const end = rust.slice(rust.indexOf("pub fn end_turn("), rust.indexOf("pub fn forget_session("));
    expect(end).toContain("close_questions(session);");
    const esc = rust.slice(rust.indexOf("pub fn escape("), rust.indexOf("pub fn start_demo("));
    expect(esc).toContain("close_questions(&session);");
    expect(rust).toContain("let req = match open_in(&asked, session, &target.bundle) {");
  });

  it("never puts an answered question back up when a re-send crossed the answer", () => {
    const answered = new Set([7]);
    expect(queueComputerAsk([], ask(7), answered)).toEqual([]);
    expect(queueComputerAsk([], ask(8), answered).map((a) => a.req)).toEqual([8]);
    expect(rust).toContain("let sent = if live { app.emit_to(");
  });

  it("never puts a question up whose turn already took it away", () => {
    const closed = new Set<number>();
    closeComputerAsks(closed, { req: 0, kind: "gone", session_id: "s1", reqs: [11, 12] });
    closeComputerAsks(closed, ask(13)); // an ask closes nothing
    expect([...closed]).toEqual([11, 12]);
    // the ask sent just before the turn ended arrives after its `gone`
    expect(queueComputerAsk([], ask(11), closed)).toEqual([]);
    expect(queueComputerAsk([], ask(13), closed).map((a) => a.req)).toEqual([13]);
    // the backend makes no question for a turn that ended, and sets the
    // session in only under the turn's check
    const permit = rust.slice(rust.indexOf("fn permit("), rust.indexOf("fn window_centre("));
    expect(permit.indexOf("go_on(session, epoch)?;")).toBeLessThan(permit.indexOf("asked.insert("));
    expect(permit).toContain("let mut active = ACTIVE.lock().unwrap();\n        go_on(session, epoch)?;");
  });
});

describe("computer use: Esc (risks 3 and 4)", () => {
  it("holds the global Esc only around an action, never while a call waits on its question", () => {
    expect(rust).toContain("active && !waits && (acting > 0 || grace.is_some_and(|g| now < g))");
    // a question left on screen after its wait ran out, or another
    // session's, doesn't take the stop key away while the agent acts
    expect(rust).toContain("let waits = active.as_deref().is_some_and(question_waits);");
    expect(rust).toContain("const ESC_GRACE: Duration = Duration::from_secs(2);");
    // the pill no longer holds Esc by being shown
    const show = rust.slice(rust.indexOf("pub fn show(app: &AppHandle"), rust.indexOf("pub fn hide(app: &AppHandle)"));
    expect(show).not.toContain("hold_escape(app, true)");
  });

  it("answers the question with Esc, as Don't allow", () => {
    expect(askSrc).toMatch(/onEscapeKeyDown=\{\(e\) => \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*onAnswer\("no"\);/);
  });

  it("checks the stop right before every OS input", () => {
    const arms = rust.slice(rust.indexOf('        "computer_click" | "computer_scroll" => {'), rust.indexOf("fn in_set("));
    for (const input of ["os::click(", "os::scroll(", "os::type_text(", "os::key(", "press_ref("]) {
      const at = arms.indexOf(input);
      expect(at, input).toBeGreaterThan(0);
      expect(arms.lastIndexOf("go_on(session, epoch)?;", at), input).toBeGreaterThan(arms.lastIndexOf("cursor::act(", at) - 1);
    }
  });
});

describe("computer use: the cursor overlay", () => {
  it("has the narrowest capability and its own root", () => {
    expect(cursorCap.windows).toEqual(["cu-cursor"]);
    expect(cursorCap.permissions).toEqual(["core:event:allow-listen", "core:event:allow-unlisten"]);
    expect(mainSrc).toMatch(/const ComputerUseCursor = lazy\(\(\) => import\(/);
    expect(mainSrc).toContain('getCurrentWindow().label === "cu-cursor"');
  });

  it("waits for the glide as long as the drawing does", () => {
    expect(cursorRust).toContain("(120.0 + dist * 0.5).clamp(160.0, 450.0) as u64");
    for (const d of [0, 200, 5000]) expect(glideMs(d)).toBe(Math.min(450, Math.max(160, 120 + d * 0.5)));
  });

  it("never activates, never takes a click, stays out of captures, and is looked through", () => {
    // macOS
    expect(macRust).toContain("_setPreventsActivation: Bool::YES");
    expect(macRust).toContain("ns.setIgnoresMouseEvents(true);");
    expect(macRust).toContain("ns.setSharingType(NSWindowSharingType::None);");
    expect(macRust).toContain(".filter(|w| !skip.contains(&w.id))");
    // Windows: no tao show() (ShowWindow SW_SHOW), SetWindowPos without activation
    const float = winRust.slice(winRust.indexOf("fn float("), winRust.indexOf("pub fn present_indicator("));
    expect(float).toContain("WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT");
    expect(float).toContain("SWP_NOACTIVATE | SWP_SHOWWINDOW");
    expect(float).toContain("WDA_EXCLUDEFROMCAPTURE");
    expect(winRust).not.toMatch(/w\.show\(\)/);
    // the click's covered-window check looks through Renviel's own
    expect(rust).toContain("os::owner_at(global, &own_windows())");
  });

  it("says each step in the app's language", () => {
    setCurrentLanguage("en");
    expect(cursorLabel("click", "Save", tt)).toBe("Clicking · Save");
    expect(cursorLabel("type", "", tt)).toBe("Typing");
    expect(cursorLabel("key", "Ctrl+A", tt)).toBe("Pressing · Ctrl+A");
    expect(cursorLabel("", "", tt)).toBeUndefined();
    const ev = cursorEvent({ seq: 1, ev: { type: "click", x: 10, y: 20 }, verb: "double", target: "Open", lang: "en" }, tt);
    expect(ev).toEqual({ type: "click", x: 10, y: 20, label: "Double-clicking · Open" });
    // a rest keeps the caption it has (no label sent)
    expect(cursorEvent({ seq: 2, ev: { type: "rest" }, verb: "", target: "", lang: "en" }, tt)).toEqual({ type: "rest" });
    setCurrentLanguage("tr");
    expect(cursorLabel("click", "Kaydet", tt)).toBe("Tıklıyor · Kaydet");
    // what the agent is doing, never a word that also reads as "don't …"
    expect(cursorLabel("type", "", tt)).toBe("Yazıyor");
    setCurrentLanguage("en");
  });
});

describe("computer use: the pill", () => {
  it("is monochrome, opaque, and says Esc only while Esc is held", () => {
    setCurrentLanguage("en");
    const held = renderToStaticMarkup(createElement(ComputerUsePill, { app: "Notes", held: true }));
    const idle = renderToStaticMarkup(createElement(ComputerUsePill, { app: "Notes", held: false }));
    expect(held).toContain("Agent is using Notes");
    expect(held).toContain("Esc to stop");
    expect(held).toContain("cu-pill-dot");
    expect(idle).not.toContain("Esc to stop");
    expect(idle).not.toContain("cu-pill-dot");
    for (const html of [held, idle]) {
      expect(html).not.toMatch(/destructive|red-|\/\d{2}\b/);
      expect(html).toMatch(/background:rgb\(\d+ \d+ \d+\)/);
    }
  });
});

describe("computer use: Settings", () => {
  it("re-reads the permissions on coming back and opens the missing one's pane", () => {
    expect(settingsSrc).toContain('window.addEventListener("focus", read);');
    expect(settingsSrc).toContain('access && access.accessibility && !access.screen ? "privacy-screen" : "privacy-accessibility"');
  });
});

describe("computer use: the windows over the screen", () => {
  it("are clear before the page paints, and the pill joins full-screen apps", () => {
    expect(cursorRust).toContain(".initialization_script(CLEAR_FIRST)");
    expect(rust).toContain(".initialization_script(super::cursor::CLEAR_FIRST)");
    expect(macRust).toContain("float(ns, NSStatusWindowLevel, true);");
  });

  it("change the global Esc off the main thread, never under a lock", () => {
    const sync = rust.slice(rust.indexOf("fn sync_escape("), rust.indexOf("struct Acting<"));
    expect(sync).toContain("std::thread::Builder::new().name(\"cu-esc\".into())");
    expect(sync).not.toContain("ESC_LOCK");
    // Esc stops the turn before anything else
    const esc = rust.slice(rust.indexOf("pub fn escape("), rust.indexOf("pub fn start_demo("));
    expect(esc.indexOf("crate::cancel_run(")).toBeLessThan(esc.indexOf("sync_escape(app);\n    indicator::hide"));
  });
});

describe("computer use: chat rows", () => {
  it("say what was done, in both languages", () => {
    setCurrentLanguage("en");
    expect(toolPhrase("mcp__renviel__computer_snapshot", '{"app":"TextEdit"}', tt)).toBe("Looked at TextEdit");
    expect(toolPhrase("mcp__renviel__computer_click", '{"ref":3}', tt)).toBe("Clicked element 3");
    expect(toolPhrase("mcp__renviel__computer_click", '{"x":120.4,"y":44,"double":true}', tt)).toBe("Double-clicked at 120, 44");
    expect(toolPhrase("mcp__renviel__computer_click", '{"ref":0,"right":true}', tt)).toBe("Right-clicked element 0");
    expect(toolPhrase("mcp__renviel__computer_type", '{"text":"hello\\nworld"}', tt)).toBe("Typed “hello world”");
    expect(toolPhrase("mcp__renviel__computer_key", '{"key":"cmd+shift+left"}', tt)).toMatch(/^Pressed (Cmd|Win)\+Shift\+Left$/);
    expect(toolPhrase("mcp__renviel__computer_scroll", '{"ref":2,"lines":-3}', tt)).toBe("Scrolled up at element 2");
    expect(toolPhrase("mcp__renviel__computer_scroll", '{"x":5,"y":6,"lines":4}', tt)).toBe("Scrolled down at 5, 6");
    expect(toolPhrase("mcp__renviel__computer_apps", "{}", tt)).toBe("Listed the apps on this computer");
    // Codex names the tool alone
    expect(toolPhrase("mcp_tool_call", "renviel/computer_click", tt)).toBe("Clicked in an app");
    setCurrentLanguage("tr");
    expect(toolPhrase("mcp__renviel__computer_snapshot", '{"app":"Notlar"}', tt)).toBe("Notlar uygulamasına bakıldı");
    expect(toolPhrase("mcp__renviel__computer_click", '{"ref":3}', tt)).toBe("3. öğeye tıklandı");
    setCurrentLanguage("en");
  });

  it("name the element and the app from the result once it is there", () => {
    setCurrentLanguage("en");
    const done = (tool: string, input: string, result: string) => toolPhrase(`mcp__renviel__${tool}`, input, tt, { output: result, ok: true });
    expect(done("computer_click", '{"ref":3}', "clicked “Save” in Notes; take a snapshot to see the result")).toBe("Clicked “Save” in Notes");
    expect(done("computer_click", '{"x":1,"y":2,"double":true}', "double-clicked in Notes; take a snapshot to see the result")).toBe("Double-clicked in Notes");
    expect(done("computer_click", '{"ref":0,"right":true}', "right-clicked “Row 1” in Mail; take a snapshot to see the result")).toBe("Right-clicked “Row 1” in Mail");
    expect(done("computer_scroll", '{"ref":2,"lines":-3}', "scrolled “List” up in Notes; take a snapshot to see the result")).toBe("Scrolled “List” up in Notes");
    expect(done("computer_scroll", '{"x":5,"y":6,"lines":4}', "scrolled down in Notes; take a snapshot to see the result")).toBe("Scrolled down in Notes");
    expect(done("computer_type", '{"text":"hi there"}', "typed in Notes")).toBe("Typed “hi there” in Notes");
    expect(done("computer_key", '{"key":"cmd+s"}', "pressed Cmd+S in Notes")).toBe("Pressed Cmd+S in Notes");
    // an error, or no result yet: the input's words
    expect(done("computer_click", '{"ref":3}', "another window covers that point of Notes: take a new snapshot")).toBe("Clicked element 3");
    expect(toolPhrase("mcp__renviel__computer_click", '{"ref":3}', tt, {})).toBe("Clicked element 3");
    // a failed call's text is never read for a name
    expect(toolPhrase("mcp__renviel__computer_click", '{"ref":3}', tt, { output: "clicked “Save” in Notes", ok: false })).toBe("Clicked element 3");
    setCurrentLanguage("tr");
    expect(done("computer_click", '{"ref":3}', "clicked “Save” in Notes; take a snapshot to see the result")).toBe("Notes uygulamasında “Save” öğesine tıklandı");
    expect(done("computer_scroll", '{"lines":3}', "scrolled down in Notes")).toBe("Notes uygulamasında aşağı kaydırıldı");
    expect(done("computer_key", '{"key":"enter"}', "pressed Enter in Notes")).toBe("Notes uygulamasında Enter tuşuna basıldı");
    setCurrentLanguage("en");
    // the backend's own words, which the row reads
    expect(rust).toContain('format!("scrolled{what} {} in {}", if lines < 0 { "up" } else { "down" }, target.name)');
    expect(rust).toContain('Ok(text(format!("typed in {}", target.name)))');
    expect(rust).toContain('Ok(text(format!("pressed {} in {}", key_label(&spec), target.name)))');
    expect(computerDone("Window “Untitled”, 500×400 points")).toBeNull();
    expect(computerDone("pressed Cmd+S in My App; take a snapshot to see the result")).toEqual({ verb: "key", label: "", key: "Cmd+S", app: "My App" });
  });

  it("say a key as the cursor and the result do", () => {
    expect(keyLabel("cmd+shift+left", true)).toBe("Cmd+Shift+Left");
    expect(keyLabel("alt+return", true)).toBe("Option+Enter");
    expect(keyLabel("ctrl+a", false)).toBe("Ctrl+A");
    expect(keyLabel("meta+pgdn", false)).toBe("Win+PageDown");
    expect(keyLabel("shift+ctrl+tab", true)).toBe("Ctrl+Shift+Tab");
    expect(keyLabel("hyper+a", true)).toBe("hyper+a");
  });

  it("are told by the result which element and app it was", () => {
    expect(rust).toContain('Ok(text(format!("{done}; take a snapshot to see the result")))');
    expect(rust).toContain("in {}\", if double");
  });
});

describe("computer use", () => {
  it("is never switched on or widened by an imported file", () => {
    expect(IMPORT_NEVER).toContain("computer_use");
    expect(IMPORT_NEVER).toContain("computer_use_apps");
  });

  it("gives the indicator window only its own event", () => {
    expect(cap.windows).toEqual(["cu-indicator"]);
    expect(cap.permissions).toEqual(["core:event:allow-listen", "core:event:allow-unlisten"]);
  });

  it("offers no tool on a read-only turn or while switched off, and ends with the turn", () => {
    expect(rust).toContain("if read_only || !enabled() {\n        return Vec::new();");
    expect(tools).toContain("crate::computer_use::end_turn(session);");
    // the person's answers and the settings' remove button are the only writers of the "always" list
    expect(rust).toContain("new.computer_use_apps = stored.computer_use_apps.clone();");
  });

  it("never offers terminals, browsers, password managers or Renviel", () => {
    for (const b of ["com.apple.terminal", "com.apple.safari", "com.1password.1password", "com.renviel.app", "com.apple.systempreferences"]) {
      expect(rust).toContain(`"${b}"`);
    }
  });
});
