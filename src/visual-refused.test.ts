import { describe, expect, it } from "vitest";
import noWebrtcRs from "../src-tauri/src/no_webrtc.rs?raw";
import visualsRs from "../src-tauri/src/visuals.rs?raw";
import cardSrc from "./components/VisualCard.tsx?raw";
import { defuseTags } from "./dev/mock-visuals";
import { t } from "./i18n";
import { readRefusal, refusalText, visualRef, WEBVIEW2_URL } from "./lib/visuals";

// visuals were refused on every WebView2 before 158
// with an English note in a small frame, still-copy buttons that failed after
// 5 s, and "Shown in the chat" for the agent
describe("a visual this computer can't show", () => {
  it("is refused only before the Chromium that shipped Connection Allowlists", () => {
    expect(/pub const MIN_WEBVIEW2: u32 = (\d+);/.exec(noWebrtcRs)?.[1]).toBe("152");
  });

  it("reads the backend's refusal, and nothing else", () => {
    expect(readRefusal(null)).toBeNull();
    expect(readRefusal({ kind: "webview2Old", version: "151.0.1.2", min: 152 })).toEqual({ kind: "webview2Old", version: "151.0.1.2", min: 152 });
    expect(readRefusal({ kind: "webview2Unknown", min: 152 })).toEqual({ kind: "webview2Unknown", min: 152 });
    expect(readRefusal({ kind: "engine" })).toEqual({ kind: "engine" });
    expect(readRefusal({ kind: "webview2Old", min: 152 })).toBeNull();
    expect(readRefusal({ kind: "webview2Unknown" })).toBeNull();
    expect(readRefusal({ kind: "other" })).toBeNull();
    expect(readRefusal("engine")).toBeNull();
    // the backend's names (no_webrtc.rs Refused::to_json)
    for (const kind of ["webview2Old", "webview2Unknown", "engine"]) expect(noWebrtcRs).toContain(`"kind": "${kind}"`);
  });

  it("says what to update in both languages", () => {
    const old = { kind: "webview2Old" as const, version: "150.0.1", min: 152 };
    for (const lang of ["en", "tr"]) {
      const say = (k: Parameters<Parameters<typeof refusalText>[1]>[0], v?: Record<string, string | number>) => t(lang, k, v);
      const text = refusalText(old, say);
      expect(text).toContain("152");
      expect(text).toContain("150.0.1");
      expect(text).toContain("WebView2 Runtime");
      expect(text).toContain("Renviel");
      expect(refusalText({ kind: "webview2Unknown", min: 152 }, say)).toContain("152");
      expect(refusalText({ kind: "engine" }, say)).not.toContain("{");
      // a Renviel update can't make WebKit take a setting
      expect(refusalText({ kind: "engine" }, say)).toContain("macOS");
      expect(refusalText({ kind: "engine" }, say)).not.toMatch(/Update Renviel|Renviel’i güncelle/);
      expect(t(lang, "visual.refused.get")).toContain("WebView2");
    }
    expect(t("tr", "visual.refused.engine")).not.toBe(t("en", "visual.refused.engine"));
    expect(WEBVIEW2_URL).toMatch(/^https:\/\/developer\.microsoft\.com\//);
  });

  it("shows the note in the frame's place, with no still copy, picture, window or full screen", () => {
    expect(cardSrc).toContain("setRefused(readRefusal(v.refused));");
    expect(cardSrc).toContain("{!inWindow && !refused && (");
    const gated = cardSrc.slice(cardSrc.indexOf("{!refused && ("), cardSrc.indexOf("<div ref={body}"));
    for (const part of ['t("visual.full")', 't("visual.reload")', 't("visual.open")', 't("visual.save")', 't("visual.savePng")']) expect(gated).toContain(part);
    expect(cardSrc).toContain("{refused ? (");
    expect(cardSrc).toContain("{full && !refused && <VisualFrame");
    // the command asks for the caller's own webview
    expect(visualsRs).toContain("pub fn visual_info<R: tauri::Runtime>(webview: tauri::Webview<R>, session_id: String, id: String)");
    expect(visualsRs).toContain("crate::no_webrtc::refused(webview.label())");
  });

  it("is still found by the chat when the agent hears it wasn't drawn", () => {
    const line = "Not drawn: kept in the chat (renviel-visual:s-1/v_2) titled \"Rates\", but this PC's WebView2 is version 150.0.1, and visuals need WebView2 152 or later.";
    expect(visualRef(line)).toEqual({ session: "s-1", id: "v_2", title: "Rates" });
    expect(visualsRs).toContain('"Not drawn: kept in the chat (renviel-visual:{session}/{id}) titled \\"{title}\\", but {}.');
  });
});

// the browser mock's still copy follows visuals.rs defuse_tags
describe("the mock's still copy", () => {
  it("makes link, meta and base tags text, like the backend", () => {
    expect(defuseTags('<LINK\nrel=preconnect href="https://x"><meta http-equiv=refresh><base/><linkx><meta-card>a<link')).toBe(
      '&lt;LINK\nrel=preconnect href="https://x">&lt;meta http-equiv=refresh>&lt;base/><linkx><meta-card>a&lt;link'
    );
    expect(visualsRs).toContain('const DEFUSED: [&str; 11] = ["link", "meta", "base", "script", "iframe", "frame", "frameset", "object", "embed", "portal", "fencedframe"];');
  });
  // an <iframe srcdoc> decoded an encoded tag into a live one
  it("makes tags that hold a nested document text, like the backend", () => {
    expect(defuseTags('<iframe srcdoc="&lt;link rel=preconnect href=//h">x<IFRAME\tsrcdoc="&#60;link"><frame/><frameset><object><embed><script>1</script><iframes><framed>')).toBe(
      '&lt;iframe srcdoc="&lt;link rel=preconnect href=//h">x&lt;IFRAME\tsrcdoc="&#60;link">&lt;frame/>&lt;frameset>&lt;object>&lt;embed>&lt;script>1</script><iframes><framed>'
    );
  });
});
