import { describe, expect, it } from "vitest";
import visualsRs from "../src-tauri/src/visuals.rs?raw";
import noWebrtcRs from "../src-tauri/src/no_webrtc.rs?raw";
import tauriConf from "../src-tauri/tauri.conf.json";
import { readVisualMessage, STILL_MAX } from "./lib/visuals";

// BOOT as visuals.rs puts it in every visual's page, before the agent's code
const start = visualsRs.indexOf('const BOOT: &str = r##"') + 'const BOOT: &str = r##"'.length;
const BOOT = visualsRs.slice(start, visualsRs.indexOf('"##;', start));

function boot() {
  function RTCPeerConnection() {}
  const listeners: Record<string, (e: unknown) => void> = {};
  const win: Record<string, unknown> = {
    RTCPeerConnection,
    webkitRTCPeerConnection: RTCPeerConnection,
    addEventListener(type: string, f: (e: unknown) => void) {
      listeners[type] = f;
    },
  };
  // the drawn page: a script, a link hint and a meta left in it, which the
  // copy must lose (no policy covers a preconnect)
  const node = () => ({ removed: false, parentNode: { removeChild: (n: { removed: boolean }) => (n.removed = true) } });
  const script = node();
  const link = node();
  const meta = node();
  const added: string[] = [];
  const clone = {
    classList: { add: (c: string) => added.push(c) },
    querySelectorAll: (q: string) => (q === "script,link,meta,base,iframe,frame,frameset,object,embed,portal,fencedframe" ? [script, link, meta] : []),
    outerHTML: "<html><body><svg></svg></body></html>",
  };
  const doc = {
    readyState: "complete",
    addEventListener() {},
    getElementById: () => null,
    body: null,
    documentElement: { scrollHeight: 0, cloneNode: () => clone, querySelectorAll: () => [] },
  };
  const posted: Record<string, unknown>[] = [];
  const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  new Function("window", "document", "parent", "setTimeout", BOOT)(win, doc, parent, () => 0);
  return { win, listeners, parent, posted, script, link, meta, added };
}

// no CSP directive of the visual's policy covers
// WebRTC, whose ICE gathering reaches a STUN/TURN host the script names
describe("a visual's page", () => {
  it("has no RTCPeerConnection when the agent's code runs, and can't put it back", () => {
    const { win } = boot();
    expect(win.RTCPeerConnection).toBeUndefined();
    expect(win.webkitRTCPeerConnection).toBeUndefined();
    expect(() => Object.defineProperty(win, "RTCPeerConnection", { value: () => 0 })).toThrow();
    expect(win.rv).toBeTruthy();
  });
  it("runs BOOT before the agent's code", () => {
    const page = visualsRs.slice(visualsRs.indexOf("fn page_json("));
    expect(page.indexOf("<script>{BOOT}</script>")).toBeGreaterThan(0);
    expect(page.indexOf("<script>{BOOT}</script>")).toBeLessThan(page.indexOf("<body>{code}"));
  });
  // a copy for the browser runs no script (visuals.rs still_copy): the card
  // asks the frame for its page as drawn, scripts taken out
  it("hands the chat its drawn page without scripts, only when the chat asks", () => {
    const { listeners, parent, posted, script, link, meta, added } = boot();
    const asked = posted.length;
    listeners.message({ source: {}, data: { rv: 1, type: "still" } });
    expect(posted.length).toBe(asked);
    listeners.message({ source: parent, data: { rv: 1, type: "still" } });
    const still = posted.slice(asked).find((m) => m.type === "still");
    expect(still).toEqual({ rv: 1, type: "still", html: "<!doctype html><html><body><svg></svg></body></html>" });
    expect(script.removed).toBe(true);
    expect(link.removed && meta.removed).toBe(true);
    expect(added).toContain("rv-still");
  });
});

describe("the chat's reading of a still page", () => {
  it("takes a string up to the backend's limit", () => {
    expect(readVisualMessage({ rv: 1, type: "still", html: "<p>x</p>" })).toEqual({ type: "still", html: "<p>x</p>" });
    expect(readVisualMessage({ rv: 1, type: "still", html: "x".repeat(STILL_MAX + 1) })).toBeNull();
    expect(readVisualMessage({ rv: 1, type: "still", html: 3 })).toBeNull();
    expect(visualsRs).toContain(`const STILL_MAX: usize = ${STILL_MAX.toLocaleString("en").replace(/,/g, "_")};`);
  });
});

// the engine's block (no_webrtc.rs): on Windows the visual's page carries
// Connection-Allowlist with webrtc=block; the WebView2 switch tried before
// (--force-webrtc-ip-handling-policy) didn't stop STUN and is gone
describe("the app's webviews", () => {
  it("get WebRTC blocked by the visual's page, not by a WebView2 switch", () => {
    expect(/pub const CONNECTION_ALLOWLIST: &str = "([^"]*)";/.exec(noWebrtcRs)?.[1]).toBe("();webrtc=block");
    expect(visualsRs).toContain('("Connection-Allowlist", crate::no_webrtc::CONNECTION_ALLOWLIST),');
    for (const w of tauriConf.app.windows) expect((w as { additionalBrowserArgs?: string }).additionalBrowserArgs).toBeUndefined();
    expect(noWebrtcRs).not.toContain("WEBVIEW2_ARGS");
  });
});
