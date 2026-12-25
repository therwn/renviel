import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

// Owner's call: status colours are four tokens —
// --ok, --warn, --destructive (the "bad" one) and --info — never a raw
// Tailwind green, amber, red or blue in a component, so every theme and the
// contrast tests cover them
const sources = import.meta.glob(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./dev/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("status colours", () => {
  it("are tokens in both themes", () => {
    for (const block of [css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {"))), css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")))])
      for (const t of ["--ok:", "--warn:", "--destructive:", "--info:"]) expect(block, t).toContain(t);
    expect(css).toContain("--color-info: var(--info);");
  });

  it("are never a raw Tailwind status colour in a component", () => {
    for (const [path, src] of Object.entries(sources))
      expect(src, path).not.toMatch(/\b(text|bg|border|ring|fill|stroke|from|to|decoration|outline)-(emerald|green|lime|teal|amber|yellow|orange|red|rose|sky|blue|cyan)-[0-9]{2,3}\b/);
  });

  it("reads --info at 4.5:1 on white", () => {
    const m = /--info: rgb\((\d+) (\d+) (\d+)\);/.exec(css.slice(css.indexOf(":root {")))!;
    const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const L = 0.2126 * lin(+m[1]) + 0.7152 * lin(+m[2]) + 0.0722 * lin(+m[3]);
    expect(1.05 / (L + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
