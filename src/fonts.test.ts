// The UI font (owner, 2026-11-27): Inter bundled with the app, first on
// Windows; macOS keeps the system font first and Inter only after it. Code
// stays on the system monospace fonts. AGENTS.md → Fonts.
import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";
import html from "../index.html?raw";
import mainSrc from "./main.tsx?raw";
import notices from "../scripts/notices.ts?raw";
import shadcn from "../scripts/shadcn-ui-license.txt?raw";
import ofl from "./assets/fonts/Inter-OFL.txt?raw";
import fontData from "./assets/fonts/inter.woff2?inline";
import conf from "../src-tauri/tauri.conf.json";
const stack = (re: RegExp) => (css.match(re)?.[1] ?? "").split(",").map((s) => s.trim().replace(/"/g, ""));

describe("the UI font", () => {
  it("is Inter from the app's own files, a woff2 the CSP allows", () => {
    expect(css).toMatch(/@font-face\s*\{[^}]*font-family:\s*"Inter";[^}]*url\("\.\/assets\/fonts\/inter\.woff2"\)/);
    expect(fontData).toMatch(/^data:font\/woff2;base64,/);
    const bin = atob(fontData.split(",")[1]);
    expect(bin.slice(0, 4)).toBe("wOF2");
    expect(bin.length).toBeLessThan(200_000); // the subset, not the 870 KB original
    expect(conf.app.security.csp).toMatch(/font-src 'self'/);
  });

  it("comes first on Windows, after the system font on macOS", () => {
    const win = stack(/@theme\s*\{[\s\S]*?--font-sans:\s*([^;]+);/);
    expect(win[0]).toBe("Inter");
    expect(win.slice(1, 3)).toEqual(["Segoe UI Variable Text", "Segoe UI Variable"]);
    const mac = stack(/:root\[data-os="mac"\]\s*\{\s*--font-sans:\s*([^;]+);/);
    expect(mac.slice(0, 3)).toEqual(["-apple-system", "BlinkMacSystemFont", "SF Pro Text"]);
    expect(mac).toContain("Inter");
    // set before the first paint, so nothing redraws in another font
    expect(html).toMatch(/const mac = \/Mac\/i\.test\(navigator\.platform \|\| navigator\.userAgent\);\s*if \(mac\) root\.dataset\.os = "mac"/);
  });

  it("is fetched on Windows before App's first frame, which the hidden window waits for", () => {
    expect(mainSrc).toMatch(/dataset\.os !== "mac" && document\.fonts\) waitBeforeShow\(document\.fonts\.load\('400 13px "Inter"'\)\)/);
  });

  it("leaves code on the system monospace fonts", () => {
    expect(stack(/--font-mono:\s*([^;]+);/)).not.toContain("Inter");
  });

  it("ships with its licence in the app's open-source notices", () => {
    expect(notices).toContain("../src/assets/fonts/Inter-OFL.txt");
    expect(ofl).toMatch(/^Copyright 2020 The Inter Project Authors/);
    expect(ofl).toContain("SIL Open Font License, Version 1.1");
  });

  // src/components/ui started from shadcn/ui's source: no package graph shows it
  it("names the component source it was copied from", () => {
    expect(notices).toContain("./shadcn-ui-license.txt");
    expect(shadcn).toMatch(/^MIT License\s+Copyright \(c\) 2023 shadcn/);
  });
});
