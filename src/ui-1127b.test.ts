import { describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import startSrc from "./components/StartView.tsx?raw";
import permSrc from "./components/PermMenu.tsx?raw";
import css from "./styles.css?raw";
import { PROVIDERS, permOrder } from "./providers";
import { dict } from "./i18n";
import { effortLook, effortTier } from "./components/AccountModelPicker";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";

// owner, 2026-11-27 (third round): permission levels with a short line each,
// softer dividers inside dialogs, an effect for every effort level

describe("permission levels", () => {
  it("show a short line under each name, in the composer and the start view", () => {
    expect(permSrc).toContain("const desc = o.descKey ? t(o.descKey) : o.desc;");
    for (const src of [chatSrc, startSrc]) expect(src).toContain("<PermMenu options=");
  });

  // owner, 2026-12-24
  it("have no heading, and the level that runs everything last, in the warning colour", () => {
    expect(permSrc).not.toContain("DropdownMenuLabel");
    expect(permSrc).toContain('o.full ? "text-warn"');
    const full = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.perm.filter((o) => o.full).map((o) => o.id)]));
    expect(full).toEqual({
      codex: ["danger-full-access"],
      claude: ["bypassPermissions"],
      opencode: ["auto"],
      copilot: ["yolo"],
      cursor: ["force"],
      grok: ["yolo"],
      pi: ["all"],
      antigravity: ["yolo"],
    });
    for (const p of PROVIDERS) {
      const list = permOrder(p.perm);
      expect(list).toHaveLength(p.perm.length);
      expect(list[list.length - 1].full, p.id).toBe(true);
    }
  });

  it("have a line in both languages, short enough for one row", () => {
    for (const spec of Object.values(PROVIDERS))
      for (const o of spec.perm) {
        expect(o.descKey, `${spec.id}.${o.id}`).toBeTruthy();
        for (const lang of ["en", "tr"] as const) {
          const line = dict[lang][o.descKey!];
          expect(line, `${lang} ${o.descKey}`).toBeTruthy();
          expect(line.length, `${lang} ${o.descKey}: ${line}`).toBeLessThanOrEqual(66);
          expect(line, o.descKey).not.toContain("—");
        }
      }
  });
});

describe("dividers inside a dialog", () => {
  it("are about half as loud as elsewhere, the boxes and the dialog's frame keep theirs", () => {
    expect(css).toContain(':is([data-slot="dialog-content"], [data-slot="sheet-content"]) :is(.border-t, .border-b, .border-y, [data-slot="separator"], hr),');
    expect(css).toMatch(/--border: rgb\(17 17 18 \/ 0\.045\);\s*--color-border: var\(--border\);/);
    expect(css).toMatch(/--border: rgb\(248 248 248 \/ 0\.035\);\s*--color-border: var\(--border\);/);
  });
});

describe("effort levels", () => {
  it("each wear a look of their own, the top one its violet", () => {
    expect([0, 1, 2, 3, 4].map((i) => effortTier(i, 5))).toEqual([1, 1, 2, 3, 4]);
    expect(effortTier(1, 2)).toBe(3);
    expect(effortTier(0, 1)).toBe(0);
    const hues = [0, 1, 2, 3].map((i) => (effortLook(i, 5) as Record<string, unknown>)["--eh"]);
    expect(new Set(hues).size).toBe(4);
    expect(hues).toEqual([186, 203, 219, 236]);
    expect(css).toContain(".effort-text {");
    expect(css).toContain(':root[data-motion="reduce"] .effort-text { animation: none; }');
  });

  // 2026-12-09: a background-position sheen repaints every frame (~4 % of a
  // core plus ~5 % GPU, WKWebView harness); the composer's chip plays it
  // twice when the level changes, then rests; the open picker keeps it
  it("shimmer twice on the composer's chip, then rest; for good in the picker", () => {
    expect(pickerSrc).toMatch(/key=\{effLabel\}\s*className=\{cn\("effort-chip /);
    expect(css).toContain(".effort-chip.effort-text {\n  background-position: 111.11% 0;\n  animation: effort-sheen calc(var(--e-speed, 5s) * 5 / 6) linear 2;");
    expect(css).toContain(".effort-chip.effort-ultra-text {\n  background-position: 133.33% 0;\n  animation: effort-sheen-top calc(2.2s * 5 / 6) linear 2;");
    // each pass is one whole 250 % tile (166.67 % of position) from the rest frame
    expect(css).toContain("from { background-position: 111.11% 0; }\n  to { background-position: 277.78% 0; }");
    expect(css).toContain("from { background-position: 133.33% 0; }\n  to { background-position: 300% 0; }");
    // the picker's own label keeps the endless sheen
    expect(css).toMatch(/\.effort-text \{[^}]*animation: effort-shimmer var\(--e-speed, 5s\) linear infinite;/);
    expect(css).toMatch(/\.effort-ultra-text \{[^}]*animation: effort-shimmer 2\.2s linear infinite;/);
    expect(pickerSrc).toMatch(/className=\{cn\("self-start text-label font-medium leading-4", effortTextClass\(effTier\)\)\}/);
    // reduced motion still wins over the chip's rule (more specific)
    expect(css).toContain(':root[data-motion="reduce"] .effort-thumb-top,\n:root[data-motion="reduce"] .effort-ultra-text {\n  animation: none;');
  });
});
