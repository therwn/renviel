import { describe, expect, it } from "vitest";
import conf from "../src-tauri/tauri.conf.json";
import { APP, ART_TOP, FOLDER, H, LABEL_DY, TITLE_BAR, W, render } from "../src-tauri/scripts/dmg-background.mjs";

// The macOS install window (owner, 2026-12-02: the icons centred).
describe("the install window", () => {
  const dmg = (conf.bundle.macOS as { dmg?: Record<string, unknown> }).dmg as {
    background: string;
    windowSize: { width: number; height: number };
    appPosition: { x: number; y: number };
    applicationFolderPosition: { x: number; y: number };
  };

  it("puts the icons where the picture expects them, the icon and its label centred together", () => {
    // the window counts Finder's title bar: the whole picture shows under it
    expect(dmg.windowSize).toEqual({ width: W, height: H + TITLE_BAR });
    expect(dmg.appPosition).toEqual(APP);
    expect(dmg.applicationFolderPosition).toEqual(FOLDER);
    // what the eye sees of the pair (the icon's artwork, y - ART_TOP, to the
    // label pill's foot, y + LABEL_DY + 11) sits at the middle, a few points high
    const middle = APP.y + (LABEL_DY + 11 - ART_TOP) / 2;
    expect(middle).toBeLessThanOrEqual(H / 2);
    expect(middle).toBeGreaterThanOrEqual(H / 2 - 5);
    expect(FOLDER.y).toBe(APP.y);
    expect(APP.x + FOLDER.x).toBe(W);
  });

  it("ships the picture it names, sharp on Retina", () => {
    expect(dmg.background).toBe("dmg/background.tiff");
    const files = Object.keys(import.meta.glob("../src-tauri/dmg/*.{tiff,png}", { query: "?url", import: "default" }));
    expect(files).toContain(`../src-tauri/${dmg.background}`);
    expect(files).toContain("../src-tauri/dmg/background@2x.png");
  });

  it("keeps a calm patch under each icon and draws the way between them", () => {
    const img = render(1);
    const at = (x: number, y: number) => img.rgb[(y * img.w + x) * 3];
    const most = (x0: number, y0: number, x1: number, y1: number) => {
      let m = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m = Math.max(m, at(x, y));
      return m;
    };
    // the ground is #101011; under the icons it stays within a few levels of it
    expect(most(APP.x - 40, APP.y - 10, APP.x + 40, APP.y + 60)).toBeLessThan(30);
    expect(most(FOLDER.x - 40, FOLDER.y - 10, FOLDER.x + 40, FOLDER.y + 60)).toBeLessThan(30);
    // Finder writes the labels in black over a picture: a light pill under each
    expect(at(APP.x, APP.y + LABEL_DY)).toBeGreaterThan(190);
    expect(at(FOLDER.x, FOLDER.y + LABEL_DY)).toBeGreaterThan(190);
    // the chevron's tip is bright
    expect(most(FOLDER.x - 80, APP.y - 2, FOLDER.x - 60, APP.y + 3)).toBeGreaterThan(180);
  });
});
