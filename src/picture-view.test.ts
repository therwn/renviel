import { describe, expect, it } from "vitest";
import { FIT, fitZoom, keepInside, maxZoom, saveName, toggled, wheelFactor, zoomTo } from "./lib/picture-view";
import { Z_PICTURE } from "./lib/layers";
import stripSrc from "./components/AgentImages.tsx?raw";
import viewerSrc from "./components/PictureViewer.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";

const pic = { w: 1600, h: 1000 };
const stage = { w: 800, h: 600 };

describe("the picture viewer", () => {
  it("shows all of a large picture and never blows a small one up", () => {
    expect(fitZoom(pic, stage)).toBe(0.5);
    expect(fitZoom({ w: 40, h: 40 }, stage)).toBe(1);
    expect(fitZoom({ w: 0, h: 0 }, stage)).toBe(1);
    expect(maxZoom(pic, stage)).toBe(4);
    expect(maxZoom({ w: 16, h: 16 }, stage)).toBe(37.5);
  });

  it("keeps the point under the pointer where it is", () => {
    const at = { x: 100, y: -50 };
    const v = zoomTo(FIT, 1, 0.5, 4, at);
    // the picture's own point: (at - offset) / zoom, before and after
    expect((at.x - v.x) / v.z!).toBe(at.x / 0.5);
    expect((at.y - v.y) / v.z!).toBe(at.y / 0.5);
    expect(zoomTo(v, 0.3, 0.5, 4)).toEqual(FIT);
    expect(zoomTo(v, 99, 0.5, 4).z).toBe(4);
  });

  it("holds a moved picture at its edges and in the middle where it fits", () => {
    expect(keepInside({ z: 1, x: 5000, y: -5000 }, pic, stage, 0.5)).toEqual({ z: 1, x: 416, y: -216 });
    // 0.55: wider than the stage, not taller
    expect(keepInside({ z: 0.55, x: 10, y: 10 }, pic, stage, 0.5)).toEqual({ z: 0.55, x: 10, y: 0 });
  });

  it("is the fit again when the window grew past the zoom", () => {
    expect(keepInside({ z: 0.7, x: 9, y: 9 }, pic, { w: 1500, h: 1000 }, 0.9)).toEqual(FIT);
  });

  it("zooms a mouse notch with Ctrl like one without", () => {
    expect(wheelFactor(-100, true)).toBeCloseTo(wheelFactor(-100, false), 5);
    expect(wheelFactor(-120, true)).toBeLessThan(1.3);
    expect(wheelFactor(3, true)).toBeCloseTo(0.97, 2);
    // a quick spin arrives as one large step
    expect(wheelFactor(-400, false)).toBeGreaterThan(2);
  });

  it("rests the app's shortcuts and leaves other layers their keys", () => {
    expect(viewerSrc).toContain("overlayClassName={Z_PICTURE}");
    expect(Number(/\d+/.exec(Z_PICTURE)![0])).toBeGreaterThan(50);
    expect(viewerSrc).toContain("if (layer && !layer.contains(stageRef.current)) return;");
    expect(viewerSrc).toContain("useEffect(() => setOpen(false), [sessionId]);");
  });

  it("goes between the fit and the full size", () => {
    expect(toggled(FIT, 0.5)).toBe(1);
    expect(toggled(FIT, 1)).toBe(2);
    expect(zoomTo({ z: 1, x: 3, y: 3 }, toggled({ z: 1, x: 3, y: 3 }, 0.5), 0.5, 4)).toEqual(FIT);
  });

  it("names a saved file after the description", () => {
    expect(saveName("A red kite, over a calm sea at dusk", "/x/1.jpg")).toBe("a-red-kite-over-a-calm-sea-at-dusk.jpg");
    expect(saveName("../../etc/passwd", "/x/1.png")).toBe("etc-passwd.png");
    expect(saveName("Kırmızı uçurtma", "/x/1.webp")).toBe("kırmızı-uçurtma.webp");
    expect(saveName("", "/x/1.PNG")).toBe("picture.png");
    expect(saveName("con", "/x/1.png")).toBe("picture.png");
  });

  it("is one viewer for the whole chat, so a turn's end doesn't close it", () => {
    expect(stripSrc).not.toContain("<Dialog");
    expect(chatSrc).toContain("<PictureViewerHost sessionId={session.id} ");
  });

  it("names every icon", () => {
    const buttons = viewerSrc.match(/<(button|DialogClose)\s[\s\S]*?\n? *<\/\1>/g) ?? [];
    expect(buttons.length).toBe(11);
    for (const b of buttons) {
      expect(b).toContain("aria-label=");
      expect(b).toContain("title=");
    }
  });
});
