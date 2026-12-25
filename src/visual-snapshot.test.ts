import { describe, expect, it } from "vitest";
import { snapshotRect } from "./lib/visuals";
import cardSrc from "./components/VisualCard.tsx?raw";
import appSrc from "./App.tsx?raw";
import chromeSrc from "./lib/use-window-chrome.ts?raw";
import snapRs from "../src-tauri/src/visual_snapshot.rs?raw";

// a visual saved as a PNG or copied as an image
describe("a visual as a picture", () => {
  it("takes the part of the frame that shows, in logical px", () => {
    const view = { left: 0, top: 50, right: 800, bottom: 600 };
    expect(snapshotRect({ left: 100, top: 100, right: 500, bottom: 300 }, view, 1)).toEqual({ x: 100, y: 100, width: 400, height: 200 });
    // zoomed 1.25, the top cut by the chat's edge
    expect(snapshotRect({ left: 100, top: 20, right: 500, bottom: 300 }, view, 1.25)).toEqual({ x: 125, y: 62.5, width: 500, height: 312.5 });
    expect(snapshotRect({ left: 100, top: 700, right: 500, bottom: 900 }, view, 1)).toBeNull();
  });

  it("is the webview's own pixels, from the card's menu, at the app's zoom", () => {
    expect(snapRs).toContain("takeSnapshotWithConfiguration_completionHandler");
    expect(snapRs).toContain("CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG");
    expect(snapRs).toContain('!p.to_ascii_lowercase().ends_with(".png")');
    expect(cardSrc).toContain('invoke("visual_snapshot", { rect, saveTo: to })');
    expect(cardSrc).toContain('t("visual.savePng")');
    expect(cardSrc).toContain('t("visual.copyImage")');
    expect(appSrc).toContain("noteZoom(zoom);");
    expect(chromeSrc).toContain("noteZoom(zoom);");
  });
});

describe("what floats over the chat", () => {
  it("is hidden while the picture is taken", async () => {
    const css = (await import("./styles.css?raw")).default;
    const chat = (await import("./components/Chat.tsx?raw")).default;
    expect(css).toContain(":root[data-snapshot] [data-float]");
    expect(chat).toContain('data-float=""');
    expect(cardSrc).toContain("document.documentElement.dataset.snapshot = \"\";");
  });
});
