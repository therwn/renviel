import { describe, expect, it } from "vitest";

// Corner radii (owner's call): a component takes one of
// the named steps (rounded-sm 6, -md 8, -lg 10, -xl 14, -2xl 16, -full), never
// an arbitrary rounded-[Npx]. The exceptions are marks too small for a step
// (a 14px icon, the 16px checkbox, heatmap cells, the tooltip arrow, a 3px
// bar), the app icon's own 22% curve, shadcn's inset input-group corner and a
// scroll area that inherits its box's.
const ALLOWED = new Set([
  "rounded-[22%]",
  "rounded-[inherit]",
  "rounded-[calc(var(--radius)-5px)]",
  "rounded-[2px]",
  "rounded-[1.5px]",
]);
// files whose 4px corner is a small mark (above)
const FOUR_PX = new Set(["components/ui/checkbox.tsx", "components/LoginScreen.tsx", "components/NotchIsland.tsx"]);

const sources = import.meta.glob(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("corner radii", () => {
  it("has the steps in styles.css", async () => {
    const css = (await import("./styles.css?raw")).default;
    expect(css).toContain("--radius: 0.625rem;");
    expect(css).toContain("--radius-sm: calc(var(--radius) - 4px);");
    expect(css).toContain("--radius-xl: calc(var(--radius) + 4px);");
  });

  it("uses no arbitrary radius outside the small marks", () => {
    for (const [path, src] of Object.entries(sources)) {
      const file = path.replace(/^\.\//, "");
      for (const m of src.matchAll(/rounded(?:-[a-z]+)?-\[[^\]]+\]/g)) {
        const cls = m[0].replace(/^rounded-[a-z]+-\[/, "rounded-[");
        if (ALLOWED.has(cls) || (cls === "rounded-[4px]" && FOUR_PX.has(file))) continue;
        expect.fail(`${file}: ${m[0]} is off the radius steps`);
      }
    }
  });
});
